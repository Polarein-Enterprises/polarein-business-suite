"""whisper.cpp-compatible /inference server on faster-whisper (MIT, CTranslate2). Stdlib http.server, one request at a time.
POST /inference multipart: file, language (en|hi|auto|...), response_format (verbose_json), and optionally any of
model (a folder name beside -m: one model is in memory at a time), temperature ("0" or a fallback list "0,0.2,0.4"), hotwords,
initial_prompt (both trimmed to MAX_HINT_TOKENS by whole terms) and the decode settings in OPTIONS below. GET / -> 200.
Answers segments with avg_logprob, no_speech_prob, compression_ratio and word times.
Env: FW_MODEL (large-v3-turbo, or a model folder), FW_COMPUTE (int8), FW_THREADS (4), FW_BEAM (5), FW_VAD (1; per request: beam_size, vad_filter fields), FW_DIR (/models), PORT (8178).
Beam 5 + VAD is what PBS runs: beam 1 on a whole file repeated lines (benchmark, 17 Dec 2026).
PBS starts it like whisper-server (server/stt/whisper-server.ts): -m MODEL --host H --port N -t THREADS win over the env; other whisper.cpp flags are ignored."""
import argparse, gc, io, json, os, re, threading, time
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from faster_whisper import WhisperModel

MAX_BODY = 200 * 1024 * 1024
ap = argparse.ArgumentParser()
ap.add_argument("-m", default=os.environ.get("FW_MODEL", "large-v3-turbo"))
ap.add_argument("--host", default="127.0.0.1")  # PBS passes --host itself; never open the speech engine to the network by default
ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8178")))
ap.add_argument("-t", type=int, default=int(os.environ.get("FW_THREADS", "4")))
ARGS = ap.parse_known_args()[0]

MAX_HINT_TOKENS = 200  # Whisper keeps at most 223 prompt tokens; faster-whisper would cut a longer hint mid-word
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
        LOADED.update(model=WhisperModel(path, device="cpu", compute_type=os.environ.get("FW_COMPUTE", "int8"), cpu_threads=ARGS.t, download_root=os.environ.get("FW_DIR", "/models")), path=path)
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


load(ARGS.m)
LOCK = threading.Lock()  # ponytail: one decode at a time, like PBS's own queue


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
            with LOCK:
                model = load(model_path(get("model")))
                for k in ("hotwords", "initial_prompt"):
                    hint = trim_hint(model, get(k, ""))
                    if hint:
                        opts[k] = hint
                segs, info = model.transcribe(io.BytesIO(f["file"]), language=None if lang == "auto" else lang, temperature=temps, word_timestamps=True, **opts)
                out = [{"start": s.start, "end": s.end, "text": s.text, "avg_logprob": s.avg_logprob, "no_speech_prob": s.no_speech_prob,
                        "compression_ratio": s.compression_ratio, "words": [{"start": w.start, "end": w.end, "word": w.word, "probability": w.probability} for w in (s.words or [])]} for s in segs]
            self.reply(200, {"language": info.language, "duration": info.duration, "text": "".join(s["text"] for s in out), "segments": out})
        except Exception as e:  # a bad request must not kill the server
            self.reply(500, {"error": str(e)})

    def log_message(self, *a):
        pass


ThreadingHTTPServer((ARGS.host, ARGS.port), H).serve_forever()
