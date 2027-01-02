const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_BYTES,
  LIVE_EVERY_MS,
  sessionsIn,
  eventsText,
  pending,
  sessionJson,
  createUploader,
  isUploadUrl,
  tailThatFits,
} = require('./logUpload');

const line = (session, type, more = {}) =>
  JSON.stringify({ ts: '2027-01-01T00:00:00.000Z', type, v: '9.3.3', session, ...more });
const run = (id, ended = true) =>
  [
    line(id, 'session_start', { feature: '10.3.6', speechModel: 'zipformer-v1' }),
    line(id, 'sm', { speech: 0.1 }),
    JSON.stringify({ ts: 'x', type: 'note' }), // no run named: belongs to the run before it
    ...(ended ? [line(id, 'session_end', { seconds: 25 })] : []),
  ].join('\n');
const LOG = `${run(1)}\n${run(2)}\n{"cut short\n${run(3, false)}\n`;

const facts = {
  device: '00000000-0000-4000-8000-000000000000',
  tester: { gurdwara: 'Gurdwara Sahib Example', name: 'A Sevadaar' },
  machine: { platform: 'darwin', cpus: 8 },
  channel: 'dev',
};

test('the log is read as its runs, in order, and a line cut short is left out', () => {
  const sessions = sessionsIn(LOG);
  assert.deepEqual(
    sessions.map((s) => [s.id, s.lines.length, !!s.end]),
    [
      ['1', 4, true],
      ['2', 4, true],
      ['3', 3, false],
    ],
  );
  assert.deepEqual(sessionsIn(''), []);
});

test('session.json says when, which versions and which computer, and never holds audio', () => {
  const [first, , live] = sessionsIn(LOG);
  const json = sessionJson(first, facts);
  assert.equal(json.id, '1');
  assert.equal(json.audio, false);
  assert.equal(json.seconds, 25);
  assert.deepEqual(json.feature, { version: '10.3.6', speechModel: 'zipformer-v1' });
  assert.deepEqual(json.tester, facts.tester);
  assert.equal(sessionJson(live, facts).endedAt, null);
});

test('a finished run goes once; the run still going goes again only after a while', () => {
  const sessions = sessionsIn(LOG);
  const ids = (state, now) => pending(sessions, state, now).map((s) => s.id);
  assert.deepEqual(ids(null, 0), ['1', '2', '3']);
  const bytes = (i) => Buffer.byteLength(sessions[i].lines.join('\n'));
  const sent = {
    sessions: { 1: { bytes: bytes(0), at: 0 }, 2: { bytes: 1, at: 0 }, 3: { bytes: 1, at: 1000 } },
  };
  assert.deepEqual(ids(sent, 2000), ['2']); // 2 has grown since; 3 was sent a second ago
  assert.deepEqual(ids(sent, 1000 + LIVE_EVERY_MS), ['2', '3']);
});

test('events too large to send lose the sound line first, then their beginning', () => {
  const sm = line(1, 'sm', { pad: 'x'.repeat(1000) });
  const big = { id: '1', lines: [line(1, 'session_start'), ...Array(11000).fill(sm)] };
  const text = eventsText(big);
  assert.equal(text.includes('"type":"sm"'), false);
  assert.equal(text.includes('session_start'), true);
  assert.equal(tailThatFits('one\ntwo\nthree\n', 10), 'three\n');
  assert.equal(
    Buffer.byteLength(tailThatFits('é'.repeat(MAX_BYTES), MAX_BYTES)) <= MAX_BYTES,
    true,
  );
});

test('only https Azure Blob addresses are written to', () => {
  assert.equal(isUploadUrl('https://banidb.blob.core.windows.net/autopilot-logs/a?sig=x'), true);
  assert.equal(isUploadUrl('http://banidb.blob.core.windows.net/a'), false);
  assert.equal(isUploadUrl('https://example.org/blob.core.windows.net'), false);
  assert.equal(isUploadUrl('nothing'), false);
});

const setUp = ({ device = facts.device, fail = () => false } = {}) => {
  const at = { state: null, sent: [], events: LOG, errors: 'one line\n', now: 0 };
  const upload = createUploader({
    readEvents: () => at.events,
    readErrors: () => at.errors,
    readState: () => at.state,
    writeState: (state) => {
      at.state = state;
    },
    facts: () => ({ ...facts, device }),
    link: async (ask) =>
      `https://x.blob.core.windows.net/${ask.session}/${ask.file}?size=${ask.size}`,
    put: async (url, file, text) => {
      if (fail(url)) throw new Error('no internet');
      at.sent.push([url.split('?')[0].split('/').slice(3).join('/'), text.length]);
    },
    now: () => at.now,
  });
  return { at, upload };
};

test('a pass sends each run as its own folder, then the diagnostics log, and nothing twice', async () => {
  const { at, upload } = setUp();
  assert.equal(await upload(), 7);
  assert.deepEqual(
    at.sent.map(([name]) => name),
    [
      '1/events.jsonl',
      '1/session.json',
      '2/events.jsonl',
      '2/session.json',
      '3/events.jsonl',
      '3/session.json',
      'errors/errors.log',
    ],
  );
  assert.equal(await upload(), 0);
  at.errors += 'another\n';
  at.events += `${line(3, 'session_end', { seconds: 9 })}\n`;
  assert.equal(await upload(), 3); // run 3 ended, and the diagnostics log grew
});

test('without the id the details were saved under, nothing is sent', async () => {
  const { at, upload } = setUp({ device: null });
  assert.equal(await upload(), 0);
  assert.deepEqual(at.sent, []);
});

test('what failed is tried again at the next pass, and what was sent is not sent again', async () => {
  let down = true;
  const { at, upload } = setUp({ fail: (url) => down && url.includes('/2/') });
  await assert.rejects(upload());
  assert.deepEqual(Object.keys(at.state.sessions), ['1']);
  down = false;
  assert.equal(await upload(), 5);
  assert.equal(at.sent.filter(([name]) => name.startsWith('1/')).length, 2);
});
