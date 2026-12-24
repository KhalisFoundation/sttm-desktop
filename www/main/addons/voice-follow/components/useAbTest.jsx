// Blind A/B on the Autopilot tab (tester builds): which bundle (a model with its own follower)
// Start hands the screen to, shown only as A or B (shadow/slots.js: drawn once per computer).
// The other bundle listens in the shadow. Chosen before Start and locked until Stop, so each
// recording has one driver. (A/B/C, where the sevadaar drives and both listen, is the Search
// tab's Record button: shadow/recording.js.)
// Every session records the sevadaar's own changes (human.jsonl) and each bundle's timeline
// (zipformer.jsonl, v6.jsonl); events.jsonl records every change of driver. Zipformer driving is the
// panel's own run; v6 driving writes v6's cards to the screen here, and its view (the panel's
// line, next line, candidates and heard words) is returned for the panel. The Ardas / talk hold
// is the app's (holdDetector.js), the same whichever bundle drives.
import React, { useEffect, useRef, useState } from 'react';
import { useStoreActions } from 'easy-peasy';
import GlobalState from '../../../common/store/GlobalState';
import { useNewShabad } from '../../../navigator/search/hooks/use-new-shabad';

const { slideStrings } = require('../../../common/constants/slidedb');
const bus = require('../shadow/bus');
const { asEngine, markSevadaar } = require('../shadow/source');
const v6 = require('../v6/client');
const { slots } = require('../shadow/slots');
const hold = require('../shadow/hold');

// A hook, called by VoiceFollow (which stays mounted while the Autopilot tab comes and goes), so
// the driver and v6's screen writes outlive the tab. running: the panel's run is on (Start).
// holdDetector: the app's Ardas / talk hold (holdDetector.js), which every card v6 would put up
// passes first, and which hears v6's words while v6 drives.
const useAbTest = ({ running, holdDetector }) => {
  const [slot, setSlot] = useState('A');
  const engine = slots()[slot];
  const [v6State, setV6State] = useState({ status: 'off' });
  const [v6View, setV6View] = useState(null);
  const v6ShownRef = useRef(false); // v6 has a line of its own on screen (not searching)
  const holdDetectorRef = useRef(holdDetector);
  holdDetectorRef.current = holdDetector;
  const navActions = useStoreActions((actions) => actions.navigator);
  const changeActiveShabad = useNewShabad();
  const changeRef = useRef(changeActiveShabad);
  changeRef.current = changeActiveShabad;

  const driver = running ? engine : null;
  const driverRef = useRef(driver);
  driverRef.current = driver;

  // v6's card on the real screen, credited to v6.
  const showV6 = (label) => {
    asEngine('v6', () => {
      const nav = GlobalState.getState().navigator;
      if (label.verseId != null) {
        const inShabad =
          nav.activeShabadId === label.shabadId && !nav.isSundarGutkaBani && !nav.isCeremonyBani;
        if (!inShabad) {
          changeRef.current(label.shabadId, label.verseId);
          return;
        }
        if (nav.isMiscSlide) navActions.setIsMiscSlide(false);
        navActions.setActiveVerseId(label.verseId);
        return;
      }
      if (navActions.setIsAnnouncement) navActions.setIsAnnouncement(false);
      // Every guru-name chant shows ਵਾਹਿਗੁਰੂ, as on the iPhone app; the tracker keeps the name
      // (its hold is per name) and v6.jsonl logs it.
      navActions.setMiscSlideText(slideStrings.waheguru);
      navActions.setIsMiscSlide(true);
    });
  };
  const showV6Ref = useRef(showV6);
  showV6Ref.current = showV6;

  // The driver goes to the session's events. Every Start is a cold start: the screen is on the
  // Waheguru slide (VoiceFollow.jsx startSlide) and v6 has nothing left from before the last Stop.
  useEffect(() => {
    bus.setDriver(driver);
    if (driver === 'v6') {
      v6ShownRef.current = false;
      setV6View(null);
      v6.reset();
    }
  }, [driver]);

  // A hold began, or singing is back (holdDetector.js): v6 searches afresh.
  useEffect(
    () =>
      hold.onSearch(() => {
        v6ShownRef.current = false;
        v6.reset();
      }),
    [],
  );

  useEffect(
    () =>
      v6.onMessage((msg) => {
        if (msg.type === 'progress') setV6State({ status: 'download', value: msg.value });
        else if (msg.type === 'ready') {
          setV6State({ status: 'listening' });
          setV6View(null);
        } else if (msg.type === 'hop') {
          setV6State({ status: 'listening' });
          if (driverRef.current === 'v6' && holdDetectorRef.current)
            holdDetectorRef.current.heard(msg.text);
          setV6View({ ...msg.view, heard: msg.heard });
        } else if (msg.type === 'error') setV6State({ status: 'error', message: msg.message });
        else if (msg.type === 'card' && driverRef.current === 'v6') {
          const c = msg.card;
          if (c.verseId == null) {
            // v6's own Simran or chant card: not over the hold's slide.
            if (!hold.active()) showV6Ref.current({ slide: c.chant || true });
            return;
          }
          // Every line passes the Ardas / talk hold first (an Ardas pangti said raises it).
          const hd = holdDetectorRef.current;
          if (hd && !hd.offer(c, !v6ShownRef.current)) return;
          v6ShownRef.current = true;
          showV6Ref.current(c);
        }
      }),
    [],
  );

  // Nothing names a bundle: v6's one-time download shows under its letter.
  const v6Slot = slots().A === 'v6' ? 'A' : 'B';
  let v6Note = '';
  if (v6State.status === 'download')
    v6Note = `${v6Slot} downloading ${Math.round(v6State.value * 100)}%`;
  else if (v6State.status === 'error') v6Note = `${v6Slot} error`;
  const strip = (
    <div className="vf-ab" title={v6State.status === 'error' ? v6State.message : undefined}>
      <span>Drives the screen</span>
      <span className="vf-ab-seg">
        {['A', 'B'].map((id) => (
          <button
            key={id}
            type="button"
            className={`vf-ab-chip${slot === id ? ' is-on' : ''}`}
            disabled={running}
            title={running ? 'Stop to change' : `${id} drives the screen from Start`}
            onClick={() => setSlot(id)}
          >
            {id}
          </button>
        ))}
      </span>
      {v6Note && <span className="vf-ab-note">{v6Note}</span>}
    </div>
  );
  // A candidate tapped in the panel while v6 drives: the sevadaar's change, which v6 then
  // follows on from (ShadowCollector's screen watcher guides it).
  const pickV6 = (c) => {
    markSevadaar(); // the sevadaar's change: a hold is over (holdDetector.js sees who changed it)
    changeRef.current(c.shabadId, c.verseId);
  };
  // The panel's view while v6 drives (an empty one until v6 has heard its first window).
  const empty = { card: null, line: null, next: null, atEnd: false, cands: [], heard: '' };
  return {
    engine,
    strip,
    v6View: driver === 'v6' ? v6View || empty : null,
    pickV6,
  };
};

export default useAbTest;
