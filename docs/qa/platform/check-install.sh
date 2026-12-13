#!/usr/bin/env bash
# Keep the Linux, WSL2 and macOS portable scenarios identical.
set -euo pipefail
qa="$(cd "$(dirname "$0")" && pwd)"
python3 -B "$qa/upgrade.py" "${1:?Supply original release directory}" --fresh
for old in 1.7.0 1.7.3; do
  python3 -B "$qa/upgrade.py" "$1" --from-version "$old" --legacy-dir "${2:-out/v55-pilot}"
done
