"""whisper.cpp-compatible /inference server on faster-whisper (MIT, CTranslate2). Stdlib http.server, one request at a time.
POST /inference multipart: file, language (en|hi|auto|...), temperature, response_format (verbose_json). GET / -> 200.
Env: FW_MODEL (large-v3-turbo, or a model folder), FW_COMPUTE (int8), FW_THREADS (4), FW_BEAM (5), FW_VAD (1; per request: beam_size, vad_filter fields), FW_DIR (/models), PORT (8178).
Beam 5 + VAD is what PBS runs: beam 1 on a whole file repeated lines (benchmark, 17 Dec 2026).
PBS starts it like whisper-server (server/stt/whisper-server.ts): -m MODEL --host H --port N -t THREADS win over the env; other whisper.cpp flags are ignored."""
import argparse, io, json, os, threading, time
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

t0 = time.time()
MODEL = WhisperModel(ARGS.m, device="cpu", compute_type=os.environ.get("FW_COMPUTE", "int8"), cpu_threads=ARGS.t, download_root=os.environ.get("FW_DIR", "/models"))
print(f"model loaded in {time.time() - t0:.1f}s", flush=True)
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
            lang = (f.get("language") or b"auto").decode()
            temp = float((f.get("temperature") or b"0").decode())
            with LOCK:
                segs, info = MODEL.transcribe(io.BytesIO(f["file"]), language=None if lang == "auto" else lang, temperature=temp,
                                              beam_size=int((f.get("beam_size") or os.environ.get("FW_BEAM", "5").encode()).decode()),
                                              vad_filter=((f.get("vad_filter") or os.environ.get("FW_VAD", "1").encode()).decode() in ("1", "true")),
                                              condition_on_previous_text=False, no_speech_threshold=0.6)
                out = [{"start": s.start, "end": s.end, "text": s.text} for s in segs]
            self.reply(200, {"language": info.language, "duration": info.duration, "text": "".join(s["text"] for s in out), "segments": out})
        except Exception as e:  # a bad request must not kill the server
            self.reply(500, {"error": str(e)})

    def log_message(self, *a):
        pass


ThreadingHTTPServer((ARGS.host, ARGS.port), H).serve_forever()
