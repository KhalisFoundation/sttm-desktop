// The upload queue: both copies of every recording, nothing held up by one that fails, nothing
// failing silently, and the one line the Record bar shows. The uploaders are faked; nothing
// leaves the machine. Run with: node --test www/main/data-recording/upload-queue.test.js
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createQueue, uploadLine, audioSeconds, startOf, HF_MAX_TRIES } = require('./upload-queue');
const { partHealth } = require('./pcm');

const makeRecording = (root, id, seconds = 3) => {
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, 'audio'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'audio', `${id}.wav`), Buffer.alloc(44 + 16000 * seconds * 2));
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ kind: 'kirtan' }));
  return dir;
};

const httpError = (status) => Object.assign(new Error(`-> ${status}`), { status });
const noConnection = () => new TypeError('Failed to fetch');

describe('upload queue', () => {
  let root;
  let reports;
  let azureFail; // (dir) => Error | null
  let hfFail;
  let azureOn;
  let hfOn;
  let isOnline;
  let sent;
  const make = () =>
    createQueue({
      azure: {
        configured: () => azureOn,
        pushRecording: async (dir) => {
          const e = azureFail(dir);
          if (e) throw e;
          sent.push(`azure:${path.basename(dir)}`);
          return `sttm-data/${path.basename(dir)}`;
        },
      },
      hf: {
        configured: () => hfOn,
        pushRecording: async (dir) => {
          const e = hfFail(dir);
          if (e) throw e;
          sent.push(`hf:${path.basename(dir)}`);
          fs.writeFileSync(path.join(dir, 'hf-pushed.json'), '{}');
          return `sttm-data/${path.basename(dir)}`;
        },
      },
      config: { UPLOAD_URL: 'u', UPLOAD_SAS: 's', HF_TOKEN: 't', HF_NAMESPACE: 'n' },
      report: (e) => reports.push(e),
      online: () => isOnline,
      log: { log() {}, warn() {} },
    });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-queue-'));
    reports = [];
    sent = [];
    azureFail = () => null;
    hfFail = () => null;
    azureOn = true;
    hfOn = true;
    isOnline = true;
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('sends both copies, then lets the local copy go', async () => {
    const dir = makeRecording(root, 'a');
    const q = make();
    q.setRoot(root);
    assert.equal(q.status().waiting, 1);
    assert.equal(await q.push(dir), true);
    assert.deepEqual(sent, ['azure:a', 'hf:a']);
    assert.equal(fs.existsSync(dir), false);
    const s = q.status();
    assert.equal(s.waiting, 0);
    assert.equal(s.sending, 0);
    assert.ok(s.lastOkAt);
    assert.equal(s.lastError, null);
    assert.equal(s.secondCopy, null);
    assert.deepEqual(
      reports.map((r) => [r.copy, r.ok]),
      [
        ['azure', true],
        ['hf', true],
      ],
    );
  });

  it('a failed upload keeps the recording, counts it as waiting and says why', async () => {
    const dir = makeRecording(root, 'a');
    azureFail = () => new Error('upload a.wav: 500');
    const q = make();
    q.setRoot(root);
    assert.equal(await q.push(dir), false);
    assert.equal(fs.existsSync(dir), true);
    const s = q.status();
    assert.equal(s.waiting, 1);
    assert.match(s.lastError, /500/);
    assert.equal(s.lastOkAt, null);
    // the next try succeeds: nothing is left and the error is cleared
    azureFail = () => null;
    hfFail = () => null;
    await q.pushPending();
    assert.equal(fs.existsSync(dir), false);
    assert.equal(q.status().waiting, 0);
    assert.equal(q.status().lastError, null);
  });

  it('one recording that fails does not hold up the ones after it', async () => {
    makeRecording(root, 'a');
    makeRecording(root, 'b');
    makeRecording(root, 'c');
    azureFail = (dir) => (path.basename(dir) === 'a' ? new Error('upload: 500') : null);
    const q = make();
    q.setRoot(root);
    await q.pushPending();
    assert.deepEqual(fs.readdirSync(root).sort(), ['a']);
    assert.equal(q.status().waiting, 1);
  });

  it('offline: stops at the first failure instead of trying every recording', async () => {
    makeRecording(root, 'a');
    makeRecording(root, 'b');
    let tries = 0;
    azureFail = () => {
      tries += 1;
      return new Error('fetch failed');
    };
    hfFail = () => new Error('fetch failed');
    isOnline = false;
    const q = make();
    q.setRoot(root);
    await q.pushPending();
    assert.equal(tries, 1);
    assert.equal(q.status().waiting, 2);
  });

  it('no internet does not use up the second copy tries', async () => {
    const dir = makeRecording(root, 'a');
    azureFail = noConnection;
    hfFail = noConnection;
    const q = make();
    q.setRoot(root);
    for (let i = 0; i < HF_MAX_TRIES + 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal(await q.push(dir), false);
    }
    assert.equal(fs.existsSync(path.join(dir, 'hf-tries.json')), false);
    assert.equal(reports.filter((r) => r.copy === 'hf').length, 0);
    assert.equal(q.status().secondCopy, null);
    // the internet is back: both copies go
    azureFail = () => null;
    hfFail = () => null;
    assert.equal(await q.push(dir), true);
    assert.deepEqual(sent, ['azure:a', 'hf:a']);
  });

  it('sends one recording at a time, in the order they finished', async () => {
    const a = makeRecording(root, 'a');
    const b = makeRecording(root, 'b');
    let inFlight = 0;
    let most = 0;
    const order = [];
    const q = createQueue({
      azure: {
        configured: () => true,
        pushRecording: async (dir) => {
          inFlight += 1;
          most = Math.max(most, inFlight);
          await new Promise((r) => {
            setTimeout(r, 20);
          });
          order.push(path.basename(dir));
          inFlight -= 1;
          return 'x';
        },
      },
      hf: { configured: () => false },
      config: { UPLOAD_URL: 'u', UPLOAD_SAS: 's' },
      log: { log() {}, warn() {} },
    });
    q.setRoot(root);
    const first = q.push(a);
    const second = q.push(b);
    assert.equal(q.status().sending, 2);
    assert.equal(q.push(a), q.push(a)); // asked again while on its way: the same upload
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    assert.equal(most, 1);
    assert.deepEqual(order, ['a', 'b']);
    assert.equal(q.status().sending, 0);
  });

  it('an upload that takes too long is stopped, the next one goes, and it is tried again later', async () => {
    const a = makeRecording(root, 'a');
    const b = makeRecording(root, 'b');
    let slow = true;
    let stopped = 0;
    const q = createQueue({
      azure: {
        configured: () => true,
        pushRecording: (dir, { signal }) => {
          if (path.basename(dir) !== 'a' || !slow) return Promise.resolve('x');
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              stopped += 1;
              reject(Object.assign(new Error('stopped'), { name: 'AbortError' }));
            });
          });
        },
      },
      hf: { configured: () => false },
      config: { UPLOAD_URL: 'u', UPLOAD_SAS: 's' },
      timeoutMs: () => 30,
      graceMs: 1000,
      log: { log() {}, warn() {} },
    });
    q.setRoot(root);
    const first = q.push(a);
    const second = q.push(b);
    assert.equal(await first, false);
    assert.equal(await second, true);
    assert.equal(stopped, 1);
    assert.equal(fs.existsSync(a), true); // still here, to be tried again
    assert.equal(fs.existsSync(b), false);
    assert.equal(q.status().sending, 0);
    assert.equal(uploadLine(q.status(), {}).text, '1 waiting to upload');
    slow = false;
    await q.pushPending();
    assert.equal(fs.existsSync(a), false);
    assert.equal(q.status().waiting, 0);
  });

  it('an upload that will not stop is never started a second time beside itself', async () => {
    const a = makeRecording(root, 'a');
    const b = makeRecording(root, 'b');
    let startsOfA = 0;
    const q = createQueue({
      azure: {
        configured: () => true,
        pushRecording: (dir) => {
          if (path.basename(dir) !== 'a') return Promise.resolve('x');
          startsOfA += 1;
          return new Promise(() => {}); // ignores the stop
        },
      },
      hf: { configured: () => false },
      config: { UPLOAD_URL: 'u', UPLOAD_SAS: 's' },
      timeoutMs: () => 20,
      graceMs: 20,
      log: { log() {}, warn() {} },
    });
    q.setRoot(root);
    const first = q.push(a);
    assert.equal(await first, false); // the queue moved on
    assert.equal(await q.push(b), true); // the next one went
    await q.pushPending(); // a retry round: a is still on its way, so it is not started again
    assert.equal(startsOfA, 1);
    assert.equal(fs.existsSync(a), true);
    // and it is shown as waiting, not as uploading for ever
    assert.equal(q.status().sending, 0);
    assert.equal(uploadLine(q.status(), {}).text, '1 waiting to upload');
  });

  it('a recordings folder that cannot be read does not stop the queue', async () => {
    const a = makeRecording(root, 'a');
    const q = make();
    q.setRoot(root);
    const real = fs.readdirSync;
    fs.readdirSync = () => {
      throw new Error('EIO');
    };
    try {
      await q.push(a);
    } finally {
      fs.readdirSync = real;
    }
    const b = makeRecording(root, 'b');
    assert.equal(await q.push(b), true);
    assert.equal(fs.existsSync(b), false);
  });

  it('second store cannot be reached while the internet works: counted, reported, then let go', async () => {
    const dir = makeRecording(root, 'a');
    hfFail = noConnection;
    let probes = 0;
    const q = createQueue({
      azure: {
        configured: () => true,
        pushRecording: async (d) => {
          sent.push(`azure:${path.basename(d)}`);
          return 'x';
        },
      },
      hf: {
        configured: () => true,
        pushRecording: async () => {
          throw noConnection();
        },
      },
      config: { UPLOAD_URL: 'u', UPLOAD_SAS: 's', HF_TOKEN: 'hf_x' },
      report: (e) => reports.push(e),
      reachable: async () => {
        probes += 1;
        return true; // the main store answers: the internet is fine
      },
      log: { log() {}, warn() {} },
    });
    q.setRoot(root);
    for (let i = 1; i < HF_MAX_TRIES; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal(await q.push(dir), false);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'hf-tries.json'), 'utf8')).tries, i);
      assert.equal(q.status().secondWaiting, 1);
    }
    assert.deepEqual(q.status().secondCopy, {
      failed: HF_MAX_TRIES - 1,
      last: 'not reachable',
      gaveUp: false,
    });
    // while it waits, the app does not say that nothing is left on this computer
    const line = uploadLine(q.status(), { now: q.status().lastOkAt + 1000 });
    assert.match(line.title, /backup copy is still to be sent/);
    assert.equal(await q.push(dir), true); // the last try: let go, the main store has it
    assert.equal(fs.existsSync(dir), false);
    assert.equal(probes, HF_MAX_TRIES);
    const second = reports.filter((r) => r.copy === 'hf');
    assert.equal(second.length, HF_MAX_TRIES);
    assert.equal(second[HF_MAX_TRIES - 1].gaveUp, true);
    assert.equal(q.status().secondCopy.gaveUp, true);
  });

  it('main store refuses (an expired key): the second copy still goes, and the folder stays', async () => {
    const dir = makeRecording(root, 'a');
    azureFail = () => httpError(403);
    const q = make();
    q.setRoot(root);
    assert.equal(await q.push(dir), false);
    assert.deepEqual(sent, ['hf:a']);
    assert.equal(fs.existsSync(dir), true);
    assert.equal(fs.existsSync(path.join(dir, 'hf-pushed.json')), true);
    assert.equal(q.status().waiting, 1);
    assert.equal(uploadLine(q.status(), {}).text, '1 waiting to upload');
    // the key is renewed: the main copy goes, and only then is the folder let go
    azureFail = () => null;
    assert.equal(await q.push(dir), true);
    assert.deepEqual(sent, ['hf:a', 'azure:a']);
    assert.equal(fs.existsSync(dir), false);
  });

  it('both stores refuse: the folder is kept and the second copy is still tried', async () => {
    const dir = makeRecording(root, 'a');
    azureFail = () => httpError(403);
    hfFail = () => httpError(403);
    const q = make();
    q.setRoot(root);
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal(await q.push(dir), false);
    }
    assert.equal(fs.existsSync(dir), true); // no copy online: never let go
    assert.equal(q.status().waiting, 1);
    // no copy is online yet, so the second copy is still tried every round
    assert.equal(reports.filter((r) => r.copy === 'hf').length, 4);
    // the second store recovers first: the recording gets there, and the folder still waits
    // for the main store
    hfFail = () => null;
    assert.equal(await q.push(dir), false);
    assert.deepEqual(sent, ['hf:a']);
    assert.equal(fs.existsSync(dir), true);
    azureFail = () => null;
    assert.equal(await q.push(dir), true);
    assert.equal(fs.existsSync(dir), false);
  });

  it('second copy given up while the main store has it: not tried or reported again', async () => {
    const dir = makeRecording(root, 'a');
    const q = make();
    q.setRoot(root);
    fs.writeFileSync(path.join(dir, 'azure-pushed.json'), '{}');
    fs.writeFileSync(path.join(dir, 'hf-tries.json'), JSON.stringify({ tries: 5, gaveUp: true }));
    assert.equal(await q.push(dir), true);
    assert.deepEqual(sent, []);
    assert.equal(reports.length, 0);
    assert.equal(fs.existsSync(dir), false);
  });

  it('a build with only the second store keeps trying after a refusal', async () => {
    const dir = makeRecording(root, 'a');
    azureOn = false;
    hfFail = () => httpError(403);
    const q = make();
    q.setRoot(root);
    assert.equal(await q.push(dir), false);
    hfFail = () => null;
    assert.equal(await q.push(dir), true);
    assert.deepEqual(sent, ['hf:a']);
    assert.equal(fs.existsSync(dir), false);
  });

  it('main store does not answer: the second copy is not tried', async () => {
    const dir = makeRecording(root, 'a');
    azureFail = noConnection;
    const q = make();
    q.setRoot(root);
    assert.equal(await q.push(dir), false);
    assert.deepEqual(sent, []);
    assert.equal(fs.existsSync(dir), true);
  });

  it('every main copy goes before any second copy', async () => {
    const dirs = ['a', 'b', 'c'].map((id) => makeRecording(root, id));
    const q = make();
    q.setRoot(root);
    await q.pushPending();
    assert.deepEqual(sent, ['azure:a', 'azure:b', 'azure:c', 'hf:a', 'hf:b', 'hf:c']);
    dirs.forEach((d) => assert.equal(fs.existsSync(d), false));
    assert.equal(q.status().sending, 0);
    assert.equal(q.status().secondSending, 0);
  });

  it('a part that closes while second copies are going gets its main copy next', async () => {
    const a = makeRecording(root, 'a');
    const b = makeRecording(root, 'b');
    const order = [];
    let c = null;
    let q = null;
    let later = null;
    q = createQueue({
      azure: {
        configured: () => true,
        pushRecording: async (dir) => {
          order.push(`azure:${path.basename(dir)}`);
          return 'x';
        },
      },
      hf: {
        configured: () => true,
        pushRecording: async (dir) => {
          order.push(`hf:${path.basename(dir)}`);
          // a new part closes while the first second copy is on its way
          if (path.basename(dir) === 'a') {
            c = makeRecording(root, 'c');
            later = q.push(c);
          }
          fs.writeFileSync(path.join(dir, 'hf-pushed.json'), '{}');
          return 'y';
        },
      },
      config: { UPLOAD_URL: 'u', UPLOAD_SAS: 's', HF_TOKEN: 'hf_x' },
      log: { log() {}, warn() {} },
    });
    q.setRoot(root);
    await q.pushPending();
    assert.equal(await later, true);
    assert.deepEqual(order, ['azure:a', 'azure:b', 'hf:a', 'azure:c', 'hf:b', 'hf:c']);
    [a, b, c].forEach((d) => assert.equal(fs.existsSync(d), false));
  });

  it('while only second copies are going, the status says the recordings are online', async () => {
    const a = makeRecording(root, 'a');
    let release = null;
    const seen = [];
    const q = createQueue({
      azure: { configured: () => true, pushRecording: async () => 'x' },
      hf: {
        configured: () => true,
        pushRecording: (dir) =>
          new Promise((resolve) => {
            release = () => {
              fs.writeFileSync(path.join(dir, 'hf-pushed.json'), '{}');
              resolve('y');
            };
          }),
      },
      config: { UPLOAD_URL: 'u', UPLOAD_SAS: 's', HF_TOKEN: 'hf_x' },
      log: { log() {}, warn() {} },
    });
    q.setRoot(root);
    q.subscribe((st) => seen.push(`${st.sending}/${st.secondSending}`));
    const done = q.push(a);
    while (!release) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
    const st = q.status();
    assert.equal(st.sending, 0);
    assert.equal(st.secondSending, 1);
    assert.equal(st.waiting, 0);
    assert.equal(st.secondWaiting, 1);
    const line = uploadLine(st, { now: st.lastOkAt + 1000 });
    assert.equal(line.text, 'Uploaded just now');
    assert.match(line.title, /backup copy is still to be sent/);
    assert.equal(fs.existsSync(a), true); // kept until the second copy is settled
    release();
    assert.equal(await done, true);
    assert.equal(fs.existsSync(a), false);
    assert.ok(seen.includes('1/0')); // it did say "uploading" while the main copy went
  });

  it('a build with only the second store shows its upload as the main one', async () => {
    const a = makeRecording(root, 'a');
    let release = null;
    const q = createQueue({
      azure: { configured: () => false },
      hf: {
        configured: () => true,
        pushRecording: (dir) =>
          new Promise((resolve) => {
            release = () => {
              fs.writeFileSync(path.join(dir, 'hf-pushed.json'), '{}');
              resolve('y');
            };
          }),
      },
      config: { HF_TOKEN: 'hf_x' },
      log: { log() {}, warn() {} },
    });
    q.setRoot(root);
    const done = q.push(a);
    while (!release) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
    assert.equal(q.status().sending, 1);
    assert.equal(uploadLine(q.status(), {}).text, 'Uploading…');
    release();
    assert.equal(await done, true);
    assert.equal(uploadLine(q.status(), {}).text, 'Uploaded just now');
  });

  it('offline: what is waiting its turn is left for later without being tried', async () => {
    ['a', 'b', 'c'].forEach((id) => makeRecording(root, id));
    let tries = 0;
    const q = createQueue({
      azure: {
        configured: () => true,
        pushRecording: async () => {
          tries += 1;
          throw new TypeError('Failed to fetch');
        },
      },
      hf: { configured: () => false },
      config: { UPLOAD_URL: 'u', UPLOAD_SAS: 's' },
      online: () => false,
      log: { log() {}, warn() {} },
    });
    q.setRoot(root);
    await q.pushPending();
    assert.equal(tries, 1);
    assert.equal(q.status().waiting, 3);
    assert.equal(q.status().sending, 0);
    assert.equal(uploadLine(q.status(), {}).text, '3 waiting to upload');
  });

  it('never touches the recording being made', async () => {
    const live = makeRecording(root, 'live');
    const q = createQueue({
      azure: { configured: () => true, pushRecording: async () => assert.fail('touched') },
      hf: { configured: () => false, pushRecording: async () => assert.fail('touched') },
      config: { UPLOAD_URL: 'u', UPLOAD_SAS: 's' },
      busy: (dir) => dir === live,
      log: { log() {}, warn() {} },
    });
    q.setRoot(root);
    await q.pushPending();
    assert.equal(q.status().waiting, 0);
    assert.equal(fs.existsSync(live), true);
  });

  it('second copy refused (storage full, 403): reported, shown, and the recording is not lost', async () => {
    const dir = makeRecording(root, 'a');
    hfFail = () => httpError(403);
    const q = make();
    q.setRoot(root);
    assert.equal(await q.push(dir), true); // Azure has it: the local copy may go
    assert.equal(fs.existsSync(dir), false);
    assert.deepEqual(sent, ['azure:a']);
    const hfReport = reports.find((r) => r.copy === 'hf');
    assert.equal(hfReport.ok, false);
    assert.equal(hfReport.status, 403);
    assert.equal(hfReport.gaveUp, true);
    const s = q.status();
    assert.deepEqual(s.secondCopy, { failed: 1, last: '403', gaveUp: true });
    assert.ok(s.lastOkAt); // the main copy is online: the bar still says so
    assert.equal(s.waiting, 0);
  });

  it('the connection drops after the main copy is up: the second copy is retried, never given up', async () => {
    const dir = makeRecording(root, 'a');
    hfFail = noConnection;
    const q = make();
    q.setRoot(root);
    for (let i = 0; i < HF_MAX_TRIES + 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal(await q.push(dir), false);
    }
    assert.equal(fs.existsSync(dir), true);
    assert.equal(fs.existsSync(path.join(dir, 'hf-tries.json')), false);
    assert.equal(q.status().secondWaiting, 1);
    assert.equal(q.status().secondCopy, null);
    hfFail = () => null;
    assert.equal(await q.push(dir), true);
    assert.deepEqual(sent, ['azure:a', 'hf:a']);
    assert.equal(fs.existsSync(dir), false);
  });

  it('a second copy that works again clears the warning', async () => {
    const a = makeRecording(root, 'a');
    const b = makeRecording(root, 'b');
    hfFail = (dir) => (path.basename(dir) === 'a' ? httpError(500) : null);
    const q = make();
    q.setRoot(root);
    assert.equal(await q.push(a), false);
    assert.deepEqual(q.status().secondCopy, { failed: 1, last: '500', gaveUp: false });
    assert.equal(await q.push(b), true);
    assert.equal(q.status().secondCopy, null);
  });

  it('a build with only the second store never lets go of a recording it could not send', async () => {
    const dir = makeRecording(root, 'a');
    azureOn = false;
    hfFail = () => httpError(403);
    const q = make();
    q.setRoot(root);
    assert.equal(await q.push(dir), false);
    assert.equal(fs.existsSync(dir), true);
    assert.equal(q.status().waiting, 1);
  });

  it(`second copy refused by the server: kept and retried ${HF_MAX_TRIES} times, each one reported`, async () => {
    const dir = makeRecording(root, 'a');
    hfFail = () => httpError(500);
    const q = make();
    q.setRoot(root);
    for (let i = 1; i < HF_MAX_TRIES; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal(await q.push(dir), false);
      assert.equal(fs.existsSync(dir), true);
      assert.equal(q.status().waiting, 0); // the main copy is online
      assert.equal(q.status().secondWaiting, 1);
    }
    assert.equal(await q.push(dir), true); // the last try gives up
    assert.equal(fs.existsSync(dir), false);
    const hfReports = reports.filter((r) => r.copy === 'hf');
    assert.equal(hfReports.length, HF_MAX_TRIES);
    assert.equal(hfReports[HF_MAX_TRIES - 1].gaveUp, true);
    assert.equal(hfReports[0].gaveUp, false);
    assert.equal(sent.filter((x) => x === 'azure:a').length, 1); // Azure is not sent twice
  });

  it('a recording with no audio in it is dropped, not retried for ever', async () => {
    const dir = makeRecording(root, 'a', 0.5);
    assert.ok(audioSeconds(dir) <= 1);
    const q = make();
    q.setRoot(root);
    assert.equal(await q.push(dir), true);
    assert.equal(fs.existsSync(dir), false);
    assert.deepEqual(sent, []);
  });

  it('a build with no upload keys keeps everything and says so', async () => {
    const dir = makeRecording(root, 'a');
    azureOn = false;
    hfOn = false;
    const q = make();
    q.setRoot(root);
    await q.pushPending();
    assert.equal(fs.existsSync(dir), true);
    assert.equal(q.status().uploadsOn, false);
    assert.equal(uploadLine(q.status(), { recording: true }).text, 'Kept on this computer');
  });

  it('tells its listeners as things change', async () => {
    const dir = makeRecording(root, 'a');
    const q = make();
    const seen = [];
    const stop = q.subscribe((s) => seen.push([s.sending, s.waiting]));
    q.setRoot(root);
    await q.push(dir);
    stop();
    assert.deepEqual(seen[0], [0, 1]);
    assert.ok(seen.some(([sending]) => sending === 1));
    assert.deepEqual(seen[seen.length - 1], [0, 0]);
  });
});

describe('uploadLine', () => {
  const base = {
    uploadsOn: true,
    sending: 0,
    waiting: 0,
    lastOkAt: null,
    lastOkFor: null,
    lastError: null,
  };
  const now = 1000000000;
  it('says nothing when idle and nothing has happened', () => {
    assert.equal(uploadLine(base, { recording: false, now }), null);
  });
  it('recording, first part not up yet', () => {
    const l = uploadLine(base, { recording: true, now, partMinutes: 10 });
    assert.equal(l.text, 'Uploads every 10 min');
    assert.equal(l.tone, 'plain');
  });
  it('recording, a part went up 2 minutes ago', () => {
    const l = uploadLine(
      { ...base, lastOkAt: now - 125000, lastOkFor: now - 725000 },
      { recording: true, now, since: now - 725000 },
    );
    assert.equal(l.text, 'Saved online 2 min ago');
    assert.equal(l.tone, 'ok');
  });
  it('recording: the upload of an earlier recording is not shown as this one being saved', () => {
    // yesterday's recording finished uploading a moment ago, after today's Record was pressed
    const l = uploadLine(
      { ...base, lastOkAt: now - 5000, lastOkFor: now - 86400000 },
      { recording: true, now, since: now - 30000 },
    );
    assert.equal(l.text, 'Uploads every 10 min');
    // not recording any more: the last upload is still worth saying
    const idle = uploadLine(
      { ...base, lastOkAt: now - 600000, lastOkFor: now - 86400000 },
      { now },
    );
    assert.equal(idle.text, 'Uploaded 10 min ago');
  });
  it('reads when a recording began from its folder name', () => {
    assert.equal(startOf('/x/2026-12-20T06-35-35-277Z'), Date.parse('2026-12-20T06:35:35.277Z'));
    assert.equal(startOf('/x/not-a-time'), null);
  });
  it('after a relaunch with only backup copies left, it still says so', () => {
    const l = uploadLine({ ...base, secondWaiting: 2 }, { now });
    assert.equal(l.text, 'Uploaded');
    assert.match(l.title, /backup copy is still to be sent/);
    assert.equal(uploadLine({ ...base }, { now }), null);
  });
  it('after Stop: uploading, then uploaded', () => {
    assert.equal(uploadLine({ ...base, sending: 1, waiting: 1 }, { now }).text, 'Uploading…');
    // not being sent and not online: it is waiting, whatever the reason
    assert.equal(uploadLine({ ...base, waiting: 2 }, { now }).text, '2 waiting to upload');
    const l = uploadLine({ ...base, lastOkAt: now - 5000 }, { now });
    assert.equal(l.text, 'Uploaded just now');
    assert.equal(l.tone, 'ok');
  });
  it('uploads failing: says how many are waiting, in the warning tone', () => {
    const l = uploadLine(
      { ...base, waiting: 3, lastError: 'fetch failed', lastOkAt: now - 3600000, lastOkFor: now },
      { recording: true, now, since: now - 4000000 },
    );
    assert.equal(l.text, '3 waiting to upload');
    assert.equal(l.tone, 'wait');
  });
});

describe('partHealth', () => {
  const h = (seconds, wallSeconds, gaps = 0, lostSeconds = 0, writeErrors = 0) => ({
    rate: 16000,
    seconds,
    wallSeconds,
    coverage: 1,
    gaps,
    maxLagMs: 12,
    lostSeconds,
    writeErrors,
  });
  it('the first part is the recorder totals as they are', () => {
    const first = h(600, 600.2);
    assert.equal(partHealth(first, null), first);
  });
  it('a later part is measured from where it began', () => {
    // 10 more minutes on the clock, but only 4 of audio: this part lost 6 minutes
    const p = partHealth(h(840, 1200.4, 3), h(600, 600.2, 1));
    assert.equal(p.seconds, 240);
    assert.equal(p.wallSeconds, 600.2);
    assert.equal(p.coverage, 0.4);
    assert.equal(p.gaps, 2);
  });
});
