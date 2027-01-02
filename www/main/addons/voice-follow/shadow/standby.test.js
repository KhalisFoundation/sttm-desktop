// The laptop's own microphone in the recording.
// Run with: node --test www/main/addons/voice-follow/shadow/standby.test.js
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createStandby } = require('./standby');

const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

const app = ({ source = 'line', broken = false } = {}) => {
  const a = { stream: { id: 1 }, view: { source }, listeners: [], events: [], done: [], open: [] };
  a.standby = createStandby({
    dir: '/s',
    input: {
      micStream: () => a.stream,
      view: () => a.view,
      subscribe: (f) => {
        a.listeners.push(f);
        return () => a.listeners.splice(a.listeners.indexOf(f), 1);
      },
    },
    open: async (stream) => {
      if (broken) throw new Error('disk');
      const r = { stream, file: null };
      a.open.push(r);
      const end = async () => {
        r.file = null;
        return 200000;
      };
      return {
        rate: 16000,
        begin: (file) => {
          r.file = file;
        },
        end,
        close: () => {
          a.open.splice(a.open.indexOf(r), 1);
          return end();
        },
      };
    },
    event: (e) => a.events.push(e),
    done: (f) => a.done.push(f),
  });
  a.hear = async (s) => {
    a.view = s && { source: s };
    [...a.listeners].forEach((f) => f(a.view));
    await settle();
  };
  return a;
};

describe('the standby microphone', () => {
  it('is recorded from the first change to it until the session ends', async () => {
    const a = app();
    await a.hear('line');
    assert.equal(a.open.length, 0); // never used: never recorded
    await a.hear('mic');
    await a.hear('mic');
    await a.hear('line'); // back on the line-in: still recorded, to compare the two
    assert.deepEqual(a.open, [{ stream: a.stream, file: '/s/mic-000.wav' }]);
    await a.standby.stop();
    assert.deepEqual([a.open.length, a.listeners.length, a.done], [0, 0, ['mic-000.wav']]);
    assert.deepEqual(a.events, [
      { type: 'mic_segment', file: 'mic-000.wav', rate: 16000 },
      { type: 'mic_segment_end', file: 'mic-000.wav', seconds: 12.5 },
    ]);
  });

  it('is recorded at once when the session begins on it', async () => {
    const a = app({ source: 'mic' });
    await settle();
    assert.equal(a.open[0].file, '/s/mic-000.wav');
  });

  it('begins a new file with the recording’s own, and when the microphone is a new one', async () => {
    const a = app();
    a.standby.rotate();
    await settle();
    assert.equal(a.open.length, 0);
    await a.hear('mic');
    a.standby.rotate();
    await settle();
    assert.deepEqual([a.open[0].file, a.done], ['/s/mic-001.wav', ['mic-000.wav']]);
    a.stream = null; // the computer slept
    await a.hear('line');
    assert.equal(a.open.length, 0);
    a.stream = { id: 2 };
    await a.hear('line');
    assert.deepEqual([a.open[0].file, a.open[0].stream.id], ['/s/mic-002.wav', 2]);
  });

  it('a session that stops while the recorder opens leaves nothing open', async () => {
    const a = app({ source: 'mic' });
    await a.standby.stop();
    await settle();
    assert.deepEqual([a.open, a.events], [[], []]);
  });

  it('a file that cannot be written never disturbs the session', async () => {
    const a = app({ broken: true });
    await a.hear('mic');
    await a.standby.stop();
    assert.deepEqual(a.events, [{ type: 'mic_segment_error', message: 'disk' }]);
  });
});
