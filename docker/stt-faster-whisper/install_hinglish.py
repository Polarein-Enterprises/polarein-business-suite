"""Puts the Hinglish speech model into FOLDER/hinglish: python3 install_hinglish.py FOLDER   (FOLDER holds the other
faster-whisper models). Downloads the original weights at the pinned revision, checks each file, converts them to
CTranslate2 and checks that the result loads. What is installed comes only from hinglish-model.json beside this file.
It installs the pinned converter packages with pip, so run it in a throw-away container or virtual environment
(deploy/polarein speech-models and scripts/setup-transcription.sh do). Safe to run again; a download continues."""
import hashlib, json, os, shutil, subprocess, sys, urllib.request

CFG = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "hinglish-model.json")))


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def installed(target):
    try:
        mark = json.load(open(os.path.join(target, "pbs-model.json")))
        return mark["revision"] == CFG["revision"] and mark["repo"] == CFG["repo"] and os.path.getsize(os.path.join(target, "model.bin")) > 0
    except (OSError, ValueError, KeyError):
        return False


def download(name, digest, work):
    part = os.path.join(work, name)
    if os.path.isfile(part) and sha(part) == digest:
        return
    url = f"https://huggingface.co/{CFG['repo']}/resolve/{CFG['revision']}/{name}"
    have = os.path.getsize(part) if os.path.isfile(part) else 0
    req = urllib.request.Request(url, headers={"Range": f"bytes={have}-"} if have else {})
    try:
        with urllib.request.urlopen(req, timeout=120) as res, open(part, "ab" if res.status == 206 else "wb") as out:
            shutil.copyfileobj(res, out, 1 << 20)
    except urllib.error.HTTPError as e:
        if e.code != 416:  # 416: nothing left to send; the checksum below decides
            raise
    if sha(part) != digest:
        os.remove(part)
        sys.exit(f"Wrong checksum, not kept: {url}")


def main(folder):
    os.umask(0o022)  # the app runs as another user and must be able to read what root wrote
    target, new, work = (os.path.join(folder, n) for n in ("hinglish", ".hinglish.new", ".hinglish.work"))
    if installed(target):
        print(f"ok   {CFG['name']} is in {target}")
        return
    os.makedirs(work, exist_ok=True)
    need = CFG["downloadMB"] * 2 + 500  # the weights and the converted copy
    free = shutil.disk_usage(folder).free // 1_000_000
    if free < need:
        sys.exit(f"Not enough free space in {folder}: {need} MB are needed, {free} MB are free.")
    print(f"Downloading {CFG['name']} ({CFG['downloadMB']} MB) ...", flush=True)
    for name, digest in CFG["files"].items():
        download(name, digest, work)

    print("Installing the converter (throw-away) ...", flush=True)
    pip = [sys.executable, "-m", "pip", "install", "--quiet", "--no-cache-dir", "--timeout", "120", "--retries", "5"]
    subprocess.run(pip + [CFG["torch"]["package"], "--index-url", CFG["torch"]["index"]], check=True)
    subprocess.run(pip + CFG["packages"], check=True)

    print("Converting ...", flush=True)
    shutil.rmtree(new, ignore_errors=True)
    from ctranslate2.converters import TransformersConverter

    TransformersConverter(work, copy_files=["tokenizer.json", "preprocessor_config.json"]).convert(new, quantization=CFG["quantization"])
    import ctranslate2

    ctranslate2.models.Whisper(new, device="cpu", compute_type="int8")  # it loads, or nothing is installed
    json.dump({k: CFG[k] for k in ("name", "repo", "revision", "language", "licence")}, open(os.path.join(new, "pbs-model.json"), "w"))
    os.chmod(new, 0o755)
    shutil.rmtree(target, ignore_errors=True)
    os.rename(new, target)
    shutil.rmtree(work)
    print(f"{CFG['name']} is in {target} (model.bin sha256 {sha(os.path.join(target, 'model.bin'))})")


if __name__ == "__main__":
    if len(sys.argv) != 2 or not os.path.isabs(sys.argv[1]):
        sys.exit("Usage: python3 install_hinglish.py /full/path/to/faster-whisper")
    main(sys.argv[1])
