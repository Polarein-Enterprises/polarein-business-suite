#!/usr/bin/env bash
# Installs free, self-hosted transcription: whisper.cpp (speech to text) and sherpa-onnx models (speaker separation).
# macOS: Homebrew. Linux (Ubuntu/Debian x86_64 or arm64, also inside Docker): builds whisper.cpp from a pinned tag.
# Models go to $PBS_MODELS (default ~/.local/share/pbs); every download is checked against a pinned SHA-256.
# Afterwards put the printed lines in the server's environment (.env). Safe to run again.
set -euo pipefail

WHISPER_TAG="v1.9.6"
WHISPER_MODEL_FILE="ggml-large-v3-turbo-q5_0.bin"
WHISPER_MODEL_URL="https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${WHISPER_MODEL_FILE}"
WHISPER_MODEL_SHA="394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2"
SEG_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
SEG_SHA="24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488"
EMB_FILE="3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"
EMB_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/${EMB_FILE}"
EMB_SHA="f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498"

MODELS="${PBS_MODELS:-$HOME/.local/share/pbs}"
PREFIX="${PBS_PREFIX:-$HOME/.local}"
mkdir -p "$MODELS/whisper" "$MODELS/diarization" "$PREFIX/bin"

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
fetch() { # url dest sha
  if [ -f "$2" ] && [ "$(sha256 "$2")" = "$3" ]; then echo "ok   $(basename "$2")"; return; fi
  curl -fL --retry 3 -o "$2.part" "$1"
  [ "$(sha256 "$2.part")" = "$3" ] || { rm -f "$2.part"; echo "Checksum mismatch for $1" >&2; exit 1; }
  mv "$2.part" "$2"
}

case "$(uname -s)" in
  Darwin)
    command -v brew >/dev/null || { echo "Install Homebrew first." >&2; exit 1; }
    brew list whisper-cpp >/dev/null 2>&1 || brew install whisper-cpp
    command -v ffmpeg >/dev/null || brew install ffmpeg
    WHISPER_BIN="$(command -v whisper-cli)"
    ;;
  Linux)
    if ! command -v whisper-cli >/dev/null && [ ! -x "$PREFIX/bin/whisper-cli" ]; then
      SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO="sudo"
      $SUDO apt-get update -qq && $SUDO apt-get install -y -qq build-essential cmake git ffmpeg curl bzip2 ca-certificates
      SRC="$(mktemp -d)"
      git clone --depth 1 --branch "$WHISPER_TAG" https://github.com/ggml-org/whisper.cpp "$SRC/w"
      # Static binary, CPU only, no native-CPU tuning so it runs on any host of this architecture.
      cmake -S "$SRC/w" -B "$SRC/w/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DWHISPER_BUILD_TESTS=OFF
      cmake --build "$SRC/w/build" -j"$(nproc)" --target whisper-cli
      install -m 0755 "$SRC/w/build/bin/whisper-cli" "$PREFIX/bin/whisper-cli"
      rm -rf "$SRC"
    fi
    WHISPER_BIN="$(command -v whisper-cli || echo "$PREFIX/bin/whisper-cli")"
    ;;
  *) echo "Unsupported OS: $(uname -s)" >&2; exit 1 ;;
esac

fetch "$WHISPER_MODEL_URL" "$MODELS/whisper/$WHISPER_MODEL_FILE" "$WHISPER_MODEL_SHA"
fetch "$EMB_URL" "$MODELS/diarization/$EMB_FILE" "$EMB_SHA"
if [ ! -f "$MODELS/diarization/sherpa-onnx-pyannote-segmentation-3-0/model.onnx" ]; then
  fetch "$SEG_URL" "$MODELS/diarization/seg.tar.bz2" "$SEG_SHA"
  tar -xjf "$MODELS/diarization/seg.tar.bz2" -C "$MODELS/diarization" && rm "$MODELS/diarization/seg.tar.bz2"
fi

cat <<OUT

Done. Add to the server environment (.env), then restart the web and worker processes:

WHISPER_BIN=$WHISPER_BIN
WHISPER_MODEL=$MODELS/whisper/$WHISPER_MODEL_FILE
SHERPA_SEGMENTATION_MODEL=$MODELS/diarization/sherpa-onnx-pyannote-segmentation-3-0/model.onnx
SHERPA_EMBEDDING_MODEL=$MODELS/diarization/$EMB_FILE
OUT
