#!/bin/bash
set -e
cd "$(dirname "$0")"
echo "== manifest.json =="
python3 -m json.tool manifest.json > /dev/null && echo "OK"
for f in background.js dlna.js popup.js; do
  echo "== $f =="
  node --check "$f" && echo "OK"
done
echo "全部检查完成。"
