// The recording indicator in the Search / Voice Autopilot tab bar (tester builds).
//   Search tab: Record / Stop. Records while the sevadaar drives the screen and both engines
//               listen in the shadow (A/B/C); Stop ends the session and uploads it.
//   Both tabs:  while anything records, a red "Recording m:ss" with Stop, the one Stop however
//               the recording started (Stop on a Voice Autopilot recording ends Autopilot too).
// One recording at a time: while Voice Autopilot's Start records, Record waits (and the other
// way round, VoiceFollow.jsx).
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';

const recordingAsk = require('../shadow/recording');

const fmt = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const SearchRecord = ({ onSearchTab }) => {
  const [asked, setAsked] = useState(recordingAsk.state());
  const [now, setNow] = useState(Date.now());
  useEffect(() => recordingAsk.subscribe(setAsked), []);
  const on = asked.search || asked.autopilot;
  useEffect(() => {
    if (!on) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  if (!on && !onSearchTab) return null;
  if (!on) {
    return (
      <button
        type="button"
        className="vf-record"
        title="Records the microphone and what is on screen, to make Voice Autopilot better"
        onClick={() => recordingAsk.set('search', true)}
      >
        <span className="vf-record-dot" />
        Record
      </button>
    );
  }
  const time = fmt(now - (asked.since || now));
  return (
    <span
      className="vf-record is-on"
      title={asked.search ? 'Search tab recording' : 'Voice Autopilot recording'}
    >
      <span className="vf-record-dot" />
      {asked.search ? `Recording ${time}` : `Recording ${time} · Voice Autopilot`}
      <button
        type="button"
        className="vf-record-stop"
        onClick={() => recordingAsk.set(asked.search ? 'search' : 'autopilot', false)}
      >
        Stop
      </button>
    </span>
  );
};

SearchRecord.propTypes = {
  onSearchTab: PropTypes.bool.isRequired,
};

export default SearchRecord;
