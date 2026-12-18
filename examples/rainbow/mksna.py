#!/usr/bin/env python3
"""Собрать 48K-снимок .sna из бинарника примера: программа лежит по своему ORG.
   mksna.py rainbow.bin rainbow.sna [org] [entry]
Формат .sna (48K): I, альтернативные и основные регистры (9 пар), IFF, R, AF, SP, IM, бордюр — 27 байт,
   затем 48K памяти. PC в файле нет: он лежит на стеке (выполнение продолжается инструкцией RET)."""
import struct, sys

bin_path, sna_path = sys.argv[1], sys.argv[2]
org = int(sys.argv[3], 0) if len(sys.argv) > 3 else 0x8000
entry = int(sys.argv[4], 0) if len(sys.argv) > 4 else org
code = open(bin_path, 'rb').read()
mem = bytearray(0xC000)                      # 48K: $4000..$FFFF (область ПЗУ в снимок не входит)
mem[org - 0x4000: org - 0x4000 + len(code)] = code
I, HL_, DE_, BC_, AF_, HL, DE, BC, IY, IX = 0x3F, 0, 0, 0, 0, 0, 0, 0, 0x5C3A, 0
IFF, R, AF, SP, IM, BORDER = 0b100, 0, 0, 0xFF40, 1, 0   # IFF1=1, IM 1 — как после RANDOMIZE USR; бордюр чёрный
SP -= 2                                      # PC на стеке: RET в начале выполнения снимка
mem[SP - 0x4000] = entry & 0xFF
mem[SP + 1 - 0x4000] = entry >> 8
hdr = struct.pack('<B9HBB2HBB', I, HL_, DE_, BC_, AF_, HL, DE, BC, IY, IX, IFF, R, AF, SP, IM, BORDER)
assert len(hdr) == 27
open(sna_path, 'wb').write(hdr + mem)
print(f'{sna_path}: {len(hdr) + len(mem)} байт, код {org:#06x}..{org + len(code):#06x}, PC={entry:#06x} (на стеке, SP={SP:#06x})')
