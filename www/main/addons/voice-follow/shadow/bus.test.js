// The shadow bus tells the app's own screen changes from the sevadaar's (visible mode).
// Run with: node --test www/main/addons/voice-follow/shadow/bus.test.js
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const bus = require('./bus');

const label = (shabadId, verseId, slide = null) => ({
  shabadId,
  verseId,
  bani: null,
  ceremony: null,
  slide,
});
const humanRows = (dir) =>
  fs
    .readFileSync(path.join(dir, 'human.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

describe('shadow bus: overrides in visible mode', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now());
    bus.setVisible(true);
  });
  afterEach(() => {
    bus.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the store taking the app’s slide down on the app’s own line change is not an override', () => {
    bus.system({ shabadId: 1, verseId: 10 });
    bus.human(label(1, 10));
    bus.system({ slide: true }); // the app's seeking slide
    bus.human(label(1, 10, 'waheguru'));
    bus.system({ verseId: 11 }); // the app moves the line while its slide is up
    bus.human(label(1, 11, 'waheguru'));
    bus.human(label(1, 11)); // the Shabad pane clears the slide as it shows the line
    const rows = humanRows(dir);
    assert.deepEqual(
      rows.map((r) => r.override),
      [false, false, false, false],
    );
  });

  it('the in-between screens of the app opening a Shabad are not overrides', () => {
    bus.system({ shabadId: 1, verseId: 10 });
    bus.human(label(1, 10));
    bus.system({ shabadId: 2, verseId: 20 });
    bus.human(label(1, 10)); // pane / tab / slide actions first: old screen
    bus.human(label(2, 10)); // new Shabad, old line
    bus.human(label(2, 20)); // done
    const rows = humanRows(dir);
    assert.deepEqual(
      rows.map((r) => [r.override, r.transit]),
      [
        [false, undefined],
        [undefined, true],
        [undefined, true],
        [false, undefined],
      ],
    );
  });

  it('a line the app never showed is the sevadaar’s, even right after an app change', () => {
    bus.system({ shabadId: 2, verseId: 20 });
    bus.human(label(2, 20));
    bus.human(label(2, 22)); // the sevadaar moves two pangtis on
    bus.human(label(5, 50)); // and opens another Shabad
    assert.deepEqual(
      humanRows(dir).map((r) => r.override),
      [false, true, true],
    );
  });
});

describe('shadow bus: Autopilot on screen before the session exists', () => {
  const events = (dir) =>
    fs
      .readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
  afterEach(() => {
    bus.end();
    bus.setVisible(false);
  });

  it('a session begun after Start records Autopilot as on screen from its first second', () => {
    bus.end();
    bus.setVisible(true); // Start: no session yet (it begins a moment later)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now());
    const ev = events(dir);
    assert.ok(ev.some((e) => e.type === 'vf_visible' && e.t === 0));
    bus.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a session begun with Autopilot off records nothing', () => {
    bus.end();
    bus.setVisible(false);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now());
    const f = path.join(dir, 'events.jsonl');
    assert.ok(!fs.existsSync(f) || !fs.readFileSync(f, 'utf8').includes('vf_visible'));
    bus.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('shadow bus: usage log with recording off', () => {
  const activity = (dir) =>
    fs
      .readFileSync(path.join(dir, 'activity.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
  const run = (opts) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now() - 2500, opts); // 2 finished seconds by end()
    bus.level(0.05);
    bus.heard('abcdefgh ijk');
    bus.end();
    const rows = activity(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    return rows;
  };

  it('keeps the counts but never writes the heard words', () => {
    const rows = run({ audio: false });
    assert.ok(rows.length >= 1);
    assert.ok(rows.some((r) => r.letters > 0 && r.level > 0));
    rows.forEach((r) => assert.equal('text' in r, false));
  });

  it('a recording session still writes them', () => {
    const rows = run();
    assert.ok(rows.some((r) => r.text === 'abcdefgh ijk'));
  });

  it('says whether the running session records audio', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now(), { audio: false });
    assert.equal(bus.audioOn(), false);
    bus.begin(dir, Date.now());
    assert.equal(bus.audioOn(), true);
    bus.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('shadow bus: how often the live score runs', () => {
  it('every 30 s while it is quick, and less often once it takes long', () => {
    assert.equal(bus.saveGap(0), 30);
    assert.equal(bus.saveGap(20), 30);
    assert.equal(bus.saveGap(300), 300);
  });
});
