#!/usr/bin/env bash
# Собрать пример: sjasmplus → .bin/.tap/.sym/.lst, из .bin — снимок .sna (запускается без ПЗУ и ленты).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
sjasmplus rainbow.asm --raw=build/rainbow.bin --sym=build/rainbow.sym --lst=build/rainbow.lst --msg=war
python3 mktap.py build/rainbow.bin build/rainbow.tap 0x8000
python3 mksna.py build/rainbow.bin build/rainbow.sna 0x8000 0x8000
ls -la build
