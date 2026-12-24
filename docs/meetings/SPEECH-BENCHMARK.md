<!-- Benchmark of 22 and 23 Dec 2026, on public clips, before the choice of models for Meetings. Paths under /tmp were on the test machine and are gone. -->
# Speech-to-text bench: self-run Whisper on CPU (final, 23 Dec 2026, 02:20)

**Machine:** 4 shared x86 cores, 15 GB, other jobs running (load 8-15). 3 threads, int8, beam 5, one model at a time. Speeds are pessimistic and noisy.
**Metrics** (`scripts/score.py`): "strict" = normalised WER (case, punctuation, nukta/chandrabindu, number words, fillers; Monsoon Hindi counts any spelling in its lattice). "loose" = script-insensitive: both sides romanised and reduced to a phonetic skeleton, words match if skeletons are equal or >=0.75 similar. Loose is lenient: use it to compare these models only. Roman-output models can only be compared on loose.
**Data:** held-out half of public clips (3-18 s). English: MonsoonASR en-IN (Indian English, conversational). Hindi: FLEURS hi (read) + MonsoonASR hi-IN (conversational). Hinglish: MonsoonASR hi-IN clips with most English words + OpenSLR 104 (lectures). SLR104 segment times are coarse (clips start/end mid-sentence), so its absolute WER is inflated for every model. None of this is laptop-mic meeting audio.

## 1. Accuracy (held-out clips)
Decode for this table: beam 5, temperature fallback, **VAD off** (my runner did not apply the VAD setting to these runs), no_speech 0.6. On 12 shared clips Apex with VAD on scored the same on English and Hindi and 3 points worse on Hinglish (7 clips): too few to say.

| model | Indian English strict / loose (20 clips, 452 words) | Hindi loose (20 clips, 418 w) | Hinglish loose, all (22 clips, 491 w) | Monsoon code-mix (12, 371 w) | SLR104 (10, 120 w) |
|---|---|---|---|---|---|
| large-v3-turbo (today) | 5.1 / 3.8 | 16.0 | 36.5 | 24.8 | 72.5 |
| **Apex** (Hinglish fine-tune of turbo, Roman) | 8.8 / 5.1 | 16.3 | **16.5** | 10.2 | 35.8 |
| large-v3 | **4.4 / 3.5** | 9.8 (**8 clips only**) | not run | | |
| Prime (Hinglish large-v3, Roman) | 9.3 / 6.6 | 17.2 | 16 clips: 4 of the SLR104 ones missing | 10.5 | 38.3 (4 clips) |

(An earlier draft of this file gave Apex 13.4 on Hinglish; that was scored while the run was unfinished. 16.5 is right.)
Paired bootstrap, loose, 95% interval: Apex - turbo Hinglish **-20.0 [-37.4, -5.6]**; Hindi +0.2 [-5.0, +5.1]; English +1.3 [-0.2, +3.1]. large-v3 - turbo English -0.2 [-1.9, +0.9]; Hindi -2.6 [-5.4, +0.0] (8 clips). Prime - Apex Hinglish +0.2 [-2.0, +2.7] (16 shared): no gain for about 1.5-2x the time and 2x the file.
Turbo on auto language wrote 4 of 22 Hinglish clips in Urdu script (it also labelled 2 others English); Apex none (run with `language="en"`).

Long file (one, 9.1 min, joined Indian-English clips with silence and noise), Apex, VAD on: 5.4 strict / 3.6 loose; 12 segments, **the longest 73 s**. Apex gives very long segments: build transcript lines and speaker labels from word timestamps.
The meetings agent separately ran a 14-minute file through the app with Apex: 8.7% loose (their run, not reproduced here).

## 2. The 90 s Hinglish clip that lost speech (`data/case90.wav`, sha256 93278a1d84e3c1a8...). One clip: evidence, not statistics
"dropped" = seconds of audible speech (ffmpeg silencedetect -35 dB, 0.7 s) with no word within 0.5 s; 45.4 s audible in total.

| model, settings (temperature fallback, condition off) | dropped s | of it in 65-75 s | wall s (loaded machine) |
|---|---|---|---|
| turbo, multilingual on, VAD on | **11.4** | **7.1** | 106 |
| turbo, multilingual on, no_speech/log_prob thresholds off | 11.4 | 7.1 | 58 |
| turbo, multilingual on, VAD off | 0.3 | 0.3 | 217 |
| turbo, multilingual on, soft VAD (threshold 0.2, pad 800 ms) | 5.4 | 0.2 (came back as English paraphrase) | 93 |
| turbo, auto, multilingual off | 0 | 0 | 213 |
| turbo, `language=hi` | 0 | 0 | 203 |
| turbo, hi, VAD min_silence 500 ms | 0 | 0 | 141 |
| turbo, hi, soft VAD | 5.2 (lost 23-49 s) | 0 | 82 |
| Apex, en: default / VAD off / soft VAD / auto | 0 / 0 / 0 / 0 | 0 | 75 / 70 / 49 / 106 |
| Prime, en: default / soft VAD | 2.0 / 1.7 | 0 / 1.7 | 135 / 100 |

- On this clip the loss comes from `multilingual=True`; the thresholds are not the cause. Keep it off.
- Do not lower the VAD threshold: it made turbo skip 23 s elsewhere.

## 3. Names and terms (28 occurrences of 26 terms in 22 clips; terms typed in Latin script, Devanagari spellings count)
| model | no hint | initial_prompt | hotwords | 6 listed-but-absent names wrongly written |
|---|---|---|---|---|
| turbo (VAD off) | 18/28 | 24/28 | **25/28** | 0 |
| Apex (VAD on) | 21/28 | not run | **23/28** | 0 |

## 4. Silence and noise (30 s each: silence, room, fan, music, keyboard; 3 language settings = 15 runs)
| | VAD off | VAD on |
|---|---|---|
| turbo | invented a line 15/15 ("Thank you.", "झाल झाल") | **0 words** |
| Apex | wrote the token "nan" 15/15 | **0 words** |
Keep VAD on with default parameters. Drop any segment whose text is exactly "nan" (it also appeared once at the end of the 90 s clip with VAD on).

## 5. Recommendation
| meeting language | model | settings |
|---|---|---|
| Hinglish | Apex | `language="en"`; output is Roman script |
| English (Indian) | large-v3-turbo | `language="en"` |
| Hindi (Devanagari wanted) | large-v3-turbo | `language="hi"` |

Common: int8, beam 5, temperature [0, 0.2, 0.4, 0.6, 0.8, 1.0], `vad_filter=True` with default VAD parameters, `condition_on_previous_text=False`, `no_speech_threshold=0.6`, `multilingual=False`, hotwords = attendee names and terms, word_timestamps on, one request at a time.
- If Hinglish must be shown in Devanagari: turbo with `language="hi"` (no dropped speech on the clip), with clearly worse accuracy on code-mixed speech.
- large-v3 is not recommended as built-in: English gain not significant; Hindi looks better on 8 clips only; it was OOM-killed here when loading float16 weights to int8 (peak 5.9 GB) beside other jobs.
- Mixed-language meetings: choose by the meeting's language setting. Per-segment routing was not measured.

## 6. Files, licences, download
| model | source @ revision | licence | download | model.bin sha256 |
|---|---|---|---|---|
| large-v3-turbo (CT2) | dropbox-dash/faster-whisper-large-v3-turbo @0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf | MIT | 1.62 GB | e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da |
| Apex | Oriserve/Whisper-Hindi2Hinglish-Apex @f3214eed20b4e4d4144e739982d911f87b9cb223 (model.safetensors sha256 5560830fe8fa09b8cdf1b5926d0cc39a2586eadaad685d809e156432c4ebca80) | Apache-2.0 (model card; training data is a mix of open and proprietary, not checked) | 1.62 GB, plus a temporary converter install of about 1.1 GB | 1a47e83dbb61709cb703159c4ca16dae4f2d33bffab1f21d7615c4d0b46786b2 |
| large-v3 (CT2), not recommended | Systran/faster-whisper-large-v3 @edaa852ec7e145841d8ffdb056a99866b5f0a478 | MIT | 3.09 GB | 69f74147e3334731bc3a76048724833325d2ec74642fb52620eda87352e3d4f1 |

Turbo companion files: `out/sha-ct2.txt`. Apex conversion: `ct2-transformers-converter --quantization float16 --copy_files tokenizer.json preprocessor_config.json` (ctranslate2 4.9.3, transformers 4.57.1, CPU torch). The repo's `docker/stt-faster-whisper/install_hinglish.py` produced the identical model.bin.
faster-whisper 1.2.1 maps the name "large-v3-turbo" to mobiuslabsgmbh/..., which did not answer on the Hugging Face API: download from the pinned repo.
Runtime memory (peak RSS, int8, this run): turbo 2.1 GB, Apex 2.0 GB, Prime 4.0 GB, large-v3 5.9 GB. Only one of turbo/Apex should be loaded at a time (about 2 GB each).

## 7. Speed
Measured here: Apex, 9.1 min file, 3.6 min (RTF 0.40) on 3 shared threads at load 8. Short clips cost far more per audio second (each is padded to 30 s) and are not a guide.
**Apple-silicon Mac, estimate, not measured by me:** the project's handoff note records RTF about 0.3 for faster-whisper turbo int8 on the owner's Mac (17 Dec, older decode settings). Apex has the same architecture, so assume the same. That gives about **18 min per hour of audio** (range 15-25 min) with 4 threads in the Docker VM, VAD on, nothing else heavy running. Silence removed by VAD lowers it; temperature fallback on noisy audio raises it; two separately transcribed channels roughly double it; speaker separation is extra. Time a real 30-minute recording on the Mac before promising a figure.

## 8. Groq (optional second engine; from its docs, no calls made)
- Free tier: 25 MB per file (100 MB dev tier). The rate-limit table (10 requests/min, 100/day, 1,800 audio-s/hour, 7,200/day for Whisper) is labelled as Developer-plan base limits; free-plan figures are only visible inside an account.
- Data: services agreement 4.2 forbids training on inputs/outputs without permission; not retained by default, may be logged up to 30 days for reliability/abuse unless Zero Data Retention is switched on; stored in the US.
- Sources: console.groq.com/docs/rate-limits, /speech-to-text, /your-data, /legal/services-agreement.

## 9. What was not run
Noise at 10 dB SNR (files built, `data/noisy/`); audio preparation filters (loudnorm, high-pass, denoise); chunk-edge overlap/stitching comparison (`scripts/chunk.py`); per-segment language routing; long files for Hindi, Hinglish, mixed and any turbo long file; large-v3 on Hinglish, silence and the 90 s clip; Trelis/whisper-hinglish-preview and ARTPARK Vaani-Hindi (converted, never scored); VAD-on rerun of the full clip table; initial_prompt on Apex; language-detection study; beam 10, condition_on_previous_text on, stricter thresholds, float32.
Two settings questions therefore rest on the meetings agent's choice, not on my data: chunk overlap and audio filtering.

## 10. What stays weak
Real meeting audio (far-field laptop mic, overlap, several speakers) is untested. Samples are small (20-22 clips per language; names test 22 clips). Hindi accuracy on conversational speech is modest. Apex English is slightly behind turbo. Proper names are still missed (2-5 of 28 even with hotwords). Apex timestamps are coarse at segment level.

## Rerun
`scripts/get_data.sh`, `venv/bin/python -I scripts/prep.py`, `scripts/get_models.sh`, then `venv/bin/python -I scripts/run.py MODEL CONFIG SET [split[:langs]]`, `scripts/case.py`, `scripts/score.py test`, `scripts/terms.py`. Raw outputs: `out/<model>/<config>.json` (`base` = VAD on, `novad` = VAD off), `out/case90/`. `queue2.sh` runs lines of `out/queue.txt` one at a time.

## 11. Speech stepped over, and hint words read back (23 Dec)
**Stepped over.** One 23 s Hinglish clip, Apex, temperature 0: 5 runs of 5 wrote nothing for the first 11 s of dictation, only "type karen". No threshold dropped it: that decode never produced the lines. With the temperature fallback the words came back in most runs, not all. Without VAD the whole clip became "type karen". Decoding the voiced part alone got them. So `server.py` decodes again, alone and without the hint, any voiced part with 4 s or more without a word, and takes it only if it has at least 3 words more and the engine is not unsure of it.
22 Hinglish test clips with Apex: the second decode ran on none, so the figures in section 1 are unchanged (16.5 loose). It ran on the failing clip, which got its line back (+22 s on a loaded machine). Not measured with turbo or on long recordings.

**Hidden in one long word (24 Dec).** Turbo did the same after a pause in a recording: 11 s of clear speech came out as the one word "which", 11 s long, in a line that ran across the pause. The check above saw a word there and left it. Now a word counts for at most 1.5 s, and a line that runs into the next voiced part is cut at the pause first. On that recording all the lost words came back. English and Hinglish clips were not measured again.

**Hint words.** Apex wrote "ZZ, Z," (ZZ from the meeting title) at the end of speech. A line of nothing but hint words, or pieces of them, is now decoded again without the hint: it stays if something like it is heard, other words heard there replace it, and otherwise it is dropped. A hint word inside a longer sentence is not checked. Test: `server/stt/stepped-over.test.ts`.

## 12. Several pieces of one recording at once (23 Dec)
Four TED talks joined to 26.4 minutes of English, turbo int8, beam 5, VAD on, on a cloud machine with 4 x86 cores and nothing else running. The threads are the total (`WHISPER_THREADS=4`). One run each.

| `WHISPER_PARALLEL` | Time | Word error rate | Most memory used |
|---|---|---|---|
| 1 (as before) | 6 min 10 s | 4.10% | 2.7 GB |
| 2 | 4 min 53 s | 4.14% | 2.8 GB |
| 4 (default on 4 cores) | 4 min 26 s | 4.14% | 3.7 GB |

4 at once took 28% less time, with the same accuracy. Not measured: the Mac, Apex, Hinglish, short recordings, real meetings, and speaker separation, which comes after this step and is not faster.

## 13. Transcribed while the meeting runs (24 Dec)
A made-up meeting of 4 min 42 s, six voices from the Mac's own speech synthesis, English and Hinglish, Apex int8, beam 5, on Aman's Mac (M2, 4 cores for Docker). One run each, other programs open. The synthetic voices that read Hindi with an English accent are hard for the engine, so the error rates are high and only good for comparing.

| | All after Stop (before) | In pieces during the meeting |
|---|---|---|
| Left to do after Stop | 142 s + 54 s for the voices | **74 s** (46 s of sound) |
| Work during the meeting | none | 74 s and 94 s for two pieces of two minutes |
| Word error rate | 24.5% | 26.0% (before the fix below) |
| Voices given to the right person | 83.4%, 5 voices | 84.0%, 5 voices |

- **After a longer meeting the time left stays about the same,** because only the end is left. Before, it grew with the meeting: 17 min 55 s after a real call of 20 minutes.
- **Lost at a join:** the second piece had stepped over its first seconds, and the join threw away what the first piece had heard there. Now the words of one piece fill such a hole in the other (`stitch`, test in `server/stt/ahead.test.ts`). The error rate was not measured again.
- **Voices across pieces:** each voice gets a vector, and voices of two pieces at least 0.5 alike are one person. The same synthetic voice scored 0.82 or more, two different ones 0.38 or less, except the pair that the old way mixes up too. Real voices are less clear than that: look at it after the next real call.
- **All threads on one piece** instead of four pieces with one thread each: 74 s against 104 s for the same two minutes. The long file took the same either way (0.48 and 0.50 of its length), so this is now the default.
- **The engine's batch mode was tried and not taken:** it is quicker, but it left out more speech (word error rate 35.1%).
