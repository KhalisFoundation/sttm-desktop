// Unit tests for slideRespect.js — run with: node --test www/main/addons/voice-follow/components/
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { createSlideRespect, SLIDE_HOLD_MS } = require('./slideRespect');

describe('the slide the sevadaar puts up', () => {
  it('nothing asked for: Autopilot writes as always', () => {
    assert.equal(createSlideRespect().holds(5000, true), false);
  });
  it('stays for the hold, then Autopilot carries on', () => {
    const s = createSlideRespect();
    s.asked(1000);
    assert.equal(s.holds(1001, true), true);
    assert.equal(s.holds(1000 + SLIDE_HOLD_MS - 1, true), true);
    assert.equal(s.holds(1000 + SLIDE_HOLD_MS, true), false);
  });
  it('taken down by the sevadaar: no hold', () => {
    const s = createSlideRespect();
    s.asked(1000);
    assert.equal(s.holds(1500, false), false);
  });
  it('pressed again: the time starts again', () => {
    const s = createSlideRespect();
    s.asked(1000);
    s.asked(9000);
    assert.equal(s.leftMs(9000), SLIDE_HOLD_MS);
  });
  it('released (Autopilot’s own slide, or a Shabad tapped): no hold', () => {
    const s = createSlideRespect();
    s.asked(1000);
    s.release();
    assert.equal(s.holds(1500, true), false);
  });
});
