#!/usr/bin/env sh
# Usage: ./start.sh [AccName1 AccName2 ...]  (commas also work)
cd "$(dirname "$0")" || exit 1

command -v node >/dev/null 2>&1 || { echo "Node.js (>=18) is not installed."; exit 1; }

[ -d node_modules ] || npm install || exit 1

if [ $# -gt 0 ]; then
  exec npm start -- "--only=$*"
else
  exec npm start
fi
