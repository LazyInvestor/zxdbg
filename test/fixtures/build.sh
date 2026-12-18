#!/usr/bin/env bash
# Собрать тестовую фикстуру zxdbg (нужен sjasmplus): zxtest.sna (128K), zxtest.sym, zxtest.lst.
# Собранные файлы лежат в репозитории — тесты работают и без sjasmplus; перезапускайте после правки zxtest.asm.
set -euo pipefail
cd "$(dirname "$0")"
sjasmplus zxtest.asm --sym=zxtest.sym --lst=zxtest.lst --msg=war
# sjasmplus сохраняет снимок с #7FFD = $13 (выбрано ПЗУ 1); фикстуре нужно $03 — ПЗУ 0, банк 3 в окне $C000.
# Байт #7FFD в SNA-128 лежит на смещении 49181 (27 заголовок + 48K + 2 PC).
python3 - <<'EOF'
p = 'zxtest.sna'
d = bytearray(open(p, 'rb').read())
assert len(d) == 131103 and d[49181] == 0x13, (len(d), hex(d[49181]))
d[49181] = 0x03
open(p, 'wb').write(d)
EOF
ls -la zxtest.sna zxtest.sym zxtest.lst
