#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
python3 -B -m unittest discover -s tests -q
node tests/test_keepalive.js
