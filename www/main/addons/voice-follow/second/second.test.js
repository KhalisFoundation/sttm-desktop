// The A/B's second window: its audio, when it stops, who may talk to it, and that it cannot reach the
// sangat's screen. Run with: node --test www/main/addons/voice-follow/second/second.test.js
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const feed = require('./feed');
const { createWatch, BEHIND_S } = require('./watch');
const { lockIpc } = require('./guard');
const { registerSecondWindow, CHANNEL } = require('./main-service');
const bus = require('../shadow/bus');

describe('second window', () => {
  it('hands each chunk on as it came, to the run that listens now', () => {
    assert.equal(feed.current(), null);
    feed.open(48000, 'x');
    const f = feed.current();
    const got = [];
    const a = f.node();
    a.port.onmessage = (e) => got.push(['a', e.data]);
    f.push(1);
    const b = f.node();
    b.port.onmessage = (e) => got.push(['b', e.data]);
    a.disconnect(); // the old run's cleanup comes late: the new one still hears
    f.push(2);
    b.disconnect();
    f.push(3);
    assert.deepEqual(got, [
      ['a', 1],
      ['b', 2],
    ]);
    feed.close();
    assert.equal(feed.current(), null);
  });

  it('is behind only after a wait without a break, and says so once', () => {
    let t = 0;
    let n = 0;
    const w = createWatch({ now: () => t });
    const run = (seconds, waiting) => {
      for (let k = 0; k < seconds * 10; k += 1) {
        t += 100;
        w.observe(waiting);
      }
    };
    run(60, 2); // nobody asked
    w.arm(() => {
      n += 1;
    });
    run(BEHIND_S - 1, 0.8);
    run(0.1, 0.1);
    run(BEHIND_S - 1, 0.8);
    assert.equal(n, 0);
    run(3, 0.8);
    assert.equal(n, 1);
    run(60, 2);
    assert.equal(n, 1);
    assert.equal(w.trip({ busy: 1 }), false); // already stopped: the harness pauses as it always did
    w.arm(() => {
      n += 1;
    });
    assert.equal(w.trip({ busy: 1 }), true);
    assert.equal(n, 2);
  });

  it('cannot send anything to the projector or the settings', () => {
    const sent = [];
    const ipc = { send: (...a) => sent.push(a), sendToHost: (...a) => sent.push(a) };
    lockIpc(ipc);
    [
      'show-line',
      'update-viewer-setting',
      'save-overlay-settings',
      'voice-follow:retrieval-x',
    ].forEach((c) => ipc.send(c, 'x'));
    ipc.sendToHost('x');
    assert.deepEqual(sent, []);
    ipc.send(CHANNEL, { type: 'up' });
    assert.deepEqual(sent, [[CHANNEL, { type: 'up' }]]);
  });

  it('is opened by the main window only, and is told what it missed while loading', () => {
    const ipcMain = new EventEmitter();
    const contents = () => {
      const c = new EventEmitter();
      c.got = [];
      c.send = (_ch, m) => c.got.push(m.type);
      return c;
    };
    const win = () => ({
      webContents: contents(),
      gone: false,
      isDestroyed() {
        return this.gone;
      },
      destroy() {
        this.gone = true;
      },
      loadFile() {},
    });
    const main = win();
    const made = [];
    const s = registerSecondWindow({
      ipcMain,
      window: () => main,
      createWindow: (o) => {
        assert.equal(o.show, false);
        made.push(win());
        return made[made.length - 1];
      },
    });
    const from = (w, msg) => ipcMain.emit(CHANNEL, { sender: w.webContents }, msg);
    from(win(), { type: 'open', bundle: 'sidak' }); // a stranger
    from(main, { type: 'open', bundle: '../x' });
    assert.equal(made.length, 0);
    from(main, { type: 'open', bundle: 'sidak' });
    from(main, { type: 'open', bundle: 'sidak' });
    assert.equal(made.length, 1);
    assert.ok(s.owns(made[0].webContents) && !s.owns(main.webContents));
    from(main, { type: 'start' });
    from(main, { type: 'audio' }); // too early to be heard
    from(made[0], { type: 'up' });
    from(main, { type: 'audio' });
    assert.deepEqual(made[0].webContents.got, ['start', 'audio']);
    from(main, { type: 'open', bundle: 'zipformer' }); // another model: a fresh window
    assert.ok(made[0].gone && made.length === 2);
    made[1].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    assert.ok(made[1].gone && !s.owns(made[1].webContents));
    assert.deepEqual(main.webContents.got, ['up', 'gone']);
  });

  it('adds only its own two files to the session', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-second-'));
    let changes = 0;
    const off = bus.onSession(() => {
      changes += 1;
    });
    bus.begin(dir, Date.now(), { member: 'sidak' });
    bus.panel({ shabadId: 5, verseId: 7 });
    bus.human({ shabadId: 1 });
    bus.level(0.5);
    bus.heard('ਕਖਗ');
    bus.note({ type: 'perf' });
    bus.end();
    off();
    assert.equal(changes, 2);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['sidak-events.jsonl', 'sidak.jsonl']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'sidak.jsonl'))).verseId, 7);
    fs.rmSync(dir, { recursive: true });
  });
});
