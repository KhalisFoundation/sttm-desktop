// The connection guide: a pop-up over STTM that walks a sevadaar, one question at a time, from
// "Is STTM on the same computer as your livestream?" to the mixer heard through the right input.
// Opened by "How to connect" on the microphone warning (MicAdvice.jsx). Design: the "Mixer setup
// guide mockups" canvas; drawings in connectGuideArt.js.
//
// Paths (each answer opens the next screen; Back returns the way the sevadaar came):
//   start ─ same computer → same ───────────────────────────────────────────────┐
//         └ separate laptop / not sure → access ─ no mixer → noMixer               │
//                                              └ yes → ports                       │
//   ports ─ USB-B / USB-C → usbFree ─ empty ─────────┐                             │
//         │                         └ used ──────────┤                             │
//         ├ XLR only ────────────────────────────────┴→ distance                  │
//         └ not sure → photo (WhatsApp)                   ├ near → setupUsb (USB port free)
//                                                         │        setupInterface (taken, XLR)
//                                                         ├ far  → setupLong        ├→ check ─ yes → done
//                                                         └ none → noMixer (no cable)  └ no  → trouble
// Every mixer path asks the distance: an audio interface needs a cable to the laptop too.
// The answers: "Keep the laptop mic" = cant, "Set it up later" = later, Start Autopilot on the last
// screen = mixer when the input picked is named as one, or the sevadaar says there that the mixer is
// wired into it; otherwise other. Only mixer is saved (micReminder.js): it stops the warning.
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';
import { micKind, useInputLevel } from '../../../common/mic-check';

const { shell } = require('electron');
const art = require('./connectGuideArt');
const { WHATSAPP_URL } = require('./guideLinks');
const { WARN_KINDS, reminderKind } = require('./micReminder');

const BUY = {
  usbB: 'https://www.amazon.com/s?k=USB+B+printer+cable',
  usbC: 'https://www.amazon.com/s?k=USB+C+cable',
  scarlett: 'https://www.amazon.com/s?k=Focusrite+Scarlett+Solo',
  maono: 'https://www.amazon.com/dp/B0GXHQ8WV2',
  um2: 'https://www.amazon.com/s?k=Behringer+U-PHORIA+UM2',
  xlr: 'https://www.amazon.com/s?k=XLR+cable',
  iface: 'https://www.amazon.com/s?k=USB+audio+interface',
  dji: 'https://www.amazon.com/s?k=DJI+Mic+wireless+microphone',
};
const STEPS = ['STEP_START', 'STEP_ACCESS', 'STEP_MIXER', 'STEP_CONNECT', 'STEP_CHECK'];

// Small line icons (24px grid), drawn like the mock-ups.
const ICON = {
  x: <path d="M6 6l12 12M18 6L6 18" />,
  left: <path d="M15 6l-6 6 6 6" />,
  right: <path d="M9 6l6 6-6 6" />,
  check: <path d="M20 6L9 17l-5-5" />,
  warn: (
    <>
      <path d="M12 9v4M12 17h.01" />
      <path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0014 0M12 18v3M9 21h6" />
    </>
  ),
  camera: (
    <>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  tag: (
    <>
      <path d="M3 12V4h8l10 10-8 8z" />
      <circle cx="7.5" cy="8.5" r="1.3" />
    </>
  ),
  screen: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="1.5" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  laptop: (
    <>
      <rect x="4" y="5" width="16" height="11" rx="1.5" />
      <path d="M2 19h20" />
    </>
  ),
};
const Icon = ({ name, size = 20, width = 2 }) => (
  <svg
    className={`vf-cg-ic is-${name}`}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {ICON[name]}
  </svg>
);
Icon.propTypes = {
  name: PropTypes.string.isRequired,
  size: PropTypes.number,
  width: PropTypes.number,
};

// eslint-disable-next-line react/no-danger -- static drawings shipped with the app
const Art = ({ name }) => (
  <span className="vf-cg-art" dangerouslySetInnerHTML={{ __html: art[name] }} />
);
Art.propTypes = { name: PropTypes.string.isRequired };

const Buy = ({ href, children }) => (
  <a className="vf-cg-ul" href={href}>
    {children}
  </a>
);
Buy.propTypes = { href: PropTypes.string.isRequired, children: PropTypes.node.isRequired };

// The guide's words are in www/locales/en.json, under VOICE_FOLLOW.CONNECT_GUIDE.
const g = (key) => i18n.t(`VOICE_FOLLOW.CONNECT_GUIDE.${key}`);
// A text with <b>bold</b> parts and numbered shop links (<1>…</1> takes links[0], <2>…</2> links[1]),
// as React nodes. The text is never read as HTML.
const rich = (key, links = []) => {
  const text = g(key);
  const out = [];
  const part = /<(b|\d)>(.*?)<\/\1>/g;
  let last = 0;
  let m = part.exec(text);
  while (m) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      m[1] === 'b' ? (
        <b key={m.index}>{m[2]}</b>
      ) : (
        <Buy key={m.index} href={links[Number(m[1]) - 1]}>
          {m[2]}
        </Buy>
      ),
    );
    last = part.lastIndex;
    m = part.exec(text);
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
};

// One answer: drawing, title and one line. The whole card is the button: one click goes on with
// that answer. Nothing is picked for the sevadaar (a badge such as QUICKEST only informs).
const Card = ({ onGo, pic, title, sub, badge, tall }) => (
  <button type="button" className="vf-cg-card" onClick={onGo}>
    <span className={`vf-cg-pic${badge ? ' has-badge' : ''}${tall ? ' is-tall' : ''}`}>
      {badge && <span className="vf-cg-badge">{badge}</span>}
      <Art name={pic} />
    </span>
    <b className="vf-cg-card-title">{title}</b>
    <span className="vf-cg-card-sub">{sub}</span>
  </button>
);
Card.propTypes = {
  onGo: PropTypes.func.isRequired,
  pic: PropTypes.string.isRequired,
  title: PropTypes.node.isRequired,
  sub: PropTypes.node.isRequired,
  badge: PropTypes.string,
  tall: PropTypes.bool,
};

const Steps = ({ items }) => (
  <ol className="vf-cg-steps">
    {items.map((item, k) => (
      // eslint-disable-next-line react/no-array-index-key -- a fixed list
      <li key={k}>
        <span className="vf-cg-num">{k + 1}</span>
        <span>{item}</span>
      </li>
    ))}
  </ol>
);
Steps.propTypes = { items: PropTypes.arrayOf(PropTypes.node).isRequired };

const Note = ({ warm, children }) => (
  <p className={`vf-cg-note${warm ? ' is-warm' : ''}`}>{children}</p>
);
Note.propTypes = { warm: PropTypes.bool, children: PropTypes.node.isRequired };

// The real "Listening through" picker, with a live level bar for the input picked in it, and a line
// on the mixer: found and picked, or not found yet.
const InputCheck = ({ mics, shownMic, onPickMic, found }) => {
  const id = shownMic ? shownMic.deviceId : '';
  const { level, heard } = useInputLevel(id, !!shownMic && !!shownMic.label);
  let state = g('LEVEL_WAIT');
  if (heard === true) state = g('LEVEL_ON');
  if (heard === false) state = g('LEVEL_OFF');
  return (
    <div className="vf-cg-input">
      <span className="vf-cg-input-label">{g('LISTENING_THROUGH')}</span>
      <span className="vf-cg-input-pick">
        <Icon name="laptop" size={18} width={1.8} />
        <select
          value={id}
          onChange={(e) => onPickMic(e.target.value)}
          aria-label={g('LISTENING_THROUGH')}
        >
          {!shownMic && <option value="">{g('DEFAULT_MIC')}</option>}
          {mics.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || g('MIC')}
            </option>
          ))}
        </select>
      </span>
      <span className="vf-cg-meter">
        <span
          className={heard === false ? 'is-silent' : ''}
          style={{ width: `${Math.round(level * 100)}%` }}
        />
      </span>
      <span
        className={`vf-cg-heard${heard === true ? ' is-on' : ''}${heard === false ? ' is-off' : ''}`}
      >
        {heard === true && <Icon name="check" size={16} width={2.6} />}
        {heard === false && <Icon name="warn" size={16} />}
        {state}
      </span>
      {found && <span className={`vf-cg-found${found.ok ? ' is-ok' : ''}`}>{found.text}</span>}
    </div>
  );
};
InputCheck.propTypes = {
  mics: PropTypes.arrayOf(PropTypes.object).isRequired,
  shownMic: PropTypes.object,
  onPickMic: PropTypes.func.isRequired,
  found: PropTypes.shape({ ok: PropTypes.bool, text: PropTypes.node }),
};

const ConnectGuide = ({
  onClose,
  onChoose,
  mics = [],
  shownMic = null,
  chosenMic = '',
  onPickMic = () => {},
  onPhone = null,
  onStart = () => {},
}) => {
  const [trail, setTrail] = useState(['start']);
  // Whether the mixer's USB port is free for STTM: set by the port answers, read by "near".
  const [usbFree, setUsbFree] = useState(true);
  const at = trail[trail.length - 1];
  const go = (next) => setTrail((t) => [...t, next]);
  const back = () => setTrail((t) => (t.length > 1 ? t.slice(0, -1) : t));
  const cardRef = useRef(null);
  const bodyRef = useRef(null);

  // The sound check listens to the mixer on its own, by the same rule as the STTM Data recording
  // (RecordingControls): the first input named as a mixer is picked. With none, the input stays as
  // it is. Once the sevadaar picks an input by hand, it is theirs.
  const byHandRef = useRef(false);
  // The microphone before the guide picked one, put back when the guide closes before the sound was
  // confirmed. null: nothing to put back.
  const beforeRef = useRef(null);
  // The same microphone, remembered after the sound was confirmed too, for "Keep the laptop mic".
  const movedFromRef = useRef(null);
  const onPickRef = useRef(onPickMic);
  onPickRef.current = onPickMic;
  useEffect(
    () => () => {
      if (beforeRef.current !== null) onPickRef.current(beforeRef.current);
    },
    [],
  );
  const [autoPicked, setAutoPicked] = useState('');
  const checking = at === 'check' || at === 'same';
  const currentId = shownMic ? shownMic.deviceId : '';
  const onMixer = !!shownMic && micKind(shownMic.label) === 'mixer';
  // The bar moves with the sound of the room too, so the guide calls an input the mixer only when its
  // name says so, or the sevadaar does: a mixer can be wired into the laptop's own input.
  const micLabel = shownMic ? shownMic.label : '';
  const [saidMixer, setSaidMixer] = useState(null);
  const notMixer = !onMixer && saidMixer !== micLabel;
  // Surely another kind of microphone (the laptop's own, a webcam, a phone, earphones), or only a name
  // that does not tell.
  const other = WARN_KINDS.includes(reminderKind(micKind(micLabel), micLabel))
    ? 'DONE_OTHER'
    : 'DONE_UNSURE';
  const micIds = mics.map((d) => d.deviceId).join('|');
  useEffect(() => {
    if (!checking || byHandRef.current || onMixer) return;
    const mixer = mics.find((d) => micKind(d.label) === 'mixer');
    if (!mixer || mixer.deviceId === currentId) return;
    if (beforeRef.current === null) beforeRef.current = chosenMic;
    if (movedFromRef.current === null) movedFromRef.current = chosenMic;
    setAutoPicked(mixer.deviceId);
    onPickMic(mixer.deviceId);
  }, [checking, micIds, currentId]);
  const pickByHand = (deviceId) => {
    byHandRef.current = true;
    beforeRef.current = null;
    movedFromRef.current = null;
    onPickMic(deviceId);
  };
  let found = null;
  if (onMixer) {
    if (autoPicked === currentId) {
      found = { ok: true, text: g('MIXER_FOUND') };
    }
  } else if (!byHandRef.current) {
    found = { ok: false, text: g('MIXER_NOT_FOUND') };
  }

  // Closing gives the keyboard back to the button that opened the guide. (Before the effect below,
  // which moves it to the pop-up.)
  useEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (opener && opener.isConnected && opener.focus) opener.focus();
    };
  }, []);

  // Each screen starts at the top, with the keyboard on the pop-up.
  useEffect(() => {
    if (at === 'done') beforeRef.current = null; // the sound was confirmed
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    if (cardRef.current) cardRef.current.focus();
  }, [at]);

  // Links open in the browser. A plain listener on the pop-up: the click must stop before the page's
  // body, where menu.js would open the link a second time (React's own handlers run there too).
  useEffect(() => {
    const el = cardRef.current;
    const onLink = (e) => {
      const link = e.target.closest && e.target.closest('a[href]');
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      const href = link.getAttribute('href');
      if (/^https:/i.test(href)) shell.openExternal(href);
    };
    el.addEventListener('click', onLink);
    return () => el.removeEventListener('click', onLink);
  }, []);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // The pop-up takes the keyboard: Esc closes it, Tab stays inside, nothing reaches the slides.
    const onKey = (e) => {
      const card = cardRef.current;
      if (!card) return;
      e.stopPropagation();
      if (e.key === 'Tab') {
        const items = [...card.querySelectorAll('button, a[href], select')];
        const i = items.indexOf(document.activeElement);
        let next = e.shiftKey ? i - 1 : i + 1;
        if (i < 0) next = e.shiftKey ? items.length - 1 : 0;
        e.preventDefault();
        items[(next + items.length) % items.length].focus();
        return;
      }
      if (!card.contains(document.activeElement)) {
        e.preventDefault();
        card.focus();
      }
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);

  const follow = (to) => (typeof to === 'function' ? to() : go(to));
  // eslint-disable-next-line react/prop-types -- passed straight on to Card
  const card = ({ to, ...props }) => <Card {...props} onGo={() => follow(to)} />;
  const toCheck = { label: g('CTA_CHECK'), to: 'check' };
  const plugged = { label: g('CTA_PLUGGED'), to: 'check' };
  const driver = <Note>{g('DRIVER_NOTE')}</Note>;
  const setup = (pic, rec, steps, buy, extra) => (
    <div className="vf-cg-split is-setup">
      <div className="vf-cg-col">
        <div className={`vf-cg-scene${rec ? ' is-rec' : ''}`}>
          <Art name={pic} />
        </div>
        <p className="vf-cg-buy">
          <b>{g('BUY')}</b> {buy}
        </p>
      </div>
      <div className="vf-cg-col is-gap">
        <Steps items={steps} />
        {extra}
      </div>
    </div>
  );
  const input = (
    <InputCheck
      mics={mics}
      shownMic={shownMic}
      onPickMic={pickByHand}
      found={checking ? found : null}
    />
  );
  // A row answer (the sound check): one click on the row goes on.
  const row = (to, kind, title, sub) => (
    <button type="button" className="vf-cg-card is-row" onClick={() => go(to)}>
      <span className={`vf-cg-dot is-${kind}`}>
        <Icon name={kind === 'ok' ? 'check' : 'warn'} size={20} width={kind === 'ok' ? 2.6 : 2} />
      </span>
      <span className="vf-cg-row-text">
        <b className="vf-cg-card-title">{title}</b>
        <span className="vf-cg-card-sub">{sub}</span>
      </span>
      <Icon name="right" size={18} width={2.2} />
    </button>
  );
  const prob = (title, text) => (
    <div className="vf-cg-prob" key={typeof title === 'string' ? title : undefined}>
      <Icon name="warn" size={18} />
      <div>
        <b>{title}</b>
        <span>{text}</span>
      </div>
    </div>
  );
  const done = (label, value, extra) => (
    <div className="vf-cg-done-row">
      <span className="vf-cg-dot is-ok is-small">
        <Icon name="check" size={17} width={2.4} />
      </span>
      <div>
        <span>{label}</span>
        <b>{value}</b>
        {extra}
      </div>
    </div>
  );
  const micName = (shownMic && shownMic.label) || g('DEFAULT_MIC');

  // Other options after "A cable isn't possible": there is a mixer, just no cable to the laptop.
  const noCable = trail[trail.length - 2] === 'distance';
  const SCREENS = {
    start: {
      step: 0,
      eyebrow: g('START_EYEBROW'),
      title: g('START_TITLE'),
      lead: g('START_LEAD'),
      body: (
        <div className="vf-cg-grid is-3">
          {card({
            to: 'same',
            pic: 'SAME',
            title: g('START_SAME'),
            sub: g('START_SAME_SUB'),
            badge: g('BADGE_QUICKEST'),
          })}
          {card({
            to: 'access',
            pic: 'SEPARATE',
            title: g('START_SEPARATE'),
            sub: g('START_SEPARATE_SUB'),
          })}
          {card({
            to: 'access',
            pic: 'UNSURE',
            title: g('START_UNSURE'),
            sub: g('START_UNSURE_SUB'),
          })}
        </div>
      ),
      left: (
        <span className="vf-cg-foot-text">
          {g('NO_MIXER_Q')}{' '}
          <button type="button" className="vf-cg-ul" onClick={() => go('noMixer')}>
            {g('SEE_OTHER')}
          </button>
        </span>
      ),
    },
    same: {
      // The mixer already reaches this computer: nothing to connect, so this is the Check step.
      step: 4,
      eyebrow: g('SAME_EYEBROW'),
      title: g('SAME_TITLE'),
      lead: g('SAME_LEAD'),
      body: (
        <div className="vf-cg-split">
          {input}
          <div className="vf-cg-col is-gap">
            <Steps items={[rich('SAME_STEP1'), g('SAME_STEP2')]} />
            <Note>{rich('SAME_NOTE')}</Note>
          </div>
        </div>
      ),
      cta: toCheck,
    },
    access: {
      step: 1,
      eyebrow: g('ACCESS_EYEBROW'),
      title: g('ACCESS_TITLE'),
      lead: g('ACCESS_LEAD'),
      body: (
        <div className="vf-cg-grid is-2">
          {card({
            to: 'ports',
            pic: 'REACH',
            title: g('ACCESS_YES'),
            sub: g('ACCESS_YES_SUB'),
            tall: true,
          })}
          {card({
            to: 'noMixer',
            pic: 'LAPTOP_MIC',
            title: g('ACCESS_NO'),
            sub: g('ACCESS_NO_SUB'),
            tall: true,
          })}
        </div>
      ),
    },
    ports: {
      step: 2,
      eyebrow: g('PORTS_EYEBROW'),
      title: g('PORTS_TITLE'),
      lead: g('PORTS_LEAD'),
      body: (
        <div className="vf-cg-grid is-4">
          {card({
            to: 'usbFree',
            pic: 'USB_B',
            title: g('PORTS_USB_B'),
            sub: g('PORTS_USB_B_SUB'),
            badge: g('BADGE_MOST_COMMON'),
          })}
          {card({
            to: 'usbFree',
            pic: 'USB_C',
            title: g('PORTS_USB_C'),
            sub: g('PORTS_USB_C_SUB'),
          })}
          {card({
            to: () => {
              setUsbFree(false);
              go('distance');
            },
            pic: 'XLR',
            title: g('PORTS_XLR'),
            sub: g('PORTS_XLR_SUB'),
          })}
          {card({
            to: 'photo',
            pic: 'UNSURE',
            title: g('PORTS_UNSURE'),
            sub: g('PORTS_UNSURE_SUB'),
          })}
        </div>
      ),
    },
    photo: {
      step: 2,
      eyebrow: g('PHOTO_EYEBROW'),
      title: g('PHOTO_TITLE'),
      lead: g('PHOTO_LEAD'),
      body: (
        <>
          <div className="vf-cg-grid is-3">
            {[
              ['camera', g('PHOTO_BACK'), g('PHOTO_BACK_SUB')],
              ['tag', g('PHOTO_MODEL'), g('PHOTO_MODEL_SUB')],
              ['screen', g('PHOTO_LIVE'), g('PHOTO_LIVE_SUB')],
            ].map(([icon, title, sub]) => (
              <div className="vf-cg-tile" key={icon}>
                <span className="vf-cg-tile-ic">
                  <Icon name={icon} size={20} width={1.9} />
                </span>
                <b>{title}</b>
                <span>{sub}</span>
              </div>
            ))}
          </div>
          <Note>{g('PHOTO_NOTE')}</Note>
        </>
      ),
      cta: { label: g('CTA_WHATSAPP'), run: () => shell.openExternal(WHATSAPP_URL) },
    },
    usbFree: {
      step: 2,
      eyebrow: g('USB_FREE_EYEBROW'),
      title: g('USB_FREE_TITLE'),
      lead: g('USB_FREE_LEAD'),
      body: (
        <>
          <div className="vf-cg-grid is-2">
            {card({
              to: () => {
                setUsbFree(true);
                go('distance');
              },
              pic: 'USB_FREE',
              title: g('USB_FREE_YES'),
              sub: g('USB_FREE_YES_SUB'),
            })}
            {card({
              to: () => {
                setUsbFree(false);
                go('distance');
              },
              pic: 'USB_USED',
              title: g('USB_FREE_NO'),
              sub: g('USB_FREE_NO_SUB'),
              badge: g('BADGE_VERY_COMMON'),
            })}
          </div>
          <Note warm>{rich('USB_FREE_NOTE')}</Note>
        </>
      ),
    },
    distance: {
      step: 2,
      eyebrow: g('DISTANCE_EYEBROW'),
      title: g('DISTANCE_TITLE'),
      lead: g(usbFree ? 'DISTANCE_LEAD' : 'DISTANCE_LEAD_CABLE'),
      body: (
        <div className="vf-cg-grid is-3">
          {card({
            to: usbFree ? 'setupUsb' : 'setupInterface',
            pic: 'NEAR',
            title: g('DISTANCE_NEAR'),
            sub: g('DISTANCE_NEAR_SUB'),
            badge: g('BADGE_BEST'),
          })}
          {card({
            to: 'setupLong',
            pic: 'FAR',
            title: g('DISTANCE_FAR'),
            sub: g('DISTANCE_FAR_SUB'),
          })}
          {card({
            to: 'noMixer',
            pic: 'WIRELESS',
            title: g('DISTANCE_NONE'),
            sub: g('DISTANCE_NONE_SUB'),
            badge: g('BADGE_LAST_RESORT'),
          })}
        </div>
      ),
    },
    setupUsb: {
      step: 3,
      eyebrow: g('SETUP_USB_EYEBROW'),
      title: g('SETUP_USB_TITLE'),
      lead: g('SETUP_USB_LEAD'),
      body: setup(
        'SETUP_USB',
        true,
        [g('SETUP_USB_STEP1'), g('SETUP_USB_STEP2')],
        rich('SETUP_USB_BUY', [BUY.usbB, BUY.usbC]),
        driver,
      ),
      cta: plugged,
    },
    setupInterface: {
      step: 3,
      eyebrow: g('SETUP_IFACE_EYEBROW'),
      title: g('SETUP_IFACE_TITLE'),
      lead: g('SETUP_IFACE_LEAD'),
      body: setup(
        'SETUP_INTERFACE',
        false,
        [rich('SETUP_IFACE_STEP1'), rich('SETUP_IFACE_STEP2')],
        rich('SETUP_IFACE_BUY', [BUY.scarlett, BUY.maono, BUY.um2, BUY.xlr]),
        driver,
      ),
      cta: plugged,
    },
    setupLong: {
      step: 3,
      eyebrow: g('SETUP_LONG_EYEBROW'),
      title: g('SETUP_LONG_TITLE'),
      lead: g('SETUP_LONG_LEAD'),
      body: setup(
        'SETUP_LONG',
        false,
        [g('SETUP_LONG_STEP1'), g('SETUP_LONG_STEP2')],
        rich('SETUP_LONG_BUY', [BUY.xlr, BUY.iface]),
        <Note>{g('SETUP_LONG_NOTE')}</Note>,
      ),
      cta: plugged,
    },
    wireless: {
      step: 3,
      eyebrow: g('WIRELESS_EYEBROW'),
      title: g('WIRELESS_TITLE'),
      lead: g('WIRELESS_LEAD'),
      body: setup(
        'WIRELESS',
        false,
        [g('WIRELESS_STEP1'), rich('WIRELESS_STEP2')],
        rich('WIRELESS_BUY', [BUY.dji]),
        <Note warm>{rich('WIRELESS_NOTE')}</Note>,
      ),
      cta: plugged,
    },
    check: {
      step: 4,
      eyebrow: g('CHECK_EYEBROW'),
      title: g('CHECK_TITLE'),
      lead: g('CHECK_LEAD'),
      body: (
        <div className="vf-cg-split">
          {input}
          <div className="vf-cg-col is-rows">
            <b className="vf-cg-ask">{g('CHECK_ASK')}</b>
            {row('done', 'ok', g('CHECK_YES'), g('CHECK_YES_SUB'))}
            {row('trouble', 'warn', g('CHECK_NO'), g('CHECK_NO_SUB'))}
          </div>
        </div>
      ),
    },
    trouble: {
      step: 4,
      eyebrow: g('TROUBLE_EYEBROW'),
      title: g('TROUBLE_TITLE'),
      lead: g('TROUBLE_LEAD'),
      body: (
        <div className="vf-cg-probs">
          {[1, 2, 3, 4, 5, 6].map((k) => prob(g(`TROUBLE_${k}`), rich(`TROUBLE_${k}_FIX`)))}
        </div>
      ),
      cta: { label: g('CTA_AGAIN'), run: () => setTrail((t) => [...t.slice(0, -1)]) },
    },
    done: {
      step: 4,
      eyebrow: g(notMixer ? 'CHECK_EYEBROW' : 'DONE_EYEBROW'),
      title: g(notMixer ? `${other}_TITLE` : 'DONE_TITLE'),
      lead: g(notMixer ? `${other}_LEAD` : 'DONE_LEAD'),
      body: notMixer ? (
        <>
          {input}
          <p className="vf-cg-foot-text">
            {g('WIRED_Q')}{' '}
            <button type="button" className="vf-cg-ul" onClick={() => setSaidMixer(micLabel)}>
              {g('WIRED_YES')}
            </button>
          </p>
        </>
      ) : (
        <div className="vf-cg-split is-done">
          <div className="vf-cg-scene is-rec is-done">
            <span className="vf-cg-connected">
              <Icon name="check" size={14} width={3} /> {g('DONE_BADGE')}
            </span>
            <Art name="CONNECTED" />
          </div>
          <div className="vf-cg-col">
            {done(g('LISTENING_THROUGH'), micName)}
            {done(g('DONE_SOUND'), g('DONE_SOUND_VALUE'))}
            {done(
              g('DONE_NEXT'),
              g('DONE_NEXT_VALUE'),
              <span className="vf-cg-small">{g('DONE_NEXT_NOTE')}</span>,
            )}
          </div>
        </div>
      ),
      cta: {
        label: g('CTA_START'),
        start: true,
        run: () => {
          onChoose(notMixer ? 'other' : 'mixer');
          onStart();
        },
      },
    },
    // Reached from "No mixer here", the start screen, or "A cable isn't possible".
    noMixer: {
      step: null,
      head: g('HEAD_OTHER'),
      eyebrow: g(noCable ? 'OTHER_EYEBROW_CABLE' : 'OTHER_EYEBROW'),
      title: g('OTHER_TITLE'),
      lead: g(noCable ? 'OTHER_LEAD_CABLE' : 'OTHER_LEAD'),
      body: (
        <div className={`vf-cg-grid ${onPhone ? 'is-4' : 'is-3'}`}>
          {onPhone &&
            card({
              to: () => {
                beforeRef.current = null; // the phone is the choice now
                onPhone();
              },
              pic: 'PHONE',
              title: g('OTHER_PHONE'),
              sub: g('OTHER_PHONE_SUB'),
              badge: g('BADGE_GOOD'),
            })}
          {card({
            to: 'wireless',
            pic: 'WIRELESS',
            title: g('OTHER_WIRELESS'),
            sub: g('OTHER_WIRELESS_SUB'),
          })}
          {card({
            to: () => {
              if (movedFromRef.current !== null) onPickMic(movedFromRef.current);
              onChoose('cant');
            },
            pic: 'LAPTOP_MIC',
            title: g('OTHER_LAPTOP'),
            sub: g('OTHER_LAPTOP_SUB'),
          })}
          {card({
            to: () => onChoose('later'),
            pic: 'LATER',
            title: g('OTHER_LATER'),
            sub: g('OTHER_LATER_SUB'),
          })}
        </div>
      ),
    },
  };
  const s = SCREENS[at];
  const head = s.head || g('HEAD');

  let cta = null;
  if (s.cta) {
    const run = s.cta.run || (() => go(s.cta.to));
    cta = (
      <button
        type="button"
        className={`vf-cg-cta vf2-switch ${s.cta.start ? 'vf-ap-go' : 'is-primary'}`}
        onClick={run}
      >
        {s.cta.start && <Icon name="mic" size={18} width={2.2} />}
        {s.cta.label}
        {!s.cta.start && <> &rarr;</>}
      </button>
    );
  }

  return createPortal(
    <div className="vf-cg-shade" role="presentation" onClick={onClose}>
      <div
        className="vf-cg"
        ref={cardRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="vf-cg-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="vf-cg-head">
          <div className="vf-cg-brand">
            <span>{g('BRAND')}</span>
            <b>{head}</b>
          </div>
          {s.step !== null && (
            <ol className="vf-cg-stepper" aria-label={g('STEPS_LABEL')}>
              {STEPS.map((name, k) => {
                let state = '';
                if (k < s.step) state = ' is-past';
                if (k === s.step) state = ' is-now';
                return (
                  <li key={name} className={state} aria-current={k === s.step ? 'step' : undefined}>
                    <span className="vf-cg-step-dot">
                      {k < s.step ? <Icon name="check" size={13} width={3} /> : k + 1}
                    </span>
                    {g(name)}
                  </li>
                );
              })}
            </ol>
          )}
          <button
            type="button"
            className="vf-cg-close"
            onClick={onClose}
            aria-label={g('CLOSE')}
            title={g('CLOSE')}
          >
            <Icon name="x" size={20} />
          </button>
        </div>
        <div className="vf-cg-body" ref={bodyRef}>
          <div className="vf-cg-intro">
            <span className="vf-cg-eyebrow">{s.eyebrow}</span>
            <h1 id="vf-cg-title">{s.title}</h1>
            <p>{s.lead}</p>
          </div>
          {s.body}
        </div>
        <div className="vf-cg-foot">
          {s.left ||
            (trail.length > 1 ? (
              <button type="button" className="vf-cg-back" onClick={back}>
                <Icon name="left" size={17} /> {g('BACK')}
              </button>
            ) : (
              <span />
            ))}
          <span className="vf-cg-foot-right">
            {at !== 'photo' && (
              <span className="vf-cg-foot-text">
                {g('NOT_SURE')}{' '}
                <button type="button" className="vf-cg-ul" onClick={() => go('photo')}>
                  {g('ASK_WHATSAPP')}
                </button>
              </span>
            )}
            {cta}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
};

ConnectGuide.propTypes = {
  onClose: PropTypes.func.isRequired,
  // The answer that closes the guide: 'later', 'cant', 'mixer' or 'other'
  onChoose: PropTypes.func.isRequired,
  mics: PropTypes.arrayOf(PropTypes.object),
  shownMic: PropTypes.object,
  chosenMic: PropTypes.string,
  onPickMic: PropTypes.func,
  // Given where a phone can be the microphone; without it the guide does not offer one.
  onPhone: PropTypes.func,
  onStart: PropTypes.func,
};

export default ConnectGuide;
