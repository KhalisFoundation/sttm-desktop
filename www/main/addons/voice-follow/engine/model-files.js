// The large files of Khalis Autopilot, which are not in the installer: they are downloaded the first time
// somebody starts Khalis Autopilot (model-manager.js), and only the ones this computer needs. Every file
// is pinned to one revision and checked by size and SHA-256, so the app can never run another model than
// the one it was measured with. The small files of a model pack (model.json and the tokenizer) do ship in
// the installer (the build workflows fetch them from the same revisions): the engine reads the letters
// the model can write while the app opens.
const HF = 'https://huggingface.co';

module.exports = {
  // By the name of the pack's folder (speech-model.js, bundledPack).
  // Zipformer v1 (Gurbani-AI-sevadaar/sttm-asr-zipformer-v1, Apache-2.0), CTC head as ONNX.
  'speech-pack': {
    file: 'zipformer-v1-ctc.fp32.onnx',
    url: `${HF}/khalisfoundation/sttm-zipformer-v1-ctc/resolve/6944c14213d7773c48f0b96a2ff61693a9f6d188/zipformer-v1-ctc.fp32.onnx`,
    bytes: 266015709,
    sha256: '5d323bb044b885fceaee8e9255d033c02f2dcfc96f2ad7c21980a62ddf222a3b',
  },
  // The same speech model exported for streaming, for computers too slow for the one above.
  'speech-pack-stream': {
    file: 'zipformer-v1-stream.int8.onnx',
    url: `${HF}/khalisfoundation/sttm-zipformer-v1-stream/resolve/7e5f1fe2fd8aa68a060419fd727ede1ca9988b2f/zipformer-v1-stream.int8.onnx`,
    bytes: 70623989,
    sha256: '7ba02d1b02f1b948603e203b7df2d611fb3e92e3fec5501e4f8f9e18fea525b4',
  },
  // Speech or singing (speech-music.js).
  classifier: {
    file: 'yamnet.onnx',
    url: `${HF}/khalisfoundation/yamnet-onnx/resolve/08c14dc40f265c95e7e087b5045b28a13a4b1a6e/yamnet.onnx`,
    bytes: 16093355,
    sha256: 'd3835ffbbd4a1bb3e777f0ca217b5007907f5171dd5d17c4236b95b2af8f908e',
  },
};
