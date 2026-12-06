#!/bin/bash
# Start OnNote on a Mac or Linux. The first run sets up a private Python environment
# inside this folder (a few minutes, 1 to 3 GB). Nothing is installed system-wide.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
READY=.venv/.onnote-ready
TOOLS="$PWD/.tools"

say() { printf '%s\n' "$*"; }

# Packages to install. The lock file holds the exact versions this app was tested
# with; it applies to Apple-silicon Macs on Python 3.11. Anything else resolves
# from requirements.txt (Intel Macs also need the last PyTorch built for them).
packages_for() {
  local pyver="$1"
  if [ "$(uname -s)" = "Darwin" ] && [ "$(uname -m)" = "arm64" ] && [ "$pyver" = "3.11" ] && [ -f requirements.lock ]; then
    echo "-r requirements.lock"
  elif [ "$(uname -s)" = "Darwin" ] && [ "$(uname -m)" = "x86_64" ]; then
    echo "-r requirements.txt torch==2.2.2 torchaudio==2.2.2 numpy<2"
  else
    echo "-r requirements.txt"
  fi
}

setup_with_python() {
  local py="$1" pyver
  pyver="$("$py" -c 'import sys; print("%d.%d" % sys.version_info[:2])')"
  say "Setting up OnNote with Python $pyver (first run only, a few minutes)…"
  rm -rf .venv
  "$py" -m venv .venv
  .venv/bin/python -m pip install --quiet --upgrade pip
  # shellcheck disable=SC2046
  .venv/bin/python -m pip install --quiet $(packages_for "$pyver") \
    || .venv/bin/python -m pip install --quiet -r requirements.txt
}

setup_with_uv() {
  say "No Python 3.10 to 3.12 was found on this computer."
  say "OnNote can download a private copy (about 30 MB, using the uv installer from astral.sh)."
  say "It goes into this folder only: $TOOLS"
  if [ -z "${ONNOTE_YES:-}" ]; then
    read -r -p "Download it now? [Y/n] " answer
    case "${answer:-y}" in [Yy]*) ;; *) say "Stopped. Install Python 3.11 from https://www.python.org/downloads/ and run this again."; exit 1 ;; esac
  fi
  mkdir -p "$TOOLS"
  local uv="$TOOLS/uv"
  [ -x "$uv" ] || uv="$TOOLS/bin/uv"
  if [ ! -x "$uv" ]; then
    # installs the single "uv" program into .tools and touches nothing else on this computer
    curl -LsSf https://astral.sh/uv/install.sh | env UV_UNMANAGED_INSTALL="$TOOLS" UV_NO_MODIFY_PATH=1 sh >/dev/null 2>&1 || true
    uv="$TOOLS/uv"; [ -x "$uv" ] || uv="$TOOLS/bin/uv"
    [ -x "$uv" ] || { say "The download failed. Check the internet connection, or install Python 3.11 from https://www.python.org/downloads/ and run this again."; exit 1; }
  fi
  export UV_PYTHON_INSTALL_DIR="$TOOLS/python"
  say "Setting up OnNote with a private Python 3.11 (first run only, a few minutes)…"
  rm -rf .venv
  "$uv" venv --quiet --python 3.11 --managed-python .venv
  # shellcheck disable=SC2046
  "$uv" pip install --quiet --python .venv/bin/python $(packages_for 3.11) \
    || "$uv" pip install --quiet --python .venv/bin/python -r requirements.txt
}

# (Re)build the environment when it is missing, unfinished, or broken by moving the folder.
if [ ! -f "$READY" ] || ! .venv/bin/python -c 'import sys' >/dev/null 2>&1; then
  PY=""
  if [ -z "${ONNOTE_FORCE_UV:-}" ]; then
    for candidate in python3.11 python3.12 python3.10; do
      if command -v "$candidate" >/dev/null 2>&1; then PY="$candidate"; break; fi
    done
  fi
  if [ -n "$PY" ]; then setup_with_python "$PY"; else setup_with_uv; fi
  .venv/bin/python -c 'import fastapi, uvicorn, torch, demucs, torchcrepe, imageio_ffmpeg, pedalboard' \
    || { say "The setup did not complete. Check the internet connection and run this again."; exit 1; }
  touch "$READY"
  say "Setup finished."
fi

[ -n "${ONNOTE_SETUP_ONLY:-}" ] && exit 0
exec .venv/bin/python -W ignore -m onnote "$@"
