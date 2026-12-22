#!/usr/bin/env bash
# 7.8 GP-2: one-command install on a fresh Ubuntu server:  sudo deploy/install.sh
# Safe to run again: an existing .env is kept, and an installed server is left alone.
set -euo pipefail
exec "$(cd "$(dirname "$0")" && pwd)/polarein" install "$@"
