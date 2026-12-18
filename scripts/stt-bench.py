#!/usr/bin/env python3
"""Benchmark a whisper.cpp-style /inference server. Transcript text is written only to --out (a file), never printed.
  stt-bench.py run URL FILE.wav OUT.json [lang] [extra=field ...]   -> prints seconds
  stt-bench.py win URL DIR OUT.json [lang]  -> total seconds over DIR/*.wav (12 s windows)
  stt-bench.py wer REF.txt OUT.json                                 -> word error rate
  stt-bench.py agree A.json B.json                                  -> word-level agreement % + word counts"""
import json, re, sys, time, unicodedata, uuid, urllib.request, difflib

def words(s): return "".join(c if unicodedata.category(c)[0] in "LMN" else " " for c in unicodedata.normalize("NFC", s.lower())).split()  # M: Devanagari vowel signs are marks, not \w
def text(p): return "".join(s["text"] for s in json.load(open(p))["segments"])

def run(url, wav, out, lang="auto", **extra):
    f = {"response_format": "verbose_json", "temperature": "0.0", "language": lang, **extra}
    b = uuid.uuid4().hex; body = b""
    for k, v in f.items(): body += f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
    body += f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode() + open(wav, "rb").read() + f"\r\n--{b}--\r\n".encode()
    t = time.time()
    r = json.load(urllib.request.urlopen(urllib.request.Request(url + "/inference", body, {"Content-Type": f"multipart/form-data; boundary={b}"}), timeout=3600))
    dt = time.time() - t
    json.dump(r, open(out, "w"))
    return dt

def wer(ref, hyp):
    r, h = words(ref), words(hyp); prev = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        cur = [i]
        for j in range(1, len(h) + 1): cur.append(min(prev[j] + 1, cur[-1] + 1, prev[j - 1] + (r[i - 1] != h[j - 1])))
        prev = cur
    return prev[-1] / len(r)

if __name__ == "__main__":
    c, a = sys.argv[1], sys.argv[2:]
    if c == "run": print(f"{run(a[0], a[1], a[2], a[3] if len(a) > 3 else 'auto', **dict(x.split('=') for x in a[4:])):.2f}")
    elif c == "win":  # win URL DIR OUT.json [lang] [k=v..]: every DIR/*.wav as one request (PBS batch path = 12 s windows); prints total seconds
        import glob, os, tempfile
        tot, segs = 0.0, []
        for i, w in enumerate(sorted(glob.glob(a[1] + "/*.wav"))):
            tmp = tempfile.mktemp(); tot += run(a[0], w, tmp, a[3] if len(a) > 3 else "auto", **dict(x.split("=") for x in a[4:]))
            segs += [{**s, "start": s["start"] + 12 * i} for s in json.load(open(tmp))["segments"]]; os.remove(tmp)
        json.dump({"segments": segs, "language": "n/a"}, open(a[2], "w")); print(f"{tot:.2f}")
    elif c == "wer": print(f"{wer(open(a[0]).read(), text(a[1])):.4f}")
    elif c == "agree":
        x, y = words(text(a[0])), words(text(a[1]))
        m = sum(t.size for t in difflib.SequenceMatcher(None, x, y, autojunk=False).get_matching_blocks())
        print(f"agreement {100 * 2 * m / (len(x) + len(y)):.1f}% words {len(x)} vs {len(y)} lang {json.load(open(a[0])).get('language')}/{json.load(open(a[1])).get('language')}")
