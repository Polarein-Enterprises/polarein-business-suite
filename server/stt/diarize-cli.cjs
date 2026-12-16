// Child process: prints speaker turns for one 16 kHz mono WAV as JSON [{start,end,speaker}] (seconds).
// Runs outside the web/worker process because sherpa-onnx diarization is synchronous and CPU-bound.
// Usage: node diarize-cli.cjs <wav> <segmentation.onnx> <embedding.onnx> [numSpeakers|-1] [threshold]
const sherpa = require('sherpa-onnx-node');
const [wav, seg, emb, n = '-1', threshold = '0.5'] = process.argv.slice(2);
const sd = new sherpa.OfflineSpeakerDiarization({
  segmentation: { pyannote: { model: seg }, numThreads: 4 },
  embedding: { model: emb, numThreads: 4 },
  clustering: { numClusters: Number(n), threshold: Number(threshold) },
  minDurationOn: 0.3,
  minDurationOff: 0.5,
});
const w = sherpa.readWave(wav);
if (w.sampleRate !== sd.sampleRate) throw new Error(`need ${sd.sampleRate} Hz audio`);
process.stdout.write(JSON.stringify(sd.process(w.samples).map((s) => ({ start: s.start, end: s.end, speaker: s.speaker }))));
