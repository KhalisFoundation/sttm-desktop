// Blind A/B on the Autopilot tab: which full model Start hands the screen to, shown only as A or B
// (shadow/slots.js: drawn once per computer). Both run this same harness: the one chosen here in the
// panel, the other in a hidden window (second/) on the same audio, writing only its timeline. Chosen
// before Start and locked until Stop, so each recording has one driver. (A/B/C, where the sevadaar
// drives and both listen, is the Search tab's Record button: shadow/recording.js.)
// Every session records the sevadaar's own changes (human.jsonl) and each model's timeline
// (zipformer.jsonl, sidak.jsonl); events.jsonl records every change of driver.
// Without two models, or on a computer that cannot run both (shadow/ab.js), Zipformer v1 drives alone.
import React, { useEffect, useState } from 'react';

const bus = require('../shadow/bus');
const { ab } = require('../shadow/ab');

const WHY = {
  light: 'A/B is off in Light mode',
  slow: 'A/B is off: this computer cannot run two models at once',
  behind: 'A/B is off: this computer fell behind with two models',
  failed: 'A/B is off: a model did not load',
};

// A hook, called by VoiceFollow (which stays mounted while the Autopilot tab comes and goes).
// running: the panel's run is on (Start). locked: another recording is on. inSecond: this is the
// hidden window itself, which has one model and no choice.
const useAbTest = ({ running, locked, inSecond }) => {
  const [, redraw] = useState(0);
  const test = inSecond ? null : ab();
  useEffect(() => (test ? test.subscribe(() => redraw((n) => n + 1)) : undefined), [test]);

  if (!test) return { engine: () => bus.panelName(), changing: false, strip: null };
  const { on, why, changing } = test.state();
  let strip = null;
  if (on || changing) {
    strip = (
      <div className="vf-ab">
        <span>Drives the screen</span>
        <span className="vf-ab-seg">
          {['A', 'B'].map((id) => (
            <button
              key={id}
              type="button"
              className={`vf-ab-chip${test.slot() === id ? ' is-on' : ''}`}
              disabled={running || locked || !!changing}
              title={running || locked ? 'Stop to change' : `${id} drives the screen from Start`}
              onClick={() => {
                test.choose(id);
                redraw((n) => n + 1);
              }}
            >
              {id}
            </button>
          ))}
        </span>
      </div>
    );
  } else if (WHY[why]) strip = <div className="vf-ab">{WHY[why]}</div>;
  // engine(): the model the panel runs now, and so the one that drives.
  return { engine: () => test.main(), changing: !!changing, settled: test.settled, strip };
};

export default useAbTest;
