// "Computer check" in Khalis Autopilot's advanced settings (AutopilotSettingsPanel.jsx), and its card on
// the start screen.
// Runs engine/hwcheck.js (~5-10 s), shows a one-line verdict
// against the minimum bar for the experimental build, and lets a tester copy the details for Slack.
// The last result is kept per computer (localStorage) and written to the diagnostics log, so a session
// with problems can be checked against the computer's own result.
import React, { useState, useSyncExternalStore } from 'react';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';

const { clipboard } = require('electron');
const engine = require('../engine');
const hwcheck = require('../engine/hwcheck');
const shadowBus = require('../shadow/bus');
const { diag } = require('../shadow/diag');
const { SHADOW_BUILD, VF_FEATURE_VERSION } = require('../shadow/config');

const KEY = 'vfHwCheck';
const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || 'null');
  } catch (_) {
    return null;
  }
};
const save = (r) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(r));
  } catch (_) {
    /* best effort */
  }
};

// One result and one run for the whole panel: the card on the start screen and the check in the settings
// show the same.
let now = { last: load(), running: false };
const listeners = new Set();
const setNow = (change) => {
  now = { ...now, ...change };
  listeners.forEach((l) => l());
};
const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const check = async () => {
  if (now.running) return;
  setNow({ running: true });
  const r = await hwcheck.run(engine);
  save(r);
  setNow({ last: r, running: false });
  const line = hwcheck.summary(r, VF_FEATURE_VERSION);
  try {
    diag(`hw check: ${line}`);
    if (SHADOW_BUILD && shadowBus.active()) shadowBus.note({ type: 'hw_check', ...r });
  } catch (_) {
    /* logging never blocks the panel */
  }
};

const t = (key, vars) => i18n.t(`VOICE_FOLLOW.${key}`, vars);
const ICON = { great: 'fa-check-circle', ok: 'fa-check-circle', below: 'fa-exclamation-triangle' };
const verdictOf = (result) => (result.error ? 'below' : result.verdict);
const speedOf = (result) => {
  if (result.error) return t('HW_FAILED');
  const { key, vars } = hwcheck.speed(result);
  return t(key, vars);
};

const useHwCheck = () => {
  const { last, running } = useSyncExternalStore(subscribe, () => now);
  // A result counts only for the speech model it was measured on.
  return { running, result: last && (last.error || hwcheck.sameModel(last)) ? last : null };
};

// The card on the start screen: in words, whether this computer can run Khalis Autopilot. Its button
// runs the check the first time, and opens the whole check (onOpen) after that.
export const HwCard = ({ onOpen }) => {
  const { result, running } = useHwCheck();
  let look = { tone: 'none', icon: 'fa-tachometer', title: 'HW_CARD_NONE', desc: t('HW_CARD_WHY') };
  if (running) {
    look = {
      tone: 'none',
      icon: 'fa-circle-o-notch fa-spin',
      title: 'HW_TITLE',
      desc: t('HW_RUNNING'),
    };
  } else if (result) {
    const verdict = verdictOf(result);
    look = {
      tone: verdict,
      icon: ICON[verdict],
      title: verdict === 'below' ? 'HW_CARD_BELOW' : 'HW_CARD_PASSED',
      desc: t(result.error ? 'HW_FAILED' : `HW_${verdict.toUpperCase()}`),
    };
  }
  return (
    <div className={`vf-hw-card is-${look.tone}`}>
      {/* Keyed: Font Awesome swaps the icon for an svg, which React cannot change in place. */}
      <span className="vf-hw-card-icon" key={look.icon}>
        <i className={`fa ${look.icon}`} aria-hidden="true" />
      </span>
      <span className="vf-hw-card-text">
        <b>{t(look.title)}</b> <span className="vf-hw-card-desc">{look.desc}</span>
      </span>
      {!running && (
        <button type="button" className="vf-hw-card-more" onClick={result ? onOpen : check}>
          {t(result ? 'HW_CARD_DETAILS' : 'HW_CARD_RUN')}
        </button>
      )}
    </div>
  );
};
HwCard.propTypes = {
  onOpen: PropTypes.func.isRequired,
};

const HwCheck = () => {
  const { result, running } = useHwCheck();
  const [copied, setCopied] = useState(false);

  const again = () => {
    setCopied(false);
    check();
  };
  // Electron's clipboard: the app refuses the permission that navigator.clipboard needs (app.js).
  const copy = () => {
    try {
      clipboard.writeText(hwcheck.summary(result, VF_FEATURE_VERSION));
      setCopied(true);
    } catch (_) {
      setCopied(false);
    }
  };

  if (running) {
    return (
      <div className="vf-hw" key="running">
        <i className="fa fa-circle-o-notch fa-spin" aria-hidden="true" /> {t('HW_RUNNING')}
      </div>
    );
  }
  if (!result) {
    return (
      <div className="vf-hw" key="none">
        <button type="button" className="vf-hw-link" onClick={again}>
          {t('HW_CHECK')}
        </button>
      </div>
    );
  }
  const verdict = verdictOf(result);
  const s = result.specs || {};
  return (
    <div className={`vf-hw is-${verdict}`} key={verdict}>
      <div className="vf-hw-verdict">
        <i className={`fa ${ICON[verdict]}`} aria-hidden="true" />{' '}
        {t(result.error ? 'HW_FAILED' : `HW_${verdict.toUpperCase()}`)}
      </div>
      {!result.error && (
        <div
          className="vf-hw-detail"
          title={`${s.cpu} · ${s.cores} cores · ${s.ramGb} GB · ${s.os} ${s.arch}`}
        >
          {speedOf(result)}
          {result.streaming && ` · ${t('HW_STREAM')}`}
        </div>
      )}
      <div className="vf-hw-links">
        <button type="button" className="vf-hw-link" onClick={copy}>
          {t(copied ? 'HW_COPIED' : 'HW_COPY')}
        </button>
        <button type="button" className="vf-hw-link" onClick={again}>
          {t('HW_AGAIN')}
        </button>
      </div>
    </div>
  );
};

export default HwCheck;
