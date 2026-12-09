#!/usr/bin/env bash
# Serve the Chunk Operation Multiplier Visualizer.
# Usage: ./start-server.sh [port]

set -euo pipefail

cd "$(dirname "$0")/web"

PORT="${1:-8765}"

if command -v python3 >/dev/null 2>&1; then
  PYTHON=python3
elif command -v python >/dev/null 2>&1; then
  PYTHON=python
else
  echo "Python 3 is required (python3 or python)." >&2
  exit 1
fi

echo "Serving $(pwd) at http://127.0.0.1:${PORT}/"
exec "$PYTHON" -m http.server "$PORT"
