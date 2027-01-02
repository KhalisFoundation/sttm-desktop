// The laptop's own microphone in the recording (tester builds): from the first time Voice Autopilot
// leaves a line-in that is too hot or silent (input/) until the session ends, also after it has gone back, so
// that both inputs can be compared for the same singing. The recording itself stays the chosen
// input; this goes beside it as mic-000.wav, mic-001.wav... as the microphone gave it, before any
// gain. Their places in the session are in events.jsonl (mic_segment, mic_segment_end).
const path = require('path');

// input: input/autoInput.js. open: data-recording/pcm.js. event: writes to events.jsonl.
// done(file): finished.
function createStandby({ dir, input, open, event, done }) {
  let mic = null; // { stream, rec, file }; rec is null while the recorder opens
  let n = 0;
  let wanted = false;

  // finish(): ends the file and resolves with its sample count.
  const finished = async ({ rec, file }, finish) => {
    const samples = await finish();
    event({ type: 'mic_segment_end', file, seconds: samples / rec.rate });
    done(file);
  };
  const begin = () => {
    const file = `mic-${String(n).padStart(3, '0')}.wav`;
    n += 1; // a failed start never reuses a file name
    mic.file = null;
    mic.rec.begin(path.join(dir, file));
    mic.file = file;
    event({ type: 'mic_segment', file, rate: mic.rec.rate });
  };
  const end = () => {
    const m = mic;
    mic = null;
    if (!m || !m.rec) return undefined; // one still opening sees that it is not wanted
    return m.file ? finished(m, m.rec.close) : m.rec.close();
  };
  const start = async () => {
    const stream = input.micStream();
    if (!stream) return;
    const m = { stream, rec: null, file: null };
    mic = m;
    try {
      const rec = await open(stream);
      if (mic !== m) {
        rec.close();
        return;
      }
      m.rec = rec;
      begin();
    } catch (e) {
      if (mic === m) {
        mic = null;
        if (m.rec) m.rec.close();
      }
      throw e;
    }
  };
  // Nothing here may stop the session's own recording.
  const safely = async (f) => {
    try {
      await f();
    } catch (e) {
      event({ type: 'mic_segment_error', message: (e && e.message) || String(e) });
    }
  };

  // The input's state, about once a second (null: nothing listens just now).
  const see = (view) => {
    if (view && view.source === 'mic') wanted = true;
    if (!wanted) return;
    // The microphone went away or is a new one (the computer slept).
    if (mic && input.micStream() !== mic.stream) safely(end);
    if (!mic) safely(start);
  };
  const off = input.subscribe(see);
  see(input.view());

  return {
    // A new file, with the recording's own. Nothing is lost between the two.
    rotate() {
      const m = mic;
      if (!m || !m.rec) return;
      if (m.file) safely(() => finished({ ...m }, m.rec.end));
      safely(begin);
    },
    // Resolves once the last file is on disk.
    stop() {
      off();
      return safely(end);
    },
  };
}

module.exports = { createStandby };
