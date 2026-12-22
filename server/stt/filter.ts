// Drops text Whisper invents over silence or noise, and tidies its loops. Pure.
// The phrase list, the subtitle-credit idea, the no-speech evidence rule and the copied-passage (prompt echo) guard are
// from Notype by Nishant Tiwari and Zach Latta (MIT), Sources/TranscriptTextCore.swift; see THIRD_PARTY_NOTICES.md.
import { NUMBERS, words as spoken } from '../../src/lib/meetings/cleanup';
import type { SttSegment } from './types';

// Stock lines of subtitled video that Whisper produces for silence.
const PHRASES = new Set(['thank you', 'thank you for watching', 'thank you very much', 'thank you so much', 'thanks for watching', 'please subscribe', 'like and subscribe', 'subtitles by', 'you', 'धन्यवाद', 'देखने के लिए धन्यवाद', 'सब्सक्राइब करें']);
const CREDIT = /amara\s?org|zdf|ai media|dimatorzok|^subtitles (by|created by|made by)\b|^(sous titr|untertitel|subt[ií]tul|sottotitoli|legendas|ondertitel|napisy)/;
const NO_SPEECH = 0.1; // Notype's threshold, tuned on quiet and noisy short recordings
const LOW_LOGPROB = 0.37; // exp(-1): Whisper's own "this decode failed" line

const STRONG_NO_SPEECH = 0.6; // Whisper's own "this is silence" line
const UNCLEAR = 0.4; // below the notes' "unclear audio" mark (src/lib/meetings/prompt.ts)
const REPEAT_WITHIN_MS = 30_000;

const plain = (t: string) => t.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
/** Evidence that the engine itself doubts there was speech. Without it a line is never dropped for its words. */
const doubtful = (s: SttSegment) => (s.noSpeechProb ?? 0) >= NO_SPEECH || (s.confidence ?? 1) < LOW_LOGPROB;

const hasFigure = (t: string) => spoken(t).some((w) => /\p{N}/u.test(w) || NUMBERS.has(w));
const silent = (s: SttSegment) => (s.noSpeechProb ?? 0) >= STRONG_NO_SPEECH || (s.confidence ?? 1) < LOW_LOGPROB;
const unclear = (s: SttSegment): SttSegment => ({ ...s, confidence: Math.min(s.confidence ?? 1, UNCLEAR) });

/** "so we can so we can so we can so we can" -> "so we can". Real speech repeats twice or thrice; a stuck decoder more. */
export function collapseLoops(text: string, compressionRatio = 0): string {
  const min = compressionRatio > 2.4 ? 3 : 5;
  const words = text.split(/\s+/).filter(Boolean);
  const keys = words.map(plain);
  const out: string[] = [];
  for (let i = 0; i < words.length; ) {
    let skipped = false;
    for (let n = 1; n <= 12 && i + n * min <= words.length; n++) {
      let times = 1;
      while (i + (times + 1) * n <= words.length && keys.slice(i, i + n).every((k, j) => k === keys[i + times * n + j])) times++;
      // a phrase of figures repeated ("5 5 5", "nine nine nine", a phone number) is left alone
      if (times >= min && !hasFigure(keys.slice(i, i + n).join(' '))) {
        out.push(...words.slice(i + (times - 1) * n, i + times * n));
        i += times * n;
        skipped = true;
        break;
      }
    }
    if (!skipped) out.push(words[i++]);
  }
  return out.join(' ');
}

/** The vocabulary hint read back: most of the line is listed terms, several of them. */
function echoesHint(s: SttSegment, vocabulary: string[]): boolean {
  if (!vocabulary.length) return false;
  let rest = ` ${plain(s.text)} `;
  const words = rest.trim().split(' ').length;
  let terms = 0;
  for (const v of vocabulary.map(plain).filter(Boolean)) if (rest.includes(` ${v} `)) (terms++, (rest = rest.split(` ${v} `).join(' ')));
  return terms >= 3 && rest.trim().split(' ').filter(Boolean).length <= words * 0.2;
}

export function filterSegments(segs: SttSegment[], vocabulary: string[] = []): SttSegment[] {
  const out: SttSegment[] = [];
  let run = 0;
  for (const s of segs) {
    const key = plain(s.text);
    if (!key) continue;
    if ((PHRASES.has(key) || CREDIT.test(key)) && doubtful(s)) continue;
    // A list of names can be the hint read back over silence, or the answer to "who is coming?": dropped only when the
    // engine is sure enough there was no speech, else kept and marked.
    const echo = doubtful(s) && echoesHint(s, vocabulary);
    if (echo && silent(s)) continue;
    const text = collapseLoops(s.text, s.compressionRatio);
    // The same line again, close behind: dropped when the engine doubts it (a stuck decoder), else kept; a long one is
    // marked. Short answers ("Yes." "Yes.") are people.
    const prev = out.at(-1);
    const again = Boolean(prev) && plain(prev!.text) === plain(text) && s.startMs - prev!.endMs < REPEAT_WITHIN_MS;
    run = again ? run + 1 : 0;
    const long = key.split(' ').length >= 6;
    if (run && doubtful(s) && (long || run >= 3)) continue;
    const line = text === s.text ? s : { ...s, text, words: undefined };
    out.push(echo || (run && long) ? unclear(line) : line);
  }
  return out;
}
