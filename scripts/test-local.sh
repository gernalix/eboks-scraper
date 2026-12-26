#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
python3 -B -m unittest discover -s tests -q
node tests/test_keepalive.js
node tests/test_session_prompt.js
node tests/test_minsp.js
node -e 'const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor; new AsyncFunction("settings", require("node:fs").readFileSync("scripts/scan_mailbox.js", "utf8"));'
