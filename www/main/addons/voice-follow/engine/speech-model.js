// Which speech model the engine runs: the model pack shipped with the app (Zipformer v1, see
// bundledPack below), whose large file is downloaded at the first Start (model-files.js). There is no
// other model behind it: an install whose pack is missing or damaged does not run Khalis Autopilot
// and says so (see missing below). A developer or a benchmark can run another CTC model by pointing
// VF_SPEECH_MODEL at a model pack: a folder with the model's own files and a model.json, for example
//
//   { "name": "jaspal-v1", "onnx": "sggs-large-epoch90.int8.onnx", "tokenizer": "bpe.model", "blank": 0 }
//
// and, for a model whose ONNX takes features rather than audio, a front-end ONNX (audio -> features)
// plus the input/output names of both:
//
//   "frontend": { "onnx": "frontend-from-v1.onnx", "features": "/Div_output_0", "featuresLen": "/Where_output_0" },
//   "io": { "audio": "x", "audioLen": "x_lens", "logProbs": "log_probs", "outLen": "log_probs_len" }
//
// "tokenizer" is the model's SentencePiece .model file as shipped (read here, no Python needed). Ids are
// the model's output classes: vocab[id] is the piece the model emits at that index, and the blank id is
// never a token (a model whose blank shares an id with a piece, like Jaspal's id 0, never emits it).
// The pack is read once per process.
// A streaming model (audio heard once, state kept) also has "stream": see stream.js.
const fs = require('fs');
const path = require('path');
const FILES = require('./model-files');

const DEFAULT_IO = {
  audio: 'audio',
  audioLen: 'audio_len',
  logProbs: 'log_probs',
  outLen: 'out_len',
};

// Minimal protobuf reader for sentencepiece_model.proto: ModelProto.pieces (field 1, repeated
// SentencePiece {piece = 1, score = 2, type = 3}) and ModelProto.trainer_spec.model_type (2 -> 3).
function readVarint(buf, start) {
  let v = 0;
  let mul = 1;
  for (let pos = start; pos < buf.length; pos += 1) {
    const b = buf[pos];
    v += (b % 128) * mul;
    if (b < 128) return [v, pos + 1];
    mul *= 128;
  }
  throw new Error('tokenizer: truncated varint');
}

function fields(buf, onField) {
  let pos = 0;
  while (pos < buf.length) {
    let key;
    [key, pos] = readVarint(buf, pos);
    const no = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) {
      let v;
      [v, pos] = readVarint(buf, pos);
      onField(no, wire, v);
    } else if (wire === 1) {
      onField(no, wire, buf.subarray(pos, pos + 8));
      pos += 8;
    } else if (wire === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      onField(no, wire, buf.subarray(pos, pos + len));
      pos += len;
    } else if (wire === 5) {
      onField(no, wire, buf.subarray(pos, pos + 4));
      pos += 4;
    } else throw new Error(`tokenizer: unsupported wire type ${wire}`);
  }
}

// SentencePiece .model bytes -> { pieces: [{p, s, type}], modelType } (modelType 1 unigram, 2 BPE).
function parseSentencePiece(buf) {
  const pieces = [];
  let modelType = 1;
  fields(buf, (no, wire, v) => {
    if (no === 1 && wire === 2) {
      const e = { p: '', s: 0, type: 1 };
      fields(v, (n, w, x) => {
        if (n === 1 && w === 2) e.p = Buffer.from(x).toString('utf8');
        else if (n === 2 && w === 5) e.s = Buffer.from(x).readFloatLE(0);
        else if (n === 3 && w === 0) e.type = x;
      });
      pieces.push(e);
    } else if (no === 2 && wire === 2) {
      fields(v, (n, w, x) => {
        if (n === 3 && w === 0) modelType = x;
      });
    }
  });
  return { pieces, modelType };
}

// weights: where the pack's large file can be downloaded (model-files.js). Such a pack may come without
// it: `onnx` is then null and `download` says what is missing (model-manager.js gets it).
function loadPack(dir, weights = null) {
  const root = path.resolve(dir);
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'model.json'), 'utf8'));
  const file = (f) => {
    const p = path.resolve(root, f);
    if (!fs.existsSync(p)) throw new Error(`speech model pack ${root}: missing ${f}`);
    return p;
  };
  if (!cfg.onnx || !cfg.tokenizer || !Number.isInteger(cfg.blank)) {
    throw new Error(
      `speech model pack ${root}: model.json needs onnx, tokenizer and an integer blank`,
    );
  }
  const { pieces, modelType } = parseSentencePiece(fs.readFileSync(file(cfg.tokenizer)));
  if (!pieces.length) throw new Error(`speech model pack ${root}: no pieces in ${cfg.tokenizer}`);
  const fe = cfg.frontend
    ? {
        onnx: file(cfg.frontend.onnx),
        features: cfg.frontend.features,
        featuresLen: cfg.frontend.featuresLen,
      }
    : null;
  const here = !weights || weights.file !== cfg.onnx || fs.existsSync(path.resolve(root, cfg.onnx));
  return {
    name: cfg.name || path.basename(root),
    dir: root,
    onnx: here ? file(cfg.onnx) : null,
    download: here ? null : weights,
    frontend: fe,
    io: { ...DEFAULT_IO, ...(cfg.io || {}) },
    blank: cfg.blank,
    stream: cfg.stream || null, // a streaming model: see stream.js
    vocab: pieces.map((e) => e.p),
    pieces: pieces.map(({ p, s }) => ({ p, s })),
    modelType,
  };
}

// No usable model pack: Khalis Autopilot cannot run. Nothing is thrown here, because this is read
// while the app's modules load and must not stop the app from opening; model-manager refuses to
// start the engine with this reason, which Khalis Autopilot shows.
function missing(reason) {
  return {
    name: 'missing',
    missing: reason,
    dir: null,
    onnx: null,
    frontend: null,
    io: DEFAULT_IO,
    blank: 0,
    vocab: ['<unk>'],
    pieces: [{ p: '<unk>', s: 0 }],
    modelType: 1,
  };
}

// A model pack shipped with the app (Zipformer v1, fetched by the build workflow): Resources/voice-follow/speech-pack in
// the installed app, build-resources/voice-follow/speech-pack when run from the source folder. (A source
// folder may hold the large file too; then nothing is downloaded.)
function bundledPack(name = 'speech-pack') {
  const tries = [];
  if (process.resourcesPath) tries.push(path.join(process.resourcesPath, 'voice-follow', name));
  tries.push(path.resolve(__dirname, '../../../../../build-resources/voice-follow', name));
  return tries.find((d) => fs.existsSync(path.join(d, 'model.json'))) || null;
}

// The same model output means the same letters in both packs: same pieces, same order, same blank.
const sameLetters = (a, b) =>
  a.blank === b.blank &&
  a.vocab.length === b.vocab.length &&
  a.vocab.every((p, i) => p === b.vocab[i]);

let current = null;
function active() {
  if (!current) {
    if (process.env.VF_SPEECH_MODEL) {
      // A developer's or a benchmark's own pack: a mistake in it must be seen, so it may throw.
      current = loadPack(process.env.VF_SPEECH_MODEL);
    } else {
      const dir = bundledPack();
      if (!dir) {
        current = missing('the speech model is not in this install');
      } else {
        try {
          current = loadPack(dir, FILES['speech-pack']);
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error(`[voice-follow] bundled speech model pack not usable: ${e.message}`);
          current = missing(`the speech model in this install is damaged (${e.message})`);
        }
      }
    }
  }
  return current;
}

// The same speech model exported for streaming, shipped beside the bundled pack for computers that cannot
// keep up with it (model-choice.js picks). null = there is none, or a developer's own pack runs. It must
// write exactly the same letters: the engines read the tokenizer of active() whichever of the two hears.
let streaming;
function stream() {
  if (streaming === undefined) {
    streaming = null;
    const dir = process.env.VF_SPEECH_MODEL ? null : bundledPack('speech-pack-stream');
    if (dir && active().dir) {
      try {
        const m = loadPack(dir, FILES['speech-pack-stream']);
        if (!m.stream) throw new Error('model.json has no "stream"');
        if (!sameLetters(m, active())) throw new Error('its tokenizer differs from the full model');
        streaming = m;
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error(`[voice-follow] streaming speech model pack not usable: ${e.message}`);
      }
    }
  }
  return streaming;
}

// Output classes per frame: every piece, plus the blank when it sits after the last piece.
const classes = (m) => m.vocab.length + (m.blank >= m.vocab.length ? 1 : 0);

module.exports = {
  active,
  loadPack,
  missing,
  bundledPack,
  stream,
  sameLetters,
  parseSentencePiece,
  classes,
  DEFAULT_IO,
};
