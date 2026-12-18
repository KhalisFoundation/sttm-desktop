// The Ardas / talk hold: a core Voice Autopilot feature, the same whichever model drives.
//
// While an Ardas, katha or an announcement goes on, the projector holds the Waheguru slide and
// Autopilot puts nothing else up; when singing (or a reading) is back, Autopilot searches
// afresh. The decision is the app's, made from three things every model gives or the app has:
//   - the speech-music classifier (YAMNet) on the microphone, every NG_SM_WINDOW_S;
//   - the screen: what the driving model put up (an Ardas pangti, a line moving on, a new
//     Shabad) and what the sevadaar put up (which ends a hold);
//   - the words the driving model heard: how well they fit the Shabad on screen, and whether
//     they match any pangti at all (katha is Punjabi prose; kirtan and paath keep matching).
// The rules and thresholds are the ones tuned on real diwan recordings (moved here from the
// Karan follower, where they first lived). Pure logic: the host (VoiceFollow.jsx) feeds it and
// acts on onHold / onSearch.
const { Compared, heardForComparing } = require('../engine/compared');
const { maxLineScore } = require('./switchPolicy');

const NG_SM_WINDOW_S = 2;
// (Soft background music up to 0.3 still counts as plain speech; kirtan sits well above.)
const plainSpeech = (r) => r.speech >= 0.3 && r.singing < 0.15 && r.music < 0.3;
// (Chanting-style speech carries some singing score too: it counts as sung only when the
// singing outweighs the speech. Never both: plain speech over soft music is not singing.)
const sung = (r) =>
  !plainSpeech(r) && (r.music >= 0.25 || (r.singing >= 0.15 && r.singing >= r.speech));

const NG_FIT = 0.55; // heard words fit the Shabad on screen at this score
const FIT_HYP_CHARS = 35; // the last this many heard letters are compared
const FIT_HYP_MIN = 8; // fewer heard letters say nothing
const FIT_MIN_LINE_CHARS = 15; // a short pangti contained in the words heard counts less
const NG_ARDAS_MIN_MS = 20000; // an Ardas hold is never ended within this (the pauri itself)
const NG_SUNG_END = 4; // classifier windows of singing in a row that end a hold (about 8 s)
const NG_HOLD_MAX_MS = 10 * 60 * 1000; // failsafe: no hold outlasts this
const NG_BEFORE_FIT = 0.8; // the Shabad from before the hold comes back only when heard this well
// Katha or an announcement: over every NG_TALK_W window for NG_TALK_TRIG in a row, a voice is
// there (NG_TALK_VOICED of the classifier windows), little singing or music (NG_TALK_SUNG), the
// screen has not moved on, almost no heard words fit the Shabad on screen (NG_TALK_FIT_SHARE),
// and the heard words match no pangti in the whole index (a score of NG_RET_HI in at most
// NG_RET_SHARE of the probes). From 4.7 h of real diwan recordings and 1 h of katha from five
// kathavachaks; the owner chose 30 s.
const NG_TALK_W = 30000;
const NG_TALK_TRIG = 30000;
const NG_TALK_VOICED = 0.6;
const NG_TALK_SUNG = 0.3;
const NG_TALK_FIT_SHARE = 0.1;
const NG_RET_HI = 0.3;
const NG_RET_SHARE = 0.1;
const NG_TALK_MIN_WINDOWS = 10;
const NG_TALK_AFTER_LOCK_MS = 20000; // a Shabad just put up is being sung: no katha check yet
// Under a reading (Akhand Paath), the reading must have stopped this long before katha counts,
// and the heard words must match the index even less.
const NG_TALK_SEQ_QUIET_MS = 45000;
const NG_RET_HI_READ = 0.25;
const NG_TALK_PROBATION_MS = 20000; // a Shabad put up during a hold must move on, or it was a quote
const NG_TALK_RECENT_MS = 180000;
const NG_TALK_RETRIG = 20000;
const NG_ARDAS_RECENT_MS = 120000; // a hold raised again this soon after an Ardas hold is the Ardas
const NG_RET_TEXT_MS = 8000; // heard words probed against the index: the last this much
const NG_RET_EVERY_MS = 1500;
const NG_KEEP_MS = NG_TALK_W + 5000;

// Ardas begins with the pauri "ਤੂ ਠਾਕੁਰੁ ਤੁਮ ਪਹਿ ਅਰਦਾਸਿ" (Shabad 906) and the first pauri of Vaar
// Sri Bhagauti Ji (Shabad 7738, verses 80058-80063: not its headings, which are also the Fateh
// said before any announcement). Heard outside a Bani reading and not sung, it is Ardas.
const NG_ARDAS_SHABADS = { 906: null, 7738: [80058, 80063] };
const ardasShabad = (id) => Object.prototype.hasOwnProperty.call(NG_ARDAS_SHABADS, Number(id));
const ardasMarker = (c) => {
  if (!c || !ardasShabad(c.shabadId)) return false;
  const span = NG_ARDAS_SHABADS[Number(c.shabadId)];
  return !span || c.verseId == null || (c.verseId >= span[0] && c.verseId <= span[1]);
};

// now(): ms clock. linesOf(shabadId) -> Promise<[pangti string]>. searchIndex(text) ->
// Promise<best pangti score 0-1>. onHold(kind, prev): 'ardas' | 'talk' | null. onSearch(): the
// models search afresh. log(event, fields).
function createHoldDetector({
  now = () => Date.now(),
  linesOf,
  searchIndex,
  onHold,
  onSearch,
  log,
}) {
  const fresh = () => ({
    on: false, // Autopilot is running
    reading: false, // the driving model is following a reading (Akhand Paath)
    sm: [], // { t, sung, voice }
    hops: [], // { t, fit }
    ret: [], // { t, top }
    texts: [], // { t, text }
    progress: [], // t: the screen moved on within its Shabad
    lastHyp: '',
    retAt: 0,
    screen: { shabadId: null, verseId: null, bani: null, slide: null, ours: true },
    lines: null, // the Shabad on screen's pangtis (Compared)
    lockAt: 0, // when Autopilot last put up a new Shabad
    hold: null, // { kind, since, searched }
    before: null, // the Shabad on screen when the hold began, and its pangtis
    beforeLines: null,
    probation: null,
    talkSince: null,
    talkRecent: null,
    recentKind: null,
    noHoldUntil: 0,
  });
  let s = fresh();
  const note = (event, fields) => {
    try {
      if (log) log(event, fields);
    } catch (_) {
      /* logging never gets in the way */
    }
  };

  function setHold(kind, why) {
    const prev = s.hold ? s.hold.kind : null;
    if (prev === kind) return;
    if (kind && !prev) {
      s.before = s.screen.shabadId;
      s.beforeLines = s.lines;
    }
    s.hold = kind ? { kind, since: now(), searched: false } : null;
    s.talkSince = null;
    if (prev && !kind) {
      s.talkRecent = now();
      s.recentKind = prev;
    }
    note('not_gurbani_hold', { kind, from: prev, why });
    onHold(kind, prev);
  }
  const raise = (kind, why) => {
    if (now() < s.noHoldUntil) return;
    setHold(kind, why);
  };

  const recentSm = (ms) => s.sm.filter((x) => now() - x.t <= ms);
  // Voiced but not sung right now, on positive evidence (a silent pause is not evidence).
  const notSungNow = () => {
    const r = recentSm(2.5 * NG_SM_WINDOW_S * 1000);
    return r.length >= 2 && r.slice(-2).every((x) => !x.sung && x.voice);
  };
  // ...and, for an Ardas pangti put up from a search, only "not sung" (the voice flag misses the
  // Ardas said over the hall for a window or two).
  const notSungLoose = () => {
    const r = recentSm(2.5 * NG_SM_WINDOW_S * 1000);
    return r.length >= 2 && r.slice(-2).every((x) => !x.sung);
  };
  const sungLong = () => {
    const r = recentSm((NG_SUNG_END + 0.5) * NG_SM_WINDOW_S * 1000);
    return r.length >= NG_SUNG_END && r.slice(-NG_SUNG_END).every((x) => x.sung);
  };
  const following = () => s.screen.shabadId != null && s.screen.verseId != null;
  const ardasNow = (c, searching) =>
    ardasMarker(c) &&
    s.on &&
    !s.reading &&
    s.screen.bani == null &&
    (notSungNow() || (searching && notSungLoose()));
  const beforeHeard = () =>
    !!s.lastHyp &&
    !!s.beforeLines &&
    maxLineScore(s.lastHyp, s.beforeLines, FIT_MIN_LINE_CHARS) >= NG_BEFORE_FIT;

  // Katha or an announcement going on right now. loose: the shorter check after a Shabad put up
  // during a hold turned out to be a quoted pangti.
  function talkOk(t, loose = false, win = loose ? NG_TALK_PROBATION_MS : NG_TALK_W) {
    if (!s.on || s.hold) return false;
    const lastRead = Math.max(s.progress[s.progress.length - 1] || 0, s.lockAt);
    if (s.reading && t - lastRead < NG_TALK_SEQ_QUIET_MS) return false;
    if (s.screen.bani != null || !s.screen.ours) return false;
    if (!loose && t - s.lockAt < NG_TALK_AFTER_LOCK_MS) return false;
    const lo = t - win;
    const sm = s.sm.filter((x) => x.t >= lo);
    if (sm.length < Math.max(5, Math.round((NG_TALK_MIN_WINDOWS * win) / NG_TALK_W))) return false;
    if (sm.filter((x) => x.voice).length < sm.length * NG_TALK_VOICED) return false;
    if (sm.filter((x) => x.sung).length > sm.length * NG_TALK_SUNG) return false;
    if (s.progress.filter((x) => x >= lo).length >= (loose ? 2 : 1)) return false;
    if (loose) return true;
    const hops = s.hops.filter((h) => h.t >= lo);
    if (hops.length && hops.filter((h) => h.fit).length > hops.length * NG_TALK_FIT_SHARE)
      return false;
    const ret = s.ret.filter((x) => x.t >= lo);
    const hi = s.reading ? NG_RET_HI_READ : NG_RET_HI;
    if (ret.length && ret.filter((x) => x.top >= hi).length > ret.length * NG_RET_SHARE)
      return false;
    return true;
  }

  function talkCheck(t) {
    // A Shabad put up during a hold: if the screen does not move on within the probation, it was
    // a pangti quoted in the katha (or found in the Ardas's own words), and the hold comes back.
    if (s.probation && !s.hold) {
      if (s.probation.progress >= 2) {
        if (s.probation.kind === 'ardas') {
          s.talkRecent = null;
          s.recentKind = null;
        }
        s.probation = null;
      } else if (t >= s.probation.until) {
        const kind = s.probation.kind === 'ardas' ? 'ardas' : 'talk';
        s.probation = null;
        if (talkOk(t, true)) {
          note('talk_detected', { why: kind === 'ardas' ? 'ardas_goes_on' : 'quote' });
          raise(kind, kind === 'ardas' ? 'ardas_goes_on' : 'quote');
          return;
        }
      }
    }
    // Shortly after a katha hold ended (a quoted Shabad read out for a few lines), the same checks
    // over a shorter window are enough.
    const recent = !!s.talkRecent && t - s.talkRecent < NG_TALK_RECENT_MS;
    const win = recent ? NG_TALK_PROBATION_MS : NG_TALK_W;
    if (!talkOk(t, false, win)) {
      s.talkSince = null;
      return;
    }
    if (!s.talkSince) {
      s.talkSince = t;
      return;
    }
    if (t - s.talkSince < (recent ? NG_TALK_RETRIG : NG_TALK_TRIG) - win) return;
    s.talkSince = null;
    // Within two minutes of an Ardas hold that a found Shabad ended: still the Ardas.
    const kind =
      recent && s.recentKind === 'ardas' && t - s.talkRecent < NG_ARDAS_RECENT_MS
        ? 'ardas'
        : 'talk';
    note('talk_detected', { shabadId: s.screen.shabadId, kind });
    raise(kind, 'talk');
  }

  // ---- inputs -----------------------------------------------------------------------------
  // Autopilot started (or stopped: everything is forgotten, and a hold on is over).
  function start() {
    s = { ...fresh(), on: true, lockAt: now() };
  }
  function stop() {
    if (s.hold) setHold(null, 'stop');
    s = fresh();
  }
  // The driving model follows a reading (Akhand Paath sequence, a Bani read in order).
  function setReading(on) {
    s.reading = !!on;
  }

  // Every second or so: hold timers and the talk check.
  function tick() {
    if (!s.on) return;
    const t = now();
    if (s.hold && t - s.hold.since >= NG_HOLD_MAX_MS) {
      s.noHoldUntil = t + NG_HOLD_MAX_MS;
      setHold(null, 'cap');
    }
    // Once the pauri is over, the hold goes on with a fresh search: what follows is found the way
    // a Shabad is found cold, not judged against the Shabad from before.
    if (
      s.hold &&
      !s.hold.searched &&
      t - s.hold.since >= (s.hold.kind === 'ardas' ? NG_ARDAS_MIN_MS : 0)
    ) {
      s.hold.searched = true;
      note('hold_search', {});
      onSearch('hold');
    }
    if (!s.hold) talkCheck(t);
  }

  // One classifier window: { speech, music, singing } (YAMNet class scores).
  function sound(r) {
    if (!s.on || !r) return;
    const t = now();
    s.sm.push({ t, sung: sung(r), voice: r.speech + r.singing >= 0.15 });
    while (s.sm.length && t - s.sm[0].t > NG_KEEP_MS) s.sm.shift();
    // Already on an Ardas pangti (put up a moment before the speech was clear): Ardas.
    if (!s.hold && following() && s.screen.ours && ardasNow(s.screen, false)) {
      note('ardas_detected', { shabadId: s.screen.shabadId, on: 'following' });
      raise('ardas', 'ardas');
    }
    // Singing is back: the models search afresh (the Shabad from before may not be the one
    // sung); the slide stays until a Shabad is put up.
    if (s.hold && t - s.hold.since >= NG_ARDAS_MIN_MS && sungLong()) {
      setHold(null, 'singing');
      onSearch('singing');
    }
    tick();
  }

  // The words the driving model heard in its latest window.
  function heard(text) {
    if (!s.on) return;
    const t = now();
    const raw = (text || '').trim();
    if (!raw) return;
    s.lastHyp = heardForComparing(raw).slice(-FIT_HYP_CHARS);
    if (s.lines && following() && s.lastHyp.length >= FIT_HYP_MIN) {
      const fit = maxLineScore(s.lastHyp, s.lines, FIT_MIN_LINE_CHARS);
      s.hops.push({ t, fit: fit >= NG_FIT });
      while (s.hops.length && t - s.hops[0].t > NG_KEEP_MS) s.hops.shift();
    }
    s.texts.push({ t, text: raw });
    while (s.texts.length && t - s.texts[0].t > NG_RET_TEXT_MS) s.texts.shift();
    if (t - s.retAt < NG_RET_EVERY_MS || !searchIndex) return;
    const joined = s.texts
      .map((x) => x.text)
      .join(' ')
      .trim();
    if (joined.length < 12) return;
    s.retAt = t;
    const at = s;
    Promise.resolve(searchIndex(joined.slice(-120)))
      .then((top) => {
        if (s !== at) return;
        s.ret.push({ t, top: top || 0 });
        while (s.ret.length && t - s.ret[0].t > NG_KEEP_MS) s.ret.shift();
      })
      .catch(() => {});
  }

  // The driving model wants this card on screen: { shabadId, verseId }. searching: it is not
  // following a Shabad now (a first find). Returns false to keep it off the screen.
  function offer(card, searching = false) {
    if (!s.on || !card) return true;
    const t = now();
    if (ardasMarker(card) && ardasNow(card, searching)) {
      if (!s.screen.ours) return false; // the sevadaar's Bani or ceremony: never covered
      if (!s.hold || s.hold.kind !== 'ardas') note('ardas_detected', { shabadId: card.shabadId });
      raise('ardas', 'ardas');
      return false;
    }
    if (!s.hold) return true;
    // The Shabad on screen moving on, or another Shabad, after the Ardas has had its pauri: the
    // Hukamnama, kirtan or paath starting. The Shabad from before the hold only when the audio
    // matches its lines (the search drifts back to it during a read Hukamnama).
    if (
      !ardasShabad(card.shabadId) &&
      (s.hold.kind !== 'ardas' || t - s.hold.since >= NG_ARDAS_MIN_MS) &&
      (Number(card.shabadId) !== Number(s.before) || beforeHeard())
    ) {
      // It has NG_TALK_PROBATION_MS to be read on, or it was a quoted pangti and the hold comes
      // back.
      s.probation = {
        until: t + NG_TALK_PROBATION_MS,
        progress: 0,
        kind: s.hold.kind,
        shabadId: card.shabadId,
      };
      setHold(null, 'shabad');
      return true;
    }
    return false;
  }

  // The screen changed: label { shabadId, verseId, bani, ceremony, slide }; byModel: Autopilot
  // put it up (false: the sevadaar did, which ends a hold).
  function screen(label, byModel) {
    const t = now();
    const prev = s.screen;
    const next = {
      shabadId: label.shabadId ?? prev.shabadId,
      verseId: label.slide ? prev.verseId : (label.verseId ?? null),
      bani: label.bani ?? label.ceremony ?? null,
      slide: label.slide || null,
      ours: !!byModel,
    };
    if (label.slide) next.shabadId = prev.shabadId; // a slide: the Shabad under it stays
    if (!byModel && s.hold) setHold(null, 'sevadaar');
    if (!byModel) s.probation = null;
    if (byModel && !label.slide) {
      if (next.shabadId !== prev.shabadId) {
        s.lockAt = t;
        if (s.probation) s.probation = { ...s.probation, progress: 0, shabadId: next.shabadId };
      } else if (next.verseId !== prev.verseId && next.verseId != null) {
        s.progress.push(t);
        while (s.progress.length && t - s.progress[0] > NG_KEEP_MS) s.progress.shift();
        if (s.probation) s.probation.progress += 1;
      }
    }
    s.screen = next;
    if (next.shabadId !== prev.shabadId) {
      s.lines = null;
      const sid = next.shabadId;
      if (sid != null && linesOf) {
        const at = s;
        Promise.resolve(linesOf(sid))
          .then((lines) => {
            if (s === at && s.screen.shabadId === sid)
              s.lines = (lines || []).map((l) => new Compared(l));
          })
          .catch(() => {});
      }
    }
  }

  // The sevadaar picked something themself: a hold is over, their choice stands.
  function dismiss() {
    if (s.hold) setHold(null, 'sevadaar');
    s.probation = null;
  }

  const kind = () => (s.hold ? s.hold.kind : null);
  // Voiced and not sung right now (the classifier), for the model's own slides (the Fateh).
  return {
    start,
    stop,
    setReading,
    sound,
    heard,
    offer,
    screen,
    dismiss,
    tick,
    kind,
    notSungNow,
    notSungLoose,
  };
}

module.exports = {
  createHoldDetector,
  ardasMarker,
  ardasShabad,
  NG_ARDAS_SHABADS,
  NG_ARDAS_MIN_MS,
  NG_SM_WINDOW_S,
  plainSpeech,
  sung,
};
