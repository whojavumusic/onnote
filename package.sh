#!/bin/bash
# Build dist/OnNote-<version>.zip: one download for Mac, Windows and Linux.
# (No Python environment, no songs, no settings: those are created on the computer it runs on.)
set -euo pipefail
cd "$(dirname "$0")"
VERSION="$(sed -n 's/^__version__ = "\(.*\)"/\1/p' onnote/__init__.py)"
STAGE="$(mktemp -d)/OnNote"
mkdir -p "$STAGE" dist
rsync -a --exclude '__pycache__' --exclude '*.pyc' onnote "$STAGE/"
cp requirements.txt requirements.lock run.sh run.ps1 OnNote.command OnNote.bat README.md LICENSE "$STAGE/"
chmod +x "$STAGE/run.sh" "$STAGE/OnNote.command"
OUT="dist/OnNote-$VERSION.zip"
rm -f "$OUT"
(cd "$(dirname "$STAGE")" && /usr/bin/zip -qry -X - OnNote) > "$OUT"
rm -rf "$(dirname "$STAGE")"
echo "$OUT  ($(du -h "$OUT" | cut -f1), $(unzip -l "$OUT" | tail -1 | awk '{print $2}') files)"
