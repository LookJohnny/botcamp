#!/usr/bin/env bash
# The caller provides the region environment (systemd EnvironmentFile or exported variables).
set -eu
umask 077
exec python3 -I "$(dirname "$0")/backup.py" "$@"
