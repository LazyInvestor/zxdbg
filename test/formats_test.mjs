// Тест форматов: TAP/TZX (импульсы и лента), TRD/SCL (диски), POK, makeZ80 (round-trip),
// detectFormat. Запуск: node test/formats_test.mjs
import fs from 'node:fs';
import { Spectrum } from '../js/machine.js';
import { PAGE } from '../js/consts.js';
import zlib from 'node:zlib';
import { inflateRaw } from '../js/inflate.js';
import { SNA, ROM128, fixture, skip, libspectrumFile, recordingPzx } from './lib/res.mjs';
import {
  parseTAP, parseTZX, Tape, tapeFromTAP, tapeFromTZX, describeTapeBlocks,
  parseTRD, parseSCL, parsePOK, detectFormat, makeZ80, zxChar, tapeFromPZX, decodeRomBlocks,
} from '../js/formats.js';
import { listBlock } from '../js/basic.js';

let pass = 0, fail = 0;
const ok = (cond, name) => {
  if (cond) { pass++; console.log(`  ок  ${name}`); }
  else { fail++; console.error(`FAIL  ${name}`); }
};
const eq = (a, b, name) => ok(a === b, `${name} (${JSON.stringify(a)} ${a === b ? '==' : '!='} ${JSON.stringify(b)})`);
const bytesEq = (a, b, name) => {
  ok(a.length === b.length && a.every((v, i) => v === b[i]), name);
};

const ascii = s => [...s].map(c => c.charCodeAt(0));

// ---------- (a) TAP: сборка, разбор, импульсы ----------

function buildTAP() {
  const hdr = [0, 3, ...ascii('HELLO     '), 4, 0, 0x00, 0x80, 0x04, 0x80];  // Bytes "HELLO", 4 байта, 8000
  hdr.push(hdr.reduce((a, b) => a ^ b, 0));                                  // КС: XOR флага и данных = 0
  const dat = [0xFF, 0x21, 0x43, 0x65, 0x87];
  dat.push(dat.reduce((a, b) => a ^ b, 0));
  const blk = b => [b.length & 255, b.length >> 8, ...b];
  return { tap: new Uint8Array([...blk(hdr), ...blk(dat)]), hdr, dat };
}

console.log('(a) TAP');
const { tap, hdr, dat } = buildTAP();
const blocks = parseTAP(tap);
eq(blocks.length, 2, 'блоков в TAP');
const b0 = blocks[0], b1 = blocks[1];
eq(b0.type, 'header', 'тип блока 0');
eq(b0.name, 'HELLO', 'имя');
eq(b0.typeCode, 3, 'тип Program=3 (Bytes)');
eq(b0.length, 4, 'длина из заголовка');
eq(b0.start, 0x8000, 'старт');
eq(b0.param1, 0x8000, 'param1');
eq(b0.param2, 0x8004, 'param2');
ok(b0.parityOk, 'КС заголовка');
eq(b1.type, 'data', 'тип блока 1');
eq(b1.headerIndex, 0, 'связь данных с заголовком');
eq(b1.length, 4, 'длина данных');
bytesEq(b1.data, dat.slice(1, 5), 'байты данных');
ok(b1.parityOk, 'КС данных');

const tape = tapeFromTAP(tap);
const P = tape.pulses;
// в ленту идёт флаг+данные+КС: заголовок 19 байт, данные 6
// заголовок: 8071 пилот + 2 синхро + 19*8*2 бита + 1 терминатор + 1 пауза = 8379
// данные: 3223 + 2 + 6*8*2 + 2 = 3323; всего 11702
const HDR_PULSES = 8071 + 2 + 19 * 8 * 2 + 1 + 1;
const DAT_PULSES = 3223 + 2 + 6 * 8 * 2 + 1 + 1;
eq(P.length, HDR_PULSES + DAT_PULSES, 'всего импульсов');
eq(P[0], 2168, 'первый пилот 2168 T');
eq(P[8070], 2168, 'последний пилот 2168 T');
eq(P[8071], 667, 'sync1 667 T');
eq(P[8072], 735, 'sync2 735 T');
eq(P[8073], 855, 'бит 0 → 855 T');
eq(P[8074], 855, 'бит 0 → вторая половина 855 T');
eq(P[8073 + 16 + 12], 1710, 'биты 1 → 1710 T');             // седьмой бит второго байта (тип 3 = 0b11)
const hdrCrc = hdr[hdr.length - 1], datCrc = dat[dat.length - 1];
eq(P[HDR_PULSES - 2], (hdrCrc & 1) ? 855 : 427, 'терминатор заголовка (полутакт)');
eq(P[HDR_PULSES - 1], 3500000, 'пауза 1000 мс на уровне 0');
eq(P[HDR_PULSES], 2168, 'пилот блока данных');
eq(P[P.length - 2], (datCrc & 1) ? 855 : 427, 'терминатор данных');
eq(P[P.length - 1], 3500000, 'пауза данных');

// levelAt: проверяем переключения уровня
const startAt = i => { let t = 0; for (let k = 0; k < i; k++) t += P[k]; return t; };
tape.play();
eq(tape.levelAt(0), 0, 'уровень в начале 0');
eq(tape.levelAt(2167), 0, 'внутри первого импульса 0');
eq(tape.levelAt(2168), 1, 'граница импульса → 1');
eq(tape.levelAt(2168 + 2167), 1, 'внутри второго импульса 1');
eq(tape.levelAt(2168 * 2), 0, 'снова 0');
eq(tape.levelAt(startAt(8071)), 1, 'sync1 на нечётном месте → 1');
eq(tape.levelAt(startAt(HDR_PULSES - 1) + 100), 0, 'пауза держит уровень 0');
eq(tape.levelAt(startAt(HDR_PULSES)), 1, 'после паузы пилот данных');
eq(tape.levelAt(1e12), 0, 'за концом ленты 0');
ok(tape.done, 'done после конца');
ok(!tape.playing, 'playing сбросился');
// регресс: лента, запущенная при большом времени машины (t ≫ длины ленты), не должна «кончаться» сразу
const T0 = 1e9;                                  // ≈ 8 часов работы машины
tape.play();                                     // play после done → перемотка
eq(tape.levelAt(T0), 0, 'сдвиг: уровень в начале 0');
eq(tape.levelAt(T0 + 2168), 1, 'сдвиг: граница импульса → 1');
eq(tape.levelAt(T0 + 2168 * 2), 0, 'сдвиг: снова 0');
ok(tape.playing && !tape.done, 'сдвиг: лента играет, а не закончилась');
eq(tape.state().ms, 2168 * 2 / 3500, 'сдвиг: позиция считается от начала ленты, а не от времени включения');   // регресс: «1058 / 1053 с» после загрузки
const total = startAt(P.length);
eq(tape.levelAt(T0 + total - 10), tape.levelAt(T0 + total - 10), 'сдвиг: перед концом уровень определён');
ok(tape.playing && !tape.done, 'сдвиг: перед концом всё ещё играет');
eq(tape.levelAt(T0 + total + 1), 0, 'сдвиг: конец ленты → 0');
ok(tape.done && !tape.playing, 'сдвиг: done только на реальном конце');
tape.play();                                     // снова с начала, при ещё большем t (якорь — первый опрос)
eq(tape.levelAt(T0 + 5e9), 0, 'сдвиг 2: начало');
eq(tape.levelAt(T0 + 5e9 + 2168), 1, 'сдвиг 2: снова первый импульс с нового времени');
tape.rewind();                                   // перемотка при игре переустанавливает якорь
eq(tape.levelAt(T0 + 6e9), 0, 'rewind() при игре: начало');
eq(tape.levelAt(T0 + 6e9 + 2168), 1, 'rewind() при игре: якорь переустановлен');
tape.rewind();
tape.levelAt(T0 + 7e9);                          // якорь
tape.levelAt(T0 + 7e9 + startAt(P.length) + 1);  // вернуть состояние «конец ленты» для следующих проверок
ok(tape.done && !tape.playing && tape.pos === P.length, 'сдвиг: состояние «конец ленты» восстановлено');
eq(tape.pos, P.length, 'pos в конце');

tape.rewind();
ok(!tape.done, 'rewind: не done');
eq(tape.pos, 0, 'rewind: позиция 0');
tape.seekBlock(1);                                          // перемотка без запуска
eq(tape.pos, HDR_PULSES, 'seekBlock(1) → начало пилота данных');
ok(!tape.playing, 'seekBlock сохраняет паузу');
tape.startBlock(0);                                         // к заголовку + играем
eq(tape.pos, 0, 'startBlock(0) → 0');
ok(tape.playing, 'startBlock запускает');
const st = tape.state();
ok(st.playing && st.blocks === 2 && st.block === 0, 'state()');
ok(st.ms === 0, 'state().ms = 0');

const descr = describeTapeBlocks(tape);
ok(/#0 заголовок: Байты «HELLO», 4 байт, старт 0x8000/.test(descr[0]), `описание заголовка: ${descr[0]}`);
ok(/#1 данные: 4 байт/.test(descr[1]) && /КС ок/.test(descr[1]), `описание данных: ${descr[1]}`);

// ---------- (b) TZX: 0x10 + 0x11 turbo + 0x20 пауза ----------

console.log('(b) TZX');
const data4 = dat.slice(1, 5);
function tzxBlock(id, body) { return [id, ...body]; }
const b10 = tzxBlock(0x10, [0xE8, 0x03, dat.length & 255, dat.length >> 8, ...dat]);       // пауза 1000 мс
const turbo = { pilot: 2168, s1: 667, s2: 735, z: 855, o: 1710, n: 3223, bits: 8, pause: 1000 };
const b11 = tzxBlock(0x11, [
  turbo.pilot & 255, turbo.pilot >> 8, turbo.s1 & 255, turbo.s1 >> 8, turbo.s2 & 255, turbo.s2 >> 8,
  turbo.z & 255, turbo.z >> 8, turbo.o & 255, turbo.o >> 8, turbo.n & 255, turbo.n >> 8,
  turbo.bits, turbo.pause & 255, turbo.pause >> 8,
  dat.length & 255, (dat.length >> 8) & 255, dat.length >> 16, ...dat,
]);
const b20 = tzxBlock(0x20, [0xF4, 0x01]);                                                   // пауза 500 мс
const tzxU8 = new Uint8Array([...ascii('ZXTape!'), 0x1A, 1, 20, ...b10, ...b11, ...b20]);

const tzxB = parseTZX(tzxU8);
eq(tzxB.length, 3, 'блоков TZX');
eq(tzxB[0].id, 0x10, 'id 0x10');
eq(tzxB[1].id, 0x11, 'id 0x11');
eq(tzxB[2].id, 0x20, 'id 0x20');
eq(tzxB[2].pauseMs, 500, 'пауза 500 мс');
ok(tzxB.every(b => typeof b.text === 'string' && b.text.length > 0), 'текстовые описания блоков');
ok(tzxB[0].parityOk && tzxB[1].parityOk, 'КС блоков TZX');

const tzxTape = tapeFromTZX(tzxU8);
const Z = tzxTape.pulses;
const us = v => Math.round(v * 3.5);
// блок 0x10 (стандартные timings) обязан совпасть с блоком данных TAP один в один
const tapDat = Array.from(P.slice(HDR_PULSES, HDR_PULSES + DAT_PULSES));
const tzx10 = Array.from(Z.slice(0, DAT_PULSES));
bytesEq(tzx10, tapDat, 'TZX 0x10 == блок данных TAP (импульс в импульс)');
// turbo: пилот 2168µs → 7588 T, без терминатора
const off11 = DAT_PULSES;
eq(Z[off11], us(2168), 'turbo пилот 2168 мкс → 7588 T');
eq(Z[off11 + 3223], us(667), 'turbo sync1 667 мкс');
eq(Z[off11 + 3224], us(735), 'turbo sync2 735 мкс');
eq(Z[off11 + 3225], us(1710), 'turbo первый бит флага 0xFF → 1710 мкс');
eq(Z[off11 + 3225 + 96 - 2], us(1710), 'turbo последний бит 1 → 1710 мкс');
eq(Z.length, DAT_PULSES + (3223 + 2 + 96 + 1) + 1, 'всего импульсов TZX (турбо без терминатора)');
const pauseMs500 = Z[Z.length - 1];
eq(pauseMs500, 500 * 3500, 'блок 0x20 → пауза 500 мс на уровне 0');
eq(tzxTape.blocks.length, 3, '3 блока в ленте TZX');
eq(Math.round(tzxTape.blocks[2].ms), 500, 'ms паузы');
eq(Math.round(tzxTape.blocks[0].ms), Math.round(tzx10.reduce((a, b) => a + b, 0) / 3500), 'ms блока 0x10 по сумме импульсов');
ok(/пауза 500 мс/.test(tzxTape.blocks[2].text), 'текст паузы');
try { parseTZX(new Uint8Array([1, 2, 3])); ok(false, 'битый TZX должен бросить'); }
catch (e) { ok(/сигнатур/.test(e.message), `битый TZX: ${e.message}`); }

// ---------- (c) TRD ----------

console.log('(c) TRD');
const trd = new Uint8Array(655360);                         // 640K: 40 цилиндров × 2 стороны × 16 секторов
const wr = (o, arr) => trd.set(arr, o);
const entry = (name, type, p1, p2, nSec, sec, trk) => [
  ...ascii(name.padEnd(8).slice(0, 8)), type.charCodeAt(0),
  p1 & 255, p1 >> 8, p2 & 255, p2 >> 8, nSec, sec, trk,
];
wr(0, entry('0boot', 'B', 10, 5, 2, 10, 0));                // загрузочный BASIC, автостарт 10
wr(16, entry('code', 'C', 0x8000, 0x8000, 3, 12, 0));
wr(32, [0]);                                                // конец каталога
// системный сектор (дорожка 0, сектор 9 = смещение 2048) по fuse trdos.c
const I = 8 * 256;
wr(I + 245, ascii('DEMO64  '));
trd[I + 225] = 15; trd[I + 226] = 0; trd[I + 227] = 0x16;   // первый свободный сектор/дорожка, 80T DS
trd[I + 228] = 2;
trd[I + 229] = 2544 & 255; trd[I + 230] = 2544 >> 8;
trd[I + 231] = 0x10; trd[I + 244] = 0;
// данные: boot → сектор 10 дорожки 0 = смещение 10*256; code → сектор 12 = смещение 12*256 (секторы в каталоге с 0)
const bootData = new Uint8Array(512).map((_, i) => (i * 7 + 3) & 255);
const codeData = new Uint8Array(768).map((_, i) => (i * 13 + 11) & 255);
wr(10 * 256, bootData);
wr(12 * 256, codeData);

const disk = parseTRD(trd);
eq(disk.files.length, 2, 'файлов в TRD');
{ // v1.0.3: имена в наборе символов ZX Spectrum (было Latin-1)
  const t2 = trd.slice(); t2.set([0x41, 0x52, 0x90, 0x9F, 0xA4, 0x81, 0x20, 0x20], 16); t2.set([0x5E, 0x60, 0x7F, 0x20, 0x20, 0x20, 0x20, 0x20], I + 245);
  const dz = parseTRD(t2);
  eq(dz.files[1].name, 'AR █●{B}', 'имя файла TRD в наборе символов ZX');
  eq(dz.info.label, '↑£©', 'метка диска в наборе символов ZX');
  eq([0x00, 0x1F, 0x7F, 0xC0, 0x94, 0x80, 0x90 + 5, 0x90 + 12].map(zxChar).join('|'), '|?|©|{C0}|▝|{A}|▐|▀', 'zxChar: NUL, управление, ©, неизвестный код, блоки 2×2 (▝ ▐ ▀), UDG');
}
const f0 = disk.files[0], f1 = disk.files[1];
eq(f0.name, '0boot', 'имя 1');
eq(f0.type, 'B', 'тип B');
eq(f0.start, 10, 'старт-строка BASIC');
eq(f0.param2, 5, 'длина BASIC-части');
eq(f0.sectors, 2, 'секторов');
eq(f0.track, 0, 'дорожка');
eq(f0.sector, 10, 'сектор');
bytesEq(f0.data, bootData, 'данные boot');
eq(f1.name, 'code', 'имя 2');
eq(f1.type, 'C', 'тип C');
eq(f1.start, 0x8000, 'адрес кода');
eq(f1.length, 768, 'длина кода');
bytesEq(f1.data, codeData, 'данные code');
eq(disk.bootLine, 10, 'строка автостарта');
eq(disk.info.label, 'DEMO64', 'метка диска');
eq(disk.info.fileCount, 2, 'число файлов в инфо-секторе');
eq(disk.info.freeSectors, 2544, 'свободные сектора');
eq(disk.info.diskType, 0x16, 'тип диска 0x16');
eq(disk.info.id, 0x10, 'id TR-DOS');
eq(disk.info.firstFreeSector, 15, 'первый свободный сектор');
eq(disk.info.tracks, 80, 'дорожек');
eq(disk.info.sides, 2, 'сторон');
// обрезанный образ: только занятая часть диска (сектора 1-62), boot-файл цел
const trdShort = trd.slice(0, 13 * 256);          // только 13 секторов: данные code обрезаны
const dShort = parseTRD(trdShort);
eq(dShort.files.length, 2, 'файлов в обрезанном TRD');
ok(dShort.files[0].data.length === 512 && !dShort.files[0].truncated, 'boot-файл цел');
eq(dShort.files[1].truncated, true, 'code помечен как обрезанный');
ok(dShort.files[1].data.length < 768, 'данные code покороче');
eq(detectFormat('x.trd', trdShort), 'trd', 'обрезанный TRD по расширению');
eq(detectFormat('x.trd', trd), 'trd', 'полный TRD по расширению');
try { parseTRD(new Uint8Array(655360)); ok(false, 'пустой TRD должен бросить'); }
catch (e) { ok(/TR-DOS/.test(e.message), `пустой TRD: ${e.message}`); }

// ---------- (d) SCL ----------

console.log('(d) SCL');
const sclFiles = [
  { name: 'boot', type: 'B', p1: 10, p2: 5, n: 1 },
  { name: 'code', type: 'C', p1: 0x8000, p2: 0, n: 2 },
];
const sclData = [...new Uint8Array(256).map((_, i) => i & 255), ...new Uint8Array(512).map((_, i) => (255 - i) & 255)];
const sclArr = [...ascii('SINCLAIR'), sclFiles.length];
for (const f of sclFiles) sclArr.push(...ascii(f.name.padEnd(8).slice(0, 8)), f.type.charCodeAt(0),
  f.p1 & 255, f.p1 >> 8, f.p2 & 255, f.p2 >> 8, f.n);
sclArr.push(...sclData);
let sum = 0; for (const b of sclArr) sum = (sum + b) >>> 0;
sclArr.push(...[sum & 255, (sum >> 8) & 255, (sum >> 16) & 255, (sum >>> 24) & 255]);
const scl = new Uint8Array(sclArr);
const sclParsed = parseSCL(scl);
eq(sclParsed.files.length, 2, 'файлов в SCL');
eq(sclParsed.files[0].name, 'boot', 'имя 1');
eq(sclParsed.files[0].start, 10, 'старт');
eq(sclParsed.files[0].length, 256, 'длина 1');
eq(sclParsed.files[1].start, 0x8000, 'старт кода');
eq(sclParsed.files[1].length, 512, 'длина 2');
bytesEq(sclParsed.files[0].data, sclData.slice(0, 256), 'данные 1');
bytesEq(sclParsed.files[1].data, sclData.slice(256), 'данные 2');
ok(sclParsed.checksumOk, 'контрольная сумма SCL');
const scl2 = scl.slice(); scl2[100] ^= 0xFF;
ok(!parseSCL(scl2).checksumOk, 'битая КС обнаружена');
try { parseSCL(new Uint8Array(16)); ok(false, 'пустой SCL должен бросить'); }
catch (e) { ok(/SINCLAIR/.test(e.message), `пустой SCL: ${e.message}`); }

// ---------- (e) POK ----------

console.log('(e) POK');
const pokText = `; читы для теста
Name: Test Game
Z 32768,201
Y 32768,201
N 32770,0
M $9C40,255
; конец
Y 0x5000,0x2A
`;
const pok = parsePOK(pokText);
eq(pok.title, 'Test Game', 'название');
eq(pok.pokes.length, 5, 'поков');
eq(pok.pokes[0].addr, 32768, 'адрес 1');
eq(pok.pokes[0].val, 201, 'значение 1');
eq(pok.pokes[0].kind, 'Z', 'тип Z');
eq(pok.pokes[1].kind, 'Y', 'тип Y');
ok(pok.pokes[1].on, 'Y = вкл');
ok(!pok.pokes[2].on, 'N = выкл');
eq(pok.pokes[2].addr, 32770, 'адрес N');
eq(pok.pokes[3].addr, 0x9C40, 'адрес $hex');
eq(pok.pokes[3].val, 255, 'значение M');
eq(pok.pokes[4].addr, 0x5000, 'адрес 0xhex');
eq(pok.pokes[4].val, 0x2A, 'значение 0xhex');

// ---------- (f) makeZ80: round-trip через Spectrum.loadZ80 ----------

console.log('(f) makeZ80');
const sna = SNA(), snaPath = fixture('zxtest.sna');
ok(sna.length === 131103 && sna[49181] === 3, `снапшот фикстуры на месте: ${sna.length} байт, #7FFD=$${sna[49181].toString(16)}`);
const m = new Spectrum('s128', ROM128());
m.loadSNA(sna);
const c = m.cpu;
const regs = {
  A: c.a, F: c.f, B: c.b, C: c.c, D: c.d, E: c.e, H: c.h, L: c.l,
  A2: c.a2, F2: c.f2, B2: c.b2, C2: c.c2, D2: c.d2, E2: c.e2, H2: c.h2, L2: c.l2,
  IX: c.ix, IY: c.iy, SP: c.sp, PC: c.pc, I: c.i, R: c.r,
  IFF1: c.iff1, IFF2: c.iff2, IM: c.im,
  border: m.border, p7: m.port7ffd, p1ffd: 0,
};
const pages = [];
for (let i = 0; i < 8; i++) pages.push(m.mem.slice(i * PAGE, (i + 1) * PAGE));
const z80out = makeZ80({ regs, pages, port7ffd: m.port7ffd, mode: 2 });
ok(z80out instanceof Uint8Array, 'makeZ80 вернул Uint8Array');
const snap = Spectrum.loadZ80(z80out);
const rr = snap.regs;
for (const k of ['A', 'F', 'B', 'C', 'D', 'E', 'H', 'L', 'A2', 'F2', 'B2', 'C2', 'D2', 'E2', 'H2', 'L2',
  'IX', 'IY', 'SP', 'PC', 'I', 'R', 'IFF1', 'IFF2', 'IM', 'border', 'p7', 'p1ffd']) {
  eq(rr[k], regs[k], `reg ${k}`);
}
eq(snap.machine, 's128', 'машина 128K');
eq(snap.version, 3, 'версия v3');
const byBank = new Map(snap.pages.map(([pg, d]) => [pg, d]));
eq(snap.pages.length, 8, '8 страниц памяти');
for (let i = 0; i < 8; i++) {
  const d = byBank.get(i);
  ok(d && d.length === PAGE && d.every((v, k) => v === pages[i][k]), `банк ${i} совпал`);
}
// первый блок — RLE-сжатый и короче 16K (или 0xFFFF, если не сжался)
const dlen = z80out[86] | z80out[87] << 8;
ok(dlen === 0xffff || dlen < PAGE, `первый блок: длина ${dlen === 0xffff ? '0xFFFF (сырой)' : dlen + ' (RLE)'}`);
// 48K-вариант: постранично, как в Fuse (страницы 4,5,8 = $8000,$C000,$4000)
const flat = new Uint8Array(3 * PAGE);
flat.fill(7, 0, PAGE);
const z80_48 = makeZ80({ regs: { ...regs, PC: 0x5ac3 }, pages: flat });
const snap48 = Spectrum.loadZ80(z80_48);
eq(snap48.machine, 's48', 'машина 48K');
eq(snap48.pages.length, 3, '3 страницы 48K');
const b48 = new Map(snap48.pages.map(([pg, d]) => [pg, d]));
for (const [bank, seg] of [[5, 0], [2, PAGE], [0, 2 * PAGE]]) {
  const d = b48.get(bank);
  ok(d && d.length === PAGE && d.every((v, k) => v === flat[seg + k]), `48K банк ${bank} совпал`);
}
eq(snap48.regs.PC, 0x5ac3, 'PC 48K');

// ---------- (g) detectFormat ----------

console.log('(g) detectFormat');
eq(detectFormat('game.tap', tap), 'tap', 'TAP');
eq(detectFormat('game.tzx', tzxU8), 'tzx', 'TZX');
eq(detectFormat('', tzxU8), 'tzx', 'TZX по содержимому');
eq(detectFormat('disk.trd', trd), 'trd', 'TRD');
eq(detectFormat('disk.scl', scl), 'scl', 'SCL');
eq(detectFormat('', scl), 'scl', 'SCL по содержимому');
eq(detectFormat('chets.pok', new TextEncoder().encode(pokText)), 'pok', 'POK');
eq(detectFormat('snap.z80', z80out), 'z80', 'Z80');
eq(detectFormat('snap.sna', sna), 'sna', 'SNA');
eq(detectFormat('game.bin', new Uint8Array(100)), 'bin', 'BIN');
eq(detectFormat('game.rom', new Uint8Array(100)), 'rom', 'ROM');
const enc = s => new TextEncoder().encode(s);
eq(detectFormat('', enc('|label|L|24576|main|')), 'sld', 'SLD');
eq(detectFormat('', enc('c 24576 LD A,(HL)\nb 24576 loop\n')), 'ctl', 'ctl');
eq(detectFormat('', enc('start EQU 0x8000\nmain EQU 0x8010\n')), 'sym', 'SYM');
eq(detectFormat('', enc('  12  8000  3E 2F    LD A,2F\n')), 'lst', 'LST');
eq(detectFormat('rainbow.lst', enc(' 1    0000              ; комментарий\n 2    8000  3E 01     ld a,1\n')), 'lst', 'LST по расширению: листинг sjasmplus со строками-комментариями похож на skool');
eq(detectFormat('', enc('{"format":"zxdbg-annotations/1","items":[]}')), 'zxdbg', 'ZXDBG');
eq(detectFormat('', new Uint8Array([0x1f, 0x8b, 0, 0])), 'unknown', 'gzip → unknown');
eq(detectFormat('', new Uint8Array(64).fill(0x55)), 'unknown', 'мусор → unknown');

// ---------- (h) TZX: пустые блоки и служебные блоки 0x26/0x28; inflate: обрыв потока ----------
console.log('(h) TZX служебные, inflate');
const blk = (flag, d) => { const b = [flag, ...d]; const k = b.reduce((a, v) => a ^ v, 0); return [b.length + 1 & 255, (b.length + 1) >> 8, ...b, k]; };
const blk10 = dat => tzxBlock(0x10, [0xE8, 0x03, dat.length & 255, dat.length >> 8, ...dat]);
const wire = blk(255, [0xDE, 0xAD, 0xBE, 0xEF]).slice(2);
const tzxH = new Uint8Array([...ascii('ZXTape!'), 0x1A, 1, 20,
  ...tzxBlock(0x10, [0xE8, 0x03, 0, 0]),                 // пустой блок 0x10
  ...tzxBlock(0x11, [0x87, 0x08, 0x9B, 0x02, 0xDF, 0x02, 0x57, 0x03, 0xAE, 0x06, 0xE7, 0x0C, 8, 0xE8, 0x03, 1, 0, 0, 0xFF]),   // turbo из одного флага
  ...tzxBlock(0x26, [2, 0, 0, 0, 10, 0]),                // CALL: 2 вызова, смещения 0 и 10
  ...tzxBlock(0x28, [2, 0, 2, 0, 65, 66, 1, 0, 67]),     // SELECT: 2 пункта — «AB» и «C»
  ...blk10(wire)]);
const bh = parseTZX(tzxH);
eq(bh.length, 5, 'блоков TZX с пустыми и служебными');
ok(bh[0].id === 0x10 && bh[0].parityOk === false && bh[0].length === 0, 'пустой 0x10: без исключения, КС не сходится');
ok(bh[1].id === 0x11 && bh[1].parityOk === false && bh[1].length === 0, 'turbo из одного байта: без исключения');
ok(bh[2].id === 0x26 && bh[3].id === 0x28 && bh[4].id === 0x10 && bh[4].parityOk === true, 'служебные 0x26/0x28 прочитаны, за ними блок данных');
const tapeH = tapeFromTZX(tzxH);
ok(tapeH.blocks.length === 5 && tapeH.blocks[4].parityOk === true && tapeH.blocks[4].data.join() === '222,173,190,239', `лента из такого TZX: ${tapeH.blocks.length} блока, данные на месте`);
const desc = describeTapeBlocks(tapeH);
ok(/ОШИБКА КС/.test(desc[0]) && /КС ок/.test(desc[4]) && /блок TZX 0x26/.test(desc[2]), `описание: «${desc[0]}» / «${desc[2]}» / «${desc[4]}»`);
{ // inflate: сырой deflate из zlib и обрыв
  const raw = new Uint8Array(zlib.deflateRawSync(new Uint8Array([...Array(300)].map((_, i) => i & 255))));
  const up = inflateRaw(raw);
  ok(up.data.length === 300 && up.data.every((v, i) => v === (i & 255)) && up.consumed === raw.length, `inflateRaw: ${up.data.length} байт, использовано ${up.consumed} из ${raw.length}`);
  let cut = null; try { inflateRaw(raw.subarray(0, raw.length - 3)); } catch (e) { cut = e.message; }
  ok(/обрыв потока/.test(cut || ''), `обрыв потока: «${cut}»`);
}

// v1.0.2: регрессы ревью — кривые TZX/TAP и CSW
const zhdr = [0x5A, 0x58, 0x54, 0x61, 0x70, 0x65, 0x21, 0x1A, 1, 0x14];
const thr = (f, re) => { try { f(); return ''; } catch (e) { return re.test(e.message) ? e.message : 'не то: ' + e.message; } };
ok(/за пределы файла/.test(thr(() => tapeFromTZX(new Uint8Array([...zhdr, 0x12, 0xE8, 0x03, 1, 0, 0x23, 0x61, 0x8C])), /за пределы файла/)), 'TZX 0x23: переход за пределы файла — понятная ошибка, а не TypeError');
ok(/за пределы файла/.test(thr(() => tapeFromTZX(new Uint8Array([...zhdr, 0x12, 0xE8, 0x03, 1, 0, 0x23, 0x02, 0x80])), /за пределы файла/)), 'TZX 0x23: переход назад за начало файла');
ok(tapeFromTZX(new Uint8Array([...zhdr, 0x12, 0xE8, 0x03, 1, 0, 0x23, 0x01, 0x00])).pulses.length === 1, 'TZX 0x23: переход в конец файла');
{ const p = [...zhdr]; for (let i = 0; i < 2000; i++) p.push(0x12, 0xE8, 0x03, 0xFF, 0xFF); const t0 = Date.now();
  ok(/слишком длинная/.test(thr(() => tapeFromTZX(new Uint8Array(p)), /слишком длинная/)) && Date.now() - t0 < 2000, `TZX: 2000 тонов × 65535 импульсов (10 КБ) — «лента слишком длинная» за ${Date.now() - t0} мс`); }
{ const p = []; for (let i = 0; i < 100000; i++) p.push(2, 0, 0, 0); const t0 = Date.now();      // 400 КБ, ~84 млн импульсов
  ok(/слишком длинная/.test(thr(() => tapeFromTAP(new Uint8Array(p)), /слишком длинная/)) && Date.now() - t0 < 3000, `TAP: 100000 пустых блоков (400 КБ) — «лента слишком длинная» за ${Date.now() - t0} мс`); }
{ const csw = (rate, rle) => new Uint8Array([...zhdr, 0x18, 10 + rle.length, 0, 0, 0, 0, 0, ...rate, 1, rle.length, 0, 0, 0, ...rle]);
  ok(/частота/.test(thr(() => tapeFromTZX(csw([0, 0, 0], [5, 5])), /частота/)), 'TZX 0x18: нулевая частота CSW — ошибка');
  const t = tapeFromTZX(csw([0xFF, 0xFF, 0xFF], [0, 0x00, 0x00, 0x00, 0x80, 5]));      // rate $FFFFFF (scale ≈ 0.209), экранированная длина $80000000
  const exp = Math.round(0x80000000 * 3500000 / 16777215);
  ok(t.pulses.length === 2 && t.pulses[0] === exp, `TZX 0x18: экранированная длина ≥ 2^31 читается как беззнаковая (${t.pulses[0]}, ожидалось ${exp})`); }
// TR-DOS: смещение = дорожка × 16 + сектор, секторы считаются с 0 (до 1.1.3 читали на сектор раньше — проверено на настоящих образах)
{ const trd = new Uint8Array(655360); trd.set([...Buffer.from('TEST    ')], 0); trd[8] = 0x43; trd[13] = 1; trd[0x8e7] = 0x10;
  for (const [sec, trk, off] of [[0, 0, 0], [1, 0, 256], [15, 0, 15 * 256], [16, 0, 16 * 256], [0, 1, 16 * 256], [3, 28, 28 * 16 * 256 + 3 * 256], [200, 90, 90 * 16 * 256 + 16 * 256]]) {
    trd[14] = sec; trd[15] = trk;
    const dsk = parseTRD(trd), f = dsk.files[0];
    ok(dsk.files.length === 1 && f.offset === off && f.length === 256, `TRD: дорожка ${trk}, сектор ${sec} → смещение ${f && f.offset} (ожидалось ${off})`);
  } }
{ // загрузчик лежит в секторе 3 дорожки 1: данные файла — с этого сектора, и листинг читается
  const t = new Uint8Array(40 * 16 * 256); t.set([...Buffer.from('boot    ')], 0); t.set([0x42, 1, 0, 13, 0, 1, 3, 1], 8); t[0x8e7] = 0x10;
  t.set([0x00, 0x01, 0x08, 0x00, 0xEA, 0x3A, 0xF7, 0x22, 0x78, 0x22, 0x0D, 0x80], (16 + 3) * 256);
  const lb = listBlock(parseTRD(t).files[0].data, 0);
  ok(lb.lines.length === 1 && lb.lines[0].text === 'REM:RUN "x"' && lb.vars.length === 0, `TRD: BASIC-файл из сектора 3 → ${lb.lines.map(l => l.text).join(' | ')}`); }

// ---------- (i) PZX: PZXT/PAUS/PULS/DATA/BRWS; блок ROM → заголовок/данные; запись «как с кассеты»; импульсы как у TAP ----------
console.log('(i) PZX');
{
  const pb = (tag, d) => [...ascii(tag), d.length & 255, d.length >> 8 & 255, d.length >> 16 & 255, d.length >>> 24 & 255, ...d];
  const u16 = v => [v & 255, v >> 8 & 255], u32 = v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >>> 24 & 255];
  const puls = n => [...u16(0x8000 + n), ...u16(2168), ...u16(667), ...u16(735)];        // пилот из n импульсов + синхроимпульсы
  const data = (bytes, level = 0, tail = 945) => [...u32(bytes.length * 8 | (level ? 0x80000000 : 0)), ...u16(tail), 2, 2, ...u16(855), ...u16(855), ...u16(1710), ...u16(1710), ...bytes];
  const { tap: tapA, hdr, dat } = buildTAP();
  const tT = tapeFromTAP(tapA);
  const pilots = tT.blocks.map(b => { let n = 0; while (tT.pulses[b.startPulse + n] === 2168) n++; return n; });   // пилот заголовка и данных в TAP
  const half = w => (w[w.length - 1] & 1) ? 855 : 427;                                     // терминатор TAP: полумпульс последнего бита
  const rom = (wire, n, tail) => [...pb('PULS', puls(n)), ...pb('DATA', data(wire, (n + 2) & 1, tail))];
  const pzxU8 = new Uint8Array([...pb('PZXT', [1, 0, ...ascii('Created by zxdbg test')]),
    ...rom(hdr, pilots[0], half(hdr)), ...pb('PAUS', u32(3500000)), ...rom(dat, pilots[1], half(dat)), ...pb('PAUS', u32(3500000))]);   // hdr и dat — уже с флагом и КС
  const pz = tapeFromPZX(pzxU8);
  bytesEq(Array.from(pz.pulses), Array.from(tT.pulses), 'PZX → TAP: та же последовательность длительностей (пилот, синхро, биты, хвост, пауза 1 с)');
  ok(pz.blocks.length === 5 && pz.blocks[0].label === 'Created by zxdbg test' && pz.blocks[0].text === '«Created by zxdbg test»' && pz.blocks[0].startPulse === 0 && pz.blocks.slice(1).map(b => b.type).join() === 'header,pause,data,pause',
    `PZX: блоки ${pz.blocks.map(b => b.text).join(' | ')}`);
  ok(pz.blocks[1].name === 'HELLO' && pz.blocks[1].typeCode === 3 && pz.blocks[1].start === 0x8000 && pz.blocks[1].parityOk && pz.blocks[3].headerIndex === 1 && pz.blocks[3].parityOk && pz.blocks[3].length === 4,
    `PZX: блок ROM распознан — заголовок «${pz.blocks[1].name}» (${pz.blocks[1].length} байт, старт 0x${pz.blocks[1].start.toString(16)}), данные ${pz.blocks[3].length} байт, КС ок`);
  ok(pz.blocks[1].text === tT.blocks[0].text && pz.blocks[3].text === tT.blocks[1].text, `PZX: подписи блоков как у TAP: «${pz.blocks[1].text}»`);
  const dStart = pz.blocks[1].startPulse + pilots[0] + 2;
  ok(pz._levels[pz.blocks[1].startPulse] === 0 && pz._levels[dStart] === ((pilots[0] + 2) & 1) && pz._levels[pz.blocks[2].startPulse] === 0 && Math.abs(pz.blocks[2].pauseMs - 1000) < 1,
    `PZX: уровень PULS с 0, DATA — из бита 31 (${pz._levels[dStart]}), PAUS — 1000 мс на уровне 0`);
  ok(pz.meta.source === 'pzx' && pz.meta.version === '1.0' && pz.meta.info === 'Created by zxdbg test', `PZX: версия ${pz.meta.version}, описание «${pz.meta.info}»`);
  // хвост 945 (как пишет ZEsarUX) и пилот другого размера — блок всё равно ROM: байты те же
  const pz2 = tapeFromPZX(new Uint8Array([...pb('PZXT', [1, 0]), ...rom(dat, 8064, 945)]));
  ok(pz2.blocks.length === 1 && pz2.blocks[0].type === 'data' && Array.from(pz2.blocks[0].wire).join() === dat.join(), 'PZX: блок данных без заголовка перед ним — просто данные');
  // нестандартные биты (turbo: 1 кодируется разными импульсами) — PULS и DATA отдельно, байты декодированы
  const turbo = [...pb('PZXT', [1, 0]), ...pb('PULS', [0x8000 + 5 & 255, 0x80, 2168 & 255, 8, 667 & 255, 2, 735 & 255, 2]),
    ...pb('DATA', [16, 0, 0, 0x80, 945 & 255, 3, 2, 2, ...u16(855), ...u16(855), ...u16(1710), ...u16(427), 0xDE, 0xAD]), ...pb('BRWS', ascii('Turbo loader'))];
  const pt = tapeFromPZX(turbo);
  ok(pt.blocks.length === 3 && pt.blocks.map(b => b.type).join() === 'pulses,pure,group' && pt.blocks[1].data.join() === '222,173' && pt._levels[pt.blocks[1].startPulse] === 1 && pt.blocks[2].name === 'Turbo loader',
    `PZX: turbo — ${pt.blocks.map(b => b.type + (b.name ? ' «' + b.name + '»' : '')).join(', ')}, данные ${pt.blocks[1].data.length} байт, начальный уровень DATA из бита 31`);
  // длинный импульс: ровно $8000 — не счётчик, а старшее слово длительности; счётчик 3 → три импульса
  const pl = tapeFromPZX(new Uint8Array([...pb('PZXT', [1, 0]), ...pb('PULS', [0x00, 0x80, 0x88, 0x13, 0x03, 0x80, 0x05, 0x80, 0x07, 0x00, 0x00, 0x00]), ...pb('PAUS', [1, 0, 0, 0x80])]));
  ok(Array.from(pl.pulses).join() === `5000,${Array(3).fill(327687).join(',')},0,1` && pl._levels[5] === 1 && pl.blocks.map(b => b.type).join() === 'pulses,pause,pause,pause,pulses,pause' &&
    pl.blocks[1].pauseMs > 93 && pl.blocks[1].pauseMs < 94 && pl.blocks[5].pauseMs > 0 && pl.blocks[5].pauseMs < 0.001,
    `PZX: импульсы ${Array.from(pl.pulses).join(',')} (5000, 3 × 327687 — три паузы ${pl.blocks[1].pauseMs} мс, нулевой), PAUS бит 31 — уровень 1, ${pl.blocks[5].pauseMs} мс`);
  ok(/нет блока PZXT/.test(thr(() => tapeFromPZX(new Uint8Array(8)), /нет блока PZXT/)), 'PZX без PZXT → ошибка');
  const bad1 = [...pb('PZXT', [1, 0]), 80, 85, 76, 83, 8, 0, 0, 0, 1, 2];                       // PULS длиной 8, в файле 2 байта
  ok(/обрывается за концом файла/.test(thr(() => tapeFromPZX(new Uint8Array(bad1)), /обрывается за концом файла/)), 'PZX: блок обрывается → ошибка');
  ok(/оборванный блок PULS/.test(thr(() => tapeFromPZX(new Uint8Array([...pb('PZXT', [1, 0]), ...pb('PULS', [0x87, 0xFB, 0x78])])), /оборванный блок PULS/)), 'PZX: нечётный PULS → ошибка');
  ok(/оборванный заголовок блока/.test(thr(() => tapeFromPZX(new Uint8Array([...pzxU8, 1, 2, 3])), /оборванный заголовок блока/)), 'PZX: хвост в 3 байта → ошибка');
  ok(/короткий блок DATA/.test(thr(() => tapeFromPZX(new Uint8Array([...pb('PZXT', [1, 0]), ...pb('DATA', [8, 0, 0, 0, 0, 0])])), /короткий блок DATA/)), 'PZX: DATA без таблиц импульсов → ошибка');
  // заголовок PZXT: за версией строки через $00; STOP обрывает ленту (флаг «только 48K»); нулевой импульс в начале PULS меняет полярность
  const titled = tapeFromPZX(new Uint8Array([...pb('PZXT', [1, 0, ...ascii('Rainbow demo'), 0, ...ascii('zxdbg'), 0, 0]), ...pb('BRWS', [0])]));
  ok(titled.meta.info === 'Rainbow demo · zxdbg' && titled.blocks.length === 1 && titled.blocks[0].label === 'Rainbow demo · zxdbg', `PZXT: строки заголовка «${titled.meta.info}» — блок с подписью; пустой BRWS не создаёт блок`);
  const head = [...pb('PZXT', [1, 0]), ...rom(hdr, pilots[0], half(hdr))];
  const st = tapeFromPZX(new Uint8Array([...head, ...pb('STOP', [1, 0]), ...pb('PAUS', u32(1000)), ...rom(dat, pilots[1], half(dat))]));
  const noStop = tapeFromPZX(new Uint8Array(head));
  ok(st.meta.stopped === true && st.blocks.map(b => b.type).join() === 'header,stop' && st.blocks[1].text.includes('48K') && st.pulses.length === noStop.pulses.length,
    `STOP: ${st.blocks.map(b => b.type).join(',')}, последняя — «${st.blocks[st.blocks.length - 1].text}», импульсов ${st.pulses.length} (как без хвоста: ${noStop.pulses.length})`);
  const pol = tapeFromPZX(new Uint8Array([...pb('PZXT', [1, 0]), ...pb('PULS', [0, 0, 0x78, 0x08, 0x78, 0x08])]));
  ok(Array.from(pol.pulses).join() === '0,2168,2168' && Array.from(pol._levels).join() === '0,1,0', `нулевой импульс в начале PULS меняет полярность: уровни ${Array.from(pol._levels).join(',')}`);
  // запись «как с кассеты» (так пишет Fuse): только импульсы — пилот, синхроимпульсы, биты с джиттером, терминатор 945,
  // пауза одним длинным импульсом. Блоки штатного ПЗУ узнаются по форме сигнала; очень длинный импульс — пауза
  const stream = (wires, n = 64) => {                       // → длительности импульсов (без джиттера)
    const d = [0, 600000];
    for (const w of wires) {
      d.push(...Array(n).fill(2168), 667, 735);
      for (let i = 0; i < w.length * 8; i++) d.push(...((w[i >> 3] >> (7 - (i & 7))) & 1 ? [1710, 1710] : [855, 855]));
      d.push(945, 700000);
    }
    return d;
  };
  const dec = d => decodeRomBlocks(d).map(r => Array.from(r.wire).join());
  const s2 = stream([hdr, dat]);
  const r = decodeRomBlocks(s2);
  ok(r.length === 2 && r[0].wire.join() === hdr.join() && r[1].wire.join() === dat.join() && r[0].from === 2 && s2[r[0].from] === 2168 && s2[r[0].from - 1] === 600000 && s2[r[0].to] === 945 && s2[r[1].from - 1] === 700000,
    `запись: блоки ${r.map(x => x.wire.length + ' байт').join(', ')} — как в TAP; первый с импульса пилота, последний перед терминатором 945`);
  ok(dec(stream([[0xFF, 0, 0, 0, 0, 0xFF]])).join() === '255,0,0,0,0,255' && dec(stream([[0, 255, 255, 0]])).join() === '0,255,255,0',
    `запись: блок из одних нулей и блок, начинающийся с единиц: ${dec(stream([[0xFF, 0, 0, 0, 0, 0xFF]]))} / ${dec(stream([[0, 255, 255, 0]]))}`);
  const cut = stream([hdr]);
  ok(decodeRomBlocks(cut.slice(0, cut.length - 40)).length === 0, 'запись: блок без конца (нет контрольной суммы) не принимается');
  let seed = 3;
  const rnd = () => (seed = seed * 1103515245 + 12345 & 0x7FFFFFFF) >> 8 & 0x7FFF;
  const junk = [0, 600000, ...Array(200).fill(2168), 667, 735];
  for (let i = 0; i < 300; i++) { const t = rnd() & 1 ? 1710 : 855; junk.push(t, t); }
  ok(decodeRomBlocks(junk).length === 0, 'запись: пилот и случайные биты — блока нет (флаг и сумма не сошлись)');
  const shortPilot = [0, 600000, ...Array(15).fill(2168), 667, 735];
  for (let i = 0; i < 40; i++) shortPilot.push(855, 855);
  ok(decodeRomBlocks(shortPilot).length === 0, 'запись: «пилот» из 15 импульсов — не пилот');

  const recording = recordingPzx(tT), rec = tapeFromPZX(recording.u8);
  const sameBlock = (a, b) => a.type === b.type && a.name === b.name && a.length === b.length && a.typeCode === b.typeCode && a.start === b.start && a.param1 === b.param1 && a.param2 === b.param2 && a.flag === b.flag &&
    a.parityOk === b.parityOk && Array.from(a.wire).join() === Array.from(b.wire).join();
  const mine = rec.blocks.filter(b => b.type === 'header' || b.type === 'data');
  ok(rec.blocks.map(b => b.type).join() === 'pulses,pause,header,pulses,pause,data,pulses,pause' && mine.length === 2 && mine.every((b, i) => sameBlock(b, tT.blocks[i])) &&
    Array.from(rec.pulses.subarray(0, recording.pulses.length)).join() === recording.pulses.join() && rec.pulses.length === recording.pulses.length + 1, `запись PZX с джиттером: ${rec.blocks.map(b => b.type + (b.pauseMs ? ` (${b.pauseMs} мс)` : '')).join(', ')}; заголовок «${mine[0]?.name}», данные ${mine[1]?.length} байт — как из TAP`);

  // архивная информация TZX 0x32 — подпись блока: название и «тег: значение»
  { const str = t => [t.length, ...ascii(t)], items = [3, 0, ...str('Game'), 1, ...str('Pub'), 2, ...str('Joe')], n = items.length + 2;   // счётчик пунктов + пункты; длина блока — с двумя байтами длины
    const tz = tapeFromTZX(new Uint8Array([...zhdr, 0x32, n & 255, n >> 8, ...items]));
    ok(tz.blocks.length === 1 && tz.blocks[0].text === '«Game · издатель: Pub · автор: Joe»', `TZX 0x32: ${tz.blocks.map(b => b.text).join(' | ')}`); }
  // эталоны из тестов libspectrum: запись загрузки штатным ПЗУ (Fuse) и парный TAP, хвост 0 в DATA, строки PZXT
  const lp = libspectrumFile('fuse-rom-recording.pzx'), lt = libspectrumFile('fuse-rom-recording.tap');
  if (!lp || !lt) skip('эталоны libspectrum (fuse-rom-recording.pzx/.tap, zero-tail.pzx, pzx-archive-info-tags.pzx): нужен каталог тестов — аргумент или $ZXDBG_LIBSPECTRUM_TESTS');
  else {
    const load = f => new Uint8Array(fs.readFileSync(f));
    const fz = tapeFromPZX(load(lp)), ft = tapeFromTAP(load(lt)), fb = fz.blocks.filter(b => b.type === 'header' || b.type === 'data');
    ok(fb.length === 2 && fb.every((b, i) => sameBlock(b, ft.blocks[i])), `libspectrum fuse-rom-recording.pzx: ${fz.blocks.map(b => b.type).join(', ')}; заголовок «${fb[0]?.name}», данные ${fb[1]?.length} байт — как в .tap`);
    const zt = tapeFromPZX(load(libspectrumFile('zero-tail.pzx')));
    ok(Array.from(zt.pulses).join() === '855,855,0,200,200' && Array.from(zt._levels).join() === '1,0,0,1,0', `libspectrum zero-tail.pzx: импульсы ${Array.from(zt.pulses).join(',')}, уровни ${Array.from(zt._levels).join('')} (855 в, 855 н, 0 н, 200 в, 200 н)`);
    const ai = tapeFromPZX(load(libspectrumFile('pzx-archive-info-tags.pzx')));
    ok(ai.blocks[0]?.label === 'Test Game · Author: Joe Bloggs', `libspectrum pzx-archive-info-tags.pzx: «${ai.blocks[0]?.label}»`);
  }
  eq(detectFormat('', pzxU8), 'pzx', 'PZX по содержимому');
  eq(detectFormat('tape.pzx', pzxU8), 'pzx', 'PZX по расширению');
  eq(detectFormat('tape.pzx', new Uint8Array(64).fill(7)), 'unknown', '.pzx с мусором → unknown');
  const szxHdr = new Uint8Array([...ascii('ZXST'), 1, 5, 1, 0]);
  eq(detectFormat('', szxHdr), 'szx', 'SZX по содержимому');
  eq(detectFormat('snap.szx', szxHdr), 'szx', 'SZX по расширению');
  eq(detectFormat('snap.szx', new Uint8Array(64).fill(7)), 'unknown', '.szx с мусором → unknown');
  eq(detectFormat('x.tap', pzxU8), 'tap', 'имя .tap важнее содержимого');
}

console.log(`\nитог: ${pass} ок, ${fail} fail`);
process.exit(fail ? 1 : 0);
