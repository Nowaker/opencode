#!/bin/bash
set -eu
bun --version
printf 'fork script CI smoke passed\n' > "$OUT/smoke.txt"
