// Microphone check shared by STTM Data recording (RecordingControls) and Voice Autopilot:
// what kind of input a device is (from its name), and a live level bar that says whether we
// can hear it. Styles: www/src/scss/_mic-check.scss (.mic-level, .mic-tip).
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { MIC_PATTERNS, micKind, MIC_WARN } from './kind';

export { MIC_PATTERNS, micKind, MIC_WARN };

// Live loudness of one input (0..1), and whether we have heard anything in the last few seconds.
export const useInputLevel = (deviceId, active) => {
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(null); // null: still listening, true/false after ~2 s
  useEffect(() => {
    if (!active) return undefined;
    let stopped = false;
    let stream = null;
    let ctx = null;
    let timer = null;
    setLevel(0);
    setHeard(null);
    const opened = Date.now();
    let lastSound = 0;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: !deviceId || deviceId === 'default' ? undefined : { exact: deviceId },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        if (stopped) {
          // Another input was picked while this one was opening: let it go.
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        timer = setInterval(() => {
          analyser.getFloatTimeDomainData(buf);
          let peak = 0;
          for (let i = 0; i < buf.length; i += 1) peak = Math.max(peak, Math.abs(buf[i]));
          const db = 20 * Math.log10(peak || 1e-6); // -120 (silence) .. 0 (full scale)
          setLevel(Math.max(0, Math.min(1, (db + 60) / 60)));
          const now = Date.now();
          if (db > -50) lastSound = now;
          if (now - opened > 2000) setHeard(now - lastSound < 3000);
        }, 100);
      } catch (_) {
        if (!stopped) setHeard(false);
      }
    })();
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (ctx) ctx.close().catch(() => {});
    };
  }, [deviceId, active]);
  return { level, heard };
};

export const LevelMeter = ({ level, heard, compact }) => (
  <span className={`mic-level${compact ? ' compact' : ''}`}>
    <span className="mic-level-bar">
      <span
        className={`mic-level-fill${heard === false ? ' silent' : ''}`}
        style={{ width: `${Math.round(level * 100)}%` }}
      />
    </span>
    {!compact && (
      <span className={`mic-level-text${heard === false ? ' silent' : ''}`}>
        {heard === null && 'Listening...'}
        {heard === true && (
          <>
            <i className="fa fa-check" /> We can hear it
          </>
        )}
        {heard === false && (
          <>
            <i className="fa fa-exclamation-triangle" /> Silent: no sound from this input
          </>
        )}
      </span>
    )}
  </span>
);

LevelMeter.propTypes = {
  level: PropTypes.number,
  heard: PropTypes.bool,
  compact: PropTypes.bool,
};
