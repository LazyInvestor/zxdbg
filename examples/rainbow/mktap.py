#!/usr/bin/env python3
"""Собрать .tap из бинарника примера: блок BASIC-загрузчика (LOAD ""CODE : RANDOMIZE USR <org>) и блок кода.
   mktap.py rainbow.bin rainbow.tap [org] [name]"""
import sys
from functools import reduce

bin_path, tap_path = sys.argv[1], sys.argv[2]
org = int(sys.argv[3], 0) if len(sys.argv) > 3 else 0x8000
name = (sys.argv[4] if len(sys.argv) > 4 else 'rainbow')[:10]
code = open(bin_path, 'rb').read()


def block(flag, payload):                       # блок TAP: длина, флаг, данные, КС — XOR флага и всех данных (ПЗУ: LD-BYTES)
    body = bytes([flag]) + payload
    return (len(body) + 1).to_bytes(2, 'little') + body + bytes([reduce(lambda a, b: a ^ b, body, 0)])


def header(typ, nm, length, p1, p2):            # заголовок: тип, имя (10), длина, параметры
    return bytes([typ]) + nm.ljust(10).encode('ascii')[:10] + length.to_bytes(2, 'little') + p1.to_bytes(2, 'little') + p2.to_bytes(2, 'little')


# BASIC: 1 LOAD ""CODE: RANDOMIZE USR org   (токены ПЗУ: LOAD=EF, ""=22 22, CODE=AF, :=3A, RANDOMIZE=F9, USR=C0)
# Число в тексте программы хранится как у редактора ПЗУ: цифры, затем маркер 0E и 5 байт значения
# (целое от 0 до 65535: 00, 00, младший байт, старший байт, 00). Без маркера ROM в USR берёт мусор.
text = bytes([0xEF, 0x22, 0x22, 0xAF, 0x3A, 0xF9, 0xC0]) + str(org).encode('ascii') + bytes([0x0E, 0x00, 0x00, org & 0xFF, org >> 8, 0x00, 0x0D])
basic = bytes([0x00, 0x01]) + len(text).to_bytes(2, 'little') + text            # строка 1: номер, длина, текст
tap = block(0x00, header(0x00, 'loader', len(basic), 1, 0)) + block(0xFF, basic) + block(0x00, header(0x03, name, len(code), org, org)) + block(0xFF, code)
open(tap_path, 'wb').write(tap)
print(f'{tap_path}: {len(tap)} байт, код {org:#06x}..{org + len(code):#06x}')
