// Sends Khalis Autopilot's logs to Khalis Foundation, so a problem at a Gurdwara Sahib can be seen and
// fixed: what Autopilot decided (engine/session-log.js: events.jsonl, ids and timings only; never audio,
// never what was heard) and the diagnostics log (shadow/diag.js: errors.log). No audio is ever sent.
//
// The app holds no key. For each file it asks the STTM API for a one-file upload address,
//   POST /autopilot/upload-link { device, session, file, size }  ->  { url }
// (`device` is the id the details were saved under, accessRequest.js; the server takes only session.json,
// events.jsonl and errors.log, of at most MAX_BYTES), and PUTs the file to that address. The address
// lets it write that one file for a few minutes and nothing else.
//
// events.jsonl on the computer is one file for every run; each run (session) is sent as its own folder:
// session.json (when, which versions, what kind of computer) and that run's events.jsonl. A run still
// going is sent again every LIVE_EVERY_MS, so a long diwan is not seen only after it ends. What could not
// be sent stays and goes at a later pass.
const MAX_BYTES = 10e6;
const LIVE_EVERY_MS = 15 * 60 * 1000;
const ERRORS_SESSION = 'errors';

const bytesOf = (text) => Buffer.byteLength(text, 'utf8');

// The end of `text` that fits in `max` bytes, from the start of a line.
const tailThatFits = (text, max) => {
  if (bytesOf(text) <= max) return text;
  const cut = Buffer.from(text, 'utf8').subarray(-max).toString('utf8');
  return cut.slice(cut.indexOf('\n') + 1);
};

// events.jsonl -> the runs in it, in order: [{ id, lines, start, end }] (start and end are those events,
// when the run has them). A line without a run's id belongs to the run before it.
const sessionsIn = (text) => {
  const sessions = [];
  const byId = new Map();
  let current = null;
  text.split('\n').forEach((line) => {
    if (!line.trim()) return;
    let event = null;
    try {
      event = JSON.parse(line);
    } catch (_) {
      return; // a line cut short by a crash
    }
    if (event.session != null) {
      const id = String(event.session);
      current = byId.get(id);
      if (!current) {
        current = { id, lines: [], start: null, end: null };
        byId.set(id, current);
        sessions.push(current);
      }
    }
    if (!current) return;
    current.lines.push(line);
    if (event.type === 'session_start') current.start = event;
    if (event.type === 'session_end') current.end = event;
  });
  return sessions;
};

// A run's events as sent: all of them, or without the sound classifier's line every two seconds when
// that is what makes it too large, or else its end.
const eventsText = (session) => {
  const join = (lines) => `${lines.join('\n')}\n`;
  const all = join(session.lines);
  if (bytesOf(all) <= MAX_BYTES) return all;
  const lean = join(session.lines.filter((line) => !line.includes('"type":"sm"')));
  return tailThatFits(lean, MAX_BYTES);
};

// Which runs to send now: a finished run whose events were not sent at this size, and the last run if it
// has not ended, at most every LIVE_EVERY_MS. state.sessions: { id: { bytes, at } }.
const pending = (sessions, state, now) => {
  const sent = (state && state.sessions) || {};
  return sessions.filter((session, index) => {
    const was = sent[session.id];
    const bytes = bytesOf(session.lines.join('\n'));
    if (was && was.bytes === bytes) return false;
    const live = !session.end && index === sessions.length - 1;
    return !live || !was || now - was.at >= LIVE_EVERY_MS;
  });
};

// session.json of a run: when it was, the versions and the computer, and who gave the details here.
const sessionJson = (session, { device, tester, machine, channel }) => {
  const first = JSON.parse(session.lines[0]);
  const start = session.start || first;
  return {
    id: session.id,
    device,
    tester,
    machine,
    channel,
    audio: false,
    startedAt: start.ts || null,
    endedAt: session.end ? session.end.ts : null,
    seconds: session.end ? session.end.seconds : null,
    app: start.v || null,
    feature: { version: start.feature || null, speechModel: start.speechModel || null },
  };
};

// run(): one pass. Resolves how many files were sent. Two calls at once share one pass.
//   readEvents(), readErrors()   the two logs as text ('' when not there)
//   readState(), writeState(s)   what was sent so far
//   facts()                      { device, tester, machine, channel }; no device: nothing is sent
//   link({ device, session, file, size })   resolves the upload address, or rejects
//   put(url, file, text)         sends; rejects when it fails
const createUploader = ({
  readEvents,
  readErrors,
  readState,
  writeState,
  facts,
  link,
  put,
  now,
}) => {
  let running = null;

  const send = async (device, session, file, text) => {
    const size = bytesOf(text);
    const url = await link({ device, session, file, size });
    await put(url, file, text);
  };

  const pass = async () => {
    const about = facts();
    if (!about || !about.device) return 0;
    const { device } = about;
    let state = { sessions: {}, errors: 0, ...(readState() || {}) };
    let count = 0;
    const sessions = sessionsIn(readEvents());
    const todo = pending(sessions, state, now());
    /* eslint-disable no-await-in-loop */
    for (let i = 0; i < todo.length; i += 1) {
      const session = todo[i];
      await send(device, session.id, 'events.jsonl', eventsText(session));
      await send(
        device,
        session.id,
        'session.json',
        JSON.stringify(sessionJson(session, about), null, 1),
      );
      const bytes = bytesOf(session.lines.join('\n'));
      state = { ...state, sessions: { ...state.sessions, [session.id]: { bytes, at: now() } } };
      writeState(state);
      count += 2;
    }
    /* eslint-enable no-await-in-loop */
    // Runs no longer in the log need no record.
    const known = new Set(sessions.map((session) => session.id));
    const kept = Object.fromEntries(Object.entries(state.sessions).filter(([id]) => known.has(id)));
    if (Object.keys(kept).length !== Object.keys(state.sessions).length) {
      state = { ...state, sessions: kept };
      writeState(state);
    }
    const errors = readErrors();
    if (errors && bytesOf(errors) !== state.errors) {
      await send(device, ERRORS_SESSION, 'errors.log', tailThatFits(errors, MAX_BYTES));
      writeState({ ...state, errors: bytesOf(errors) });
      count += 1;
    }
    return count;
  };

  return () => {
    if (!running) {
      running = pass().finally(() => {
        running = null;
      });
    }
    return running;
  };
};

// Only an https address of Azure Blob storage is written to.
const isUploadUrl = (url) => {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && hostname.endsWith('.blob.core.windows.net');
  } catch (_) {
    return false;
  }
};

module.exports = {
  MAX_BYTES,
  LIVE_EVERY_MS,
  sessionsIn,
  eventsText,
  pending,
  sessionJson,
  createUploader,
  isUploadUrl,
  tailThatFits,
};
