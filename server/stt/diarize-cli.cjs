// Child process: prints speaker turns for one 16 kHz mono WAV as JSON [{start,end,speaker}] (seconds).
// Runs outside the web/worker process because sherpa-onnx diarization is synchronous and CPU-bound.
// Usage: node diarize-cli.cjs <wav> <segmentation.onnx> <embedding.onnx> [numSpeakers|-1] [threshold] [voices]
// With "voices" it prints {turns, voices: [{speaker, seconds, vec}]}: a vector per voice, to join the parts of one recording.
const sherpa = require('sherpa-onnx-node');
require('node:os').setPriority(10); // as the speech engine: the call's bot and the app come first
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
const turns = sd.process(w.samples).map((s) => ({ start: s.start, end: s.end, speaker: s.speaker }));
if (process.argv[7] !== 'voices') process.stdout.write(JSON.stringify(turns));
else {
  // One vector per voice, from its longest turns (30 s at most), so the same person can be found in another part.
  const extractor = new sherpa.SpeakerEmbeddingExtractor({ model: emb, numThreads: 4 });
  const voices = [...new Set(turns.map((t) => t.speaker))].map((speaker) => {
    const mine = turns.filter((t) => t.speaker === speaker).sort((a, b) => b.end - b.start - (a.end - a.start));
    const seconds = mine.reduce((n, t) => n + t.end - t.start, 0);
    const cuts = [];
    for (let left = 30 * w.sampleRate, i = 0; left > 0 && i < mine.length; i++) {
      const from = Math.floor(mine[i].start * w.sampleRate);
      const cut = w.samples.subarray(from, Math.min(from + left, Math.floor(mine[i].end * w.sampleRate)));
      cuts.push(cut);
      left -= cut.length;
    }
    const samples = new Float32Array(cuts.reduce((n, c) => n + c.length, 0));
    cuts.reduce((at, c) => (samples.set(c, at), at + c.length), 0);
    const stream = extractor.createStream();
    stream.acceptWaveform({ sampleRate: w.sampleRate, samples });
    stream.inputFinished();
    return { speaker, seconds, vec: extractor.isReady(stream) ? Array.from(extractor.compute(stream)) : null };
  });
  process.stdout.write(JSON.stringify({ turns, voices }));
}
