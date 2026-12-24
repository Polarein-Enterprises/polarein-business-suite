"""whisper.cpp-compatible /inference server on faster-whisper (MIT, CTranslate2). Stdlib http.server; --workers N (env FW_WORKERS, 1)
decodes run at once on one copy of the model, the rest wait in line.
POST /inference multipart: file, language (en|hi|auto|...), response_format (verbose_json), and optionally any of
model (a folder name beside -m: one model is in memory at a time), temperature ("0" or a fallback list "0,0.2,0.4"), hotwords,
initial_prompt (both trimmed to MAX_HINT_TOKENS by whole terms) and the decode settings in OPTIONS below. GET / -> 200.
Answers segments with avg_logprob, no_speech_prob, compression_ratio and word times.
Env: FW_MODEL (large-v3-turbo, or a model folder), FW_DEVICE (cpu; cuda on a machine with an NVIDIA card, with FW_COMPUTE int8_float16), FW_COMPUTE (int8), FW_THREADS (4, the total: each of N workers gets a share), FW_BEAM (5), FW_VAD (1; per request: beam_size, vad_filter fields), FW_DIR (/models), PORT (8178).
Beam 5 + VAD is what PBS runs: beam 1 on a whole file repeated lines (benchmark, 17 Dec 2026).
PBS starts it like whisper-server (server/stt/whisper-server.ts): -m MODEL --host H --port N -t THREADS --workers N win over the env; other whisper.cpp flags are ignored."""
import argparse, dataclasses, difflib, gc, io, json, os, re, threading, time, unicodedata
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio
from faster_whisper.vad import VadOptions, get_speech_timestamps

MAX_BODY = 200 * 1024 * 1024
os.nice(10)  # meetings are transcribed while they run: the call's bot and the app come first
ap = argparse.ArgumentParser()
ap.add_argument("-m", default=os.environ.get("FW_MODEL", "large-v3-turbo"))
ap.add_argument("--host", default="127.0.0.1")  # PBS passes --host itself; never open the speech engine to the network by default
ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8178")))
ap.add_argument("-t", type=int, default=int(os.environ.get("FW_THREADS", "4")))
ap.add_argument("--workers", type=int, default=int(os.environ.get("FW_WORKERS", "1")))
ARGS = ap.parse_known_args()[0]
WORKERS = max(1, ARGS.workers)

MAX_HINT_TOKENS = 200  # Whisper keeps at most 223 prompt tokens; faster-whisper would cut a longer hint mid-word
STEPPED_OVER = 4.0  # seconds of voice without one word
LONGEST_WORD = 1.5  # seconds. Words that were stepped over are often hidden in the next one, "heard" for ten seconds
LOADED = {"path": None, "model": None}


def model_path(name):
    """The model a request asks for: a plain folder name beside the default model, never a path."""
    if not name:
        return ARGS.m
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name):
        raise ValueError("bad model name")
    path = os.path.join(os.path.dirname(os.path.abspath(ARGS.m)), name)
    if not os.path.isfile(os.path.join(path, "model.bin")):
        raise ValueError(f"model {name} is not installed")
    return path


def load(path):
    if LOADED["path"] != path:
        LOADED.update(path=None, model=None)
        gc.collect()  # free the previous model first: two large models don't fit
        t0 = time.time()
        LOADED.update(model=WhisperModel(path, device=os.environ.get("FW_DEVICE", "cpu"), compute_type=os.environ.get("FW_COMPUTE", "int8"), num_workers=WORKERS, cpu_threads=max(1, ARGS.t // WORKERS), download_root=os.environ.get("FW_DIR", "/models")), path=path)
        print(f"model loaded in {time.time() - t0:.1f}s", flush=True)
    return LOADED["model"]


def trim_hint(model, text):
    """Whole comma-separated terms from the front (the most important first) while they fit."""
    out = []
    for term in (x.strip() for x in text.split(",")):
        if term and len(model.hf_tokenizer.encode(" " + ", ".join(out + [term]), add_special_tokens=False).ids) <= MAX_HINT_TOKENS:
            out.append(term)
    return ", ".join(out)


truth = lambda v: v in ("1", "true")
OPTIONS = {"beam_size": int, "patience": float, "vad_filter": truth, "multilingual": truth, "condition_on_previous_text": truth,
           "no_speech_threshold": float, "log_prob_threshold": float, "compression_ratio_threshold": float,
           "hallucination_silence_threshold": float, "vad_parameters": json.loads}


class Gate:
    """At most `n` decodes at once, in order of arrival. Another model is loaded only when no decode is running, so two
    models are never in memory together."""

    def __init__(self, n):
        self.n, self.running, self.last, self.turn, self.cond = n, 0, 0, 1, threading.Condition()

    def enter(self, path):
        with self.cond:
            self.last += 1
            me = self.last
            while me != self.turn or self.running >= self.n or (self.running and LOADED["path"] != path):
                self.cond.wait()
            self.turn += 1
            self.running += 1
            try:
                return load(path)  # under the lock: nothing starts while a model loads
            except BaseException:
                self.running -= 1
                raise
            finally:
                self.cond.notify_all()

    def leave(self):
        with self.cond:
            self.running -= 1
            self.cond.notify_all()


load(ARGS.m)
GATE = Gate(WORKERS)


def unheard(start, end, words):
    """The longest stretch of a voiced part that no word covers."""
    at, gap = start, 0.0
    for a, b in sorted(words):
        b = min(b, a + LONGEST_WORD)
        if b > start and a < end:
            gap, at = max(gap, a - at), max(at, b)
    return max(gap, end - at)


def moved(x, by):
    return dataclasses.replace(x, start=x.start + by, end=x.end + by)


def within(s, start, end):
    """The line's words before, inside and after a voiced part, as lines of their own (None where there are none)."""
    mid = lambda w: (w.start + min(w.end, w.start + LONGEST_WORD)) / 2
    words = s.words or []
    split = [w for w in words if mid(w) < start], [w for w in words if start <= mid(w) < end], [w for w in words if mid(w) >= end]
    return [dataclasses.replace(s, start=ws[0].start, end=ws[-1].end, text="".join(w.word for w in ws), words=ws) if ws else None for ws in split]


def recover(model, audio, segs, opts):
    """Speech the decoder stepped over (docs/meetings/SPEECH-BENCHMARK.md section 11): a voiced part with a long stretch
    without a word is decoded again on its own, without the hint. It replaces what was there only if it says clearly more
    and the engine is not unsure of it, so speech that was heard is never traded for less."""
    count = lambda xs: sum(len(s.words or []) for s in xs)
    words = [(w.start, w.end) for s in segs for w in (s.words or [])]
    voice = VadOptions(**{**(opts.get("vad_parameters") or {}), "max_speech_duration_s": 28})
    for part in get_speech_timestamps(audio, voice):
        start, end = part["start"] / 16000, part["end"] / 16000
        if unheard(start, end, words) < STEPPED_OVER:
            continue
        touched = [s for s in segs if s.end > start and s.start < end]
        # A line can reach into the parts beside this one: only its words in here are up for replacement.
        cut = [within(s, start, end) if s.start < start - 0.5 or s.end > end + 0.5 else [None, s, None] for s in touched]
        mine = [c[1] for c in cut if c[1]]
        again, _ = model.transcribe(audio[part["start"]:part["end"]], **{**opts, "vad_filter": False, "hotwords": None, "initial_prompt": None})
        again = [s for s in again if s.avg_logprob > -1.0]
        if count(again) >= count(mine) + 3:
            again = [dataclasses.replace(moved(s, start), words=[moved(w, start) for w in (s.words or [])]) for s in again]
            beside = [s for c in cut for s in (c[0], c[2]) if s]
            segs = sorted([s for s in segs if s not in touched] + beside + again, key=lambda s: s.start)
    return segs


def spoken(text):
    return "".join(c if unicodedata.category(c)[0] in "LMN" else " " for c in text.lower()).split()


def unprompted(model, audio, segs, hint, opts):
    """The hint read back as speech (docs/meetings/SPEECH-BENCHMARK.md section 11): a line of nothing but hint words,
    or pieces of them, is listened to again without the hint. It stands if the engine hears something like it; other
    words heard there replace it; if nothing is heard, nobody said it."""
    terms = set(spoken(hint))
    out = []
    for s in segs:
        line = spoken(s.text)
        if not line or not all(any(t.startswith(w) for t in terms) for w in line):
            out.append(s)
            continue
        start = max(0.0, s.start - 0.2)
        again, _ = model.transcribe(audio[int(start * 16000):int((s.end + 0.2) * 16000)], **{**opts, "vad_filter": False, "hotwords": None, "initial_prompt": None})
        again = [a for a in again if a.avg_logprob > -1.0 and a.no_speech_prob < 0.6]
        heard = [w for a in again for w in spoken(a.text)]
        if any(difflib.SequenceMatcher(None, w, h).ratio() >= 0.6 for w in line for h in heard):
            out.append(s)
        else:
            out += [dataclasses.replace(moved(a, start), words=[moved(w, start) for w in (a.words or [])]) for a in again]
    return out


def fields(headers, body):
    msg = BytesParser(policy=default).parsebytes(b"Content-Type: " + headers["Content-Type"].encode() + b"\r\n\r\n" + body)
    return {p.get_param("name", header="content-disposition"): p.get_payload(decode=True) for p in msg.iter_parts()}


class H(BaseHTTPRequestHandler):
    def reply(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def do_GET(self):
        self.reply(200, {"status": "ok"})

    def do_POST(self):
        if self.path.split("?")[0] != "/inference":
            return self.reply(404, {"error": "not found"})
        try:
            n = int(self.headers.get("Content-Length") or -1)
            if n < 0 or n > MAX_BODY:  # refuse before reading: a 10-minute 16 kHz WAV is ~20 MB
                return self.reply(413, {"error": "body too large or length missing"})
            f = fields(self.headers, self.rfile.read(n))
            get = lambda k, d=None: f[k].decode() if f.get(k) else d
            lang = get("language", "auto")
            temps = [float(x) for x in get("temperature", "0,0.2,0.4,0.6,0.8,1.0").split(",")]
            opts = {"beam_size": int(os.environ.get("FW_BEAM", "5")), "vad_filter": truth(os.environ.get("FW_VAD", "1")),
                    "condition_on_previous_text": False, "no_speech_threshold": 0.6}
            opts.update({k: cast(get(k)) for k, cast in OPTIONS.items() if get(k) is not None})
            model = GATE.enter(model_path(get("model")))
            try:
                for k in ("hotwords", "initial_prompt"):
                    hint = trim_hint(model, get(k, ""))
                    if hint:
                        opts[k] = hint
                audio = decode_audio(io.BytesIO(f["file"]))
                opts.update(language=None if lang == "auto" else lang, temperature=temps, word_timestamps=True)
                segs, info = model.transcribe(audio, **opts)
                segs = list(segs)
                if opts["vad_filter"]:
                    segs = recover(model, audio, segs, {**opts, "language": info.language})
                hint = ", ".join(opts.get(k, "") for k in ("hotwords", "initial_prompt"))
                if spoken(hint):
                    segs = unprompted(model, audio, segs, hint, opts)
                out = [{"start": s.start, "end": s.end, "text": s.text, "avg_logprob": s.avg_logprob, "no_speech_prob": s.no_speech_prob,
                        "compression_ratio": s.compression_ratio, "words": [{"start": w.start, "end": w.end, "word": w.word, "probability": w.probability} for w in (s.words or [])]} for s in segs]
            finally:
                GATE.leave()
            self.reply(200, {"language": info.language, "duration": info.duration, "text": "".join(s["text"] for s in out), "segments": out})
        except Exception as e:  # a bad request must not kill the server
            self.reply(500, {"error": str(e)})

    def log_message(self, *a):
        pass


ThreadingHTTPServer((ARGS.host, ARGS.port), H).serve_forever()
