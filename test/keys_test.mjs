// Клавиатура ZX Spectrum: матрица, легенды клавиш и то, что печатает каждое сочетание. Легенды сняты с ПЗУ 48K; здесь
// каждая сверяется с машиной на настоящем ПЗУ (если найдено): набираем последовательность и читаем строку ввода (E-LINE).
// Регрессы: знаки физической клавиатуры «(», «)», «£» уходили как SS+9, SS+0, SS+3 (то есть «)», «_», «#»).
//   node test/keys_test.mjs
import fs from 'node:fs';
import { ZX_ROWS, ZX_KEYS, LEGENDS, legendText, keySeq, blockQuads, zxMatrix, CS, SS, SPACE, ENTER, physToZX } from '../js/keys.js';
import { zxChar } from '../js/formats.js';
import { Spectrum } from '../js/machine.js';
import { REAL_ROM_PATH, skip } from './lib/res.mjs';

let ok = 0, bad = 0;
const check = (c, msg) => { if (c) ok++; else { bad++; console.log('  FAIL', msg); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const bytes = v => v === null ? [] : Array.isArray(v) ? v : [v];
const hx = a => a.map(b => '$' + b.toString(16).padStart(2, '0')).join(' ');

// ---------- матрица и раскладка ----------
const ids = ZX_ROWS.flat();
check(ZX_ROWS.length === 4 && ZX_ROWS.every(r => r.length === 10), 'четыре ряда по десять клавиш');
check(ids.length === 40 && new Set(ids).size === 40, '40 разных клавиш');
check(new Set(ids.map(id => ZX_KEYS[id].join(','))).size === 40, 'каждая клавиша — своя клетка матрицы');
check(ids.every(id => ZX_KEYS[id][0] >= 0 && ZX_KEYS[id][0] < 8 && ZX_KEYS[id][1] >= 0 && ZX_KEYS[id][1] < 5), 'матрица 8 × 5');
check(same(ZX_KEYS.CS, CS) && same(ZX_KEYS.SS, SS) && same(ZX_KEYS.SPACE, SPACE) && same(ZX_KEYS.ENTER, ENTER), 'CS, SS, Space, Enter на своих местах');
check(ZX_KEYS.Z[0] === 0 && ZX_KEYS.Z[1] === 1 && ZX_KEYS.V[1] === 4 && ZX_KEYS.Q[0] === 2 && ZX_KEYS.ENTER[0] === 6 && ZX_KEYS.SPACE[0] === 7 && ZX_KEYS.SS[1] === 1 && ZX_KEYS['1'][0] === 3 && ZX_KEYS['0'][0] === 4 && ZX_KEYS['0'][1] === 0,
  'ряды и биты как на схеме клавиатуры');

// ---------- легенды ----------
for (const id of ids) {
  const l = LEGENDS[id];
  check(!!l, `легенды для ${id}`);
  if (!l) continue;
  if (/^[A-Z]$/.test(id)) {
    check(/^[A-Z ]+\$?$/.test(legendText(l.k)), `${id}: ключевое слово K-режима «${legendText(l.k)}»`);
    check(legendText(l.ss) !== '' && !/[{}]/.test(legendText(l.ss)), `${id}: Symbol Shift «${legendText(l.ss)}»`);
    check(legendText(l.e) !== '' && !/[{}?]/.test(legendText(l.e)), `${id}: E-режим «${legendText(l.e)}»`);
    check(legendText(l.cs) === id, `${id}: Caps Shift — заглавная «${legendText(l.cs)}»`);
  } else if (/^\d$/.test(id)) {
    check(legendText(l.k) === id, `${id}: цифра`);
    check(l.ss !== null && !!l.csName && (l.paper !== undefined) && !!l.tok128, `${id}: подписи вокруг цифры`);
    check(/^PAPER \d$|^BRIGHT [01]$/.test(legendText(l.e)) && /^INK \d$|^FLASH [01]$/.test(legendText(l.ecs)), `${id}: E-режим «${legendText(l.e)}», с Caps Shift «${legendText(l.ecs)}»`);
  }
}
const known = { Q: ['PLOT', '<=', 'SIN'], A: ['NEW', 'STOP', 'READ'], H: ['GO SUB', '↑', 'SQR'], M: ['PAUSE', '.', 'PI'], X: ['CLEAR', '£', 'EXP'], P: ['PRINT', '"', 'TAB'], R: ['RUN', '<', 'INT'] };
for (const [id, [k, ss, e]] of Object.entries(known)) check(legendText(LEGENDS[id].k) === k && legendText(LEGENDS[id].ss) === ss && legendText(LEGENDS[id].e) === e, `${id}: ${k} / ${ss} / ${e}`);
const ssDigits = ZX_ROWS[0].map(d => legendText(LEGENDS[d].ss)).join(' ');
check(ssDigits === '! @ # $ % & \' ( ) _' && LEGENDS['2'].ss === 0x40 && LEGENDS['3'].ss === 0x23, `Symbol Shift + цифры: «${ssDigits}»`);
check(LEGENDS['1'].csName === 'EDIT' && LEGENDS['2'].csName === 'CAPS LOCK' && LEGENDS['5'].csName === '←' && LEGENDS['8'].csName === '→' && LEGENDS['9'].csName === 'GRAPHICS' && LEGENDS['0'].csName === 'DELETE' && LEGENDS['3'].csName === 'TRUE VIDEO' && LEGENDS['4'].csName === 'INV. VIDEO', 'функции над цифрами');
check(ZX_ROWS[0].map(d => LEGENDS[d].paper ?? '-').join(' ') === 'BLUE RED MAGENTA GREEN CYAN YELLOW WHITE - - BLACK', 'цвета над цифрами');
check(ZX_ROWS[0].map(d => LEGENDS[d].tok128).join(' ') === 'DEF FN FN LINE OPEN # CLOSE # MOVE ERASE POINT CAT FORMAT', 'слова 128K BASIC под цифрами');

// ---------- последовательности ----------
check(same(keySeq('Q'), [[ZX_KEYS.Q]]) && same(keySeq('Q', 'ss'), [[SS, ZX_KEYS.Q]]) && same(keySeq('Q', 'cs'), [[CS, ZX_KEYS.Q]]), 'клавиша, с SS, с CS');
check(same(keySeq('Q', 'e'), [[CS, SS], [ZX_KEYS.Q]]) && same(keySeq('Q', 'ecs'), [[CS, SS], [CS, ZX_KEYS.Q]]), 'E-режим: сначала Caps Shift + Symbol Shift, отпустить, затем клавиша');
check(same(keySeq('3', 'g'), [[CS, ZX_KEYS['9']], [ZX_KEYS['3']], [CS, ZX_KEYS['9']]]) && same(keySeq('3', 'gs'), [[CS, ZX_KEYS['9']], [SS, ZX_KEYS['3']], [CS, ZX_KEYS['9']]]), 'графика: Caps Shift + 9, отпустить, клавиша, затем Caps Shift + 9 — выйти из режима графики');
check(same(keySeq('SPACE'), [[SPACE]]) && same(keySeq('SPACE', 'brk'), [[CS, SPACE]]) && same(keySeq('ENTER'), [[ENTER]]) && same(keySeq('CS'), [[CS]]) && same(keySeq('SS'), [[SS]]), 'Space, BREAK, Enter, CS, SS');

// ---------- блоки ----------
// $81 — верхний правый, $82 — верхний левый, $83 — верхняя половина, $84 — нижний правый, $85 — правая половина,
// $86 — верхний левый + нижний правый, $87 — всё, кроме нижнего левого, $80 — пустой, $8F — полный
const q = c => blockQuads(c).map(x => x ? 1 : 0).join('');
check(q(0x80) === '0000' && q(0x8F) === '1111', 'пустой и полный блок');
check(q(0x81) === '0100' && q(0x82) === '1000' && q(0x83) === '1100' && q(0x84) === '0001' && q(0x85) === '0101' && q(0x86) === '1001' && q(0x87) === '1101', `квадраты блоков $81–$87: ${q(0x81)} ${q(0x82)} ${q(0x83)} ${q(0x84)} ${q(0x85)} ${q(0x86)} ${q(0x87)}`);
check(ZX_ROWS[0].map(d => String(LEGENDS[d].g)).join(',') === '129,130,131,132,133,134,135,128,null,null' && LEGENDS['3'].gS === 0x8C && LEGENDS['8'].gS === 0x8F && LEGENDS.A.g === 0x90 && LEGENDS.U.g === 0xA4 && LEGENDS.Z.g === 0xA9, 'графика: цифры 1–7 → $81–$87, 8 → $80, 0 и 9 ничего (с SS — инверсия); буквы → $90–$A9');

// ---------- физическая клавиатура ----------
const key = (code, k) => physToZX({ code, key: k });
const expect = (combo, ...keys) => same(combo, keys.map(k => ZX_KEYS[k]));
check(expect(key('KeyQ', 'q'), 'CS', 'Q') && expect(physToZX({ code: 'KeyQ', key: 'Q', shiftKey: true }), 'Q'), 'буква — Caps Shift + Q (строчная в любом режиме), Shift+буква — ключевое слово');
check(expect(key('Digit7', '7'), '7') && expect(key('ShiftLeft', 'Shift'), 'CS') && expect(key('AltLeft', 'Alt'), 'SS') && expect(key('Space', ' '), 'SPACE') && expect(key('Enter', 'Enter'), 'ENTER'), 'цифра, Shift, Alt, Space, Enter');
check(expect(key('Backspace', 'Backspace'), 'CS', '0') && expect(key('Escape', 'Escape'), 'CS', 'SPACE'), 'Backspace = DELETE, Esc = BREAK');
check(expect(key('ArrowLeft', 'ArrowLeft'), 'CS', '5') && expect(key('ArrowDown', 'ArrowDown'), 'CS', '6') && expect(key('ArrowUp', 'ArrowUp'), 'CS', '7') && expect(key('ArrowRight', 'ArrowRight'), 'CS', '8'), 'стрелки = Caps Shift + 5–8');
const punct = { '"': 'P', ':': 'Z', ';': 'O', ',': 'N', '.': 'M', '/': 'V', '(': '8', ')': '9', '-': 'J', '+': 'K', '*': 'B', '=': 'L', '<': 'R', '>': 'T', '?': 'C', '£': 'X', '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '&': '6', "'": '7', '_': '0' };
const noKey = ['`', '~', '[', ']', '{', '}', '\\', '|', '^'];
for (const [ch, z] of Object.entries(punct)) check(expect(key('', ch), 'SS', z), `«${ch}» = Symbol Shift + ${z}`);
check(noKey.every(ch => key('', ch) === null), 'знаков, которых на клавиатуре ZX нет, машина не получает');
check(zxChar(0x40) === '@' && zxChar(0x23) === '#' && zxChar(0x60) === '£' && zxChar(0x5E) === '↑' && zxChar(0x7F) === '©', 'набор ZX: $40 — @, $23 — #, $60 — £');

// ---------- матрица машины: что нажато сейчас (ui/zxkeys.js) ----------
const mat = pressed => zxMatrix(pressed).map(b => (b & 31).toString(2).padStart(5, '0')).join(' ');   // ряды через пробел; в ряду биты 4…0, 0 — нажата
check(same(zxMatrix([]), [255, 255, 255, 255, 255, 255, 255, 255]) && mat([['vk:u1', [ZX_KEYS.Q]]]) === '11111 11111 11110 11111 11111 11111 11111 11111' && mat([['vk:u2', [SS, ZX_KEYS.P]], ['vk:latch:CS', [CS]]]) === '11110 11111 11111 11111 11111 11110 11111 11101', 'экранные кнопки: ничего, Q, SS + P с защёлкнутым Caps Shift');
check(mat([['k:ShiftLeft', [CS]]]) === '11110 11111 11111 11111 11111 11111 11111 11111' && mat([['k:ShiftLeft', [CS]], ['k:ArrowUp', [CS, ZX_KEYS['7']]]]) === '11110 11111 11111 11111 10111 11111 11111 11111', 'физический Shift один и со стрелкой — Caps Shift уходит машине');
check(mat([['k:ShiftLeft', [CS]], ['k:Equal', [SS, ZX_KEYS.L]]]) === '11111 11111 11111 11111 11111 11111 11101 11101', 'Shift + «=» — только SS + L: Caps Shift не подмешивается, иначе Caps + SS включил бы E-режим и знак потерялся');

// ---------- сквозная: ПЗУ 48K ----------
const romPath = REAL_ROM_PATH[48];
if (!romPath) skip('сквозная часть: ПЗУ 48K не найдено (rom/48.rom)');
else {
  const rom = new Uint8Array(fs.readFileSync(romPath));
  const run = (s, n) => { for (let i = 0; i < n; i++) s.runFrame(); };
  const rd = (s, a) => s.cpu.bus.rd(a);
  const tap = (s, rows, hold = 4, gap = 8) => { const save = s.keys.slice(); for (const [r, b] of rows) s.keys[r] &= ~(1 << b) & 255; run(s, hold); s.keys.set(save); run(s, gap); };
  const typed = s => { const e = rd(s, 0x5C59) | rd(s, 0x5C5A) << 8, o = []; for (let i = 0; i < 40 && rd(s, e + i) !== 0x0D; i++) o.push(rd(s, e + i)); return o; };
  // свежая машина, курсор K; pre — что набрать перед проверяемой последовательностью (возвращает, что добавила сама последовательность)
  const trySeq = (seq, pre = []) => {
    const s = new Spectrum('s48', null); s.setRomImage('48', rom); s.reset(true); s.autoRender = false; run(s, 150);
    for (const st of pre) tap(s, st);
    const before = typed(s).length; for (const st of seq) tap(s, st); return typed(s).slice(before);
  };
  const LMODE = [[ZX_KEYS.P], [SPACE]];                                             // PRINT и пробел → курсор L
  let fails = 0; const first = [];
  const cmp = (id, layer, want, pre) => {
    const got = trySeq(keySeq(id, layer), pre);
    if (!same(got, bytes(want))) { fails++; if (first.length < 10) first.push(`${id} ${layer}: ${hx(got) || 'ничего'} ≠ ${hx(bytes(want)) || 'ничего'}`); }
  };
  for (const id of ids) {
    for (const layer of ['k', 'ss', 'e', 'ecs', 'g', 'gs']) { const want = LEGENDS[id][layer]; if (want !== undefined) cmp(id, layer, want); }
    if (/^[A-Z]$/.test(id)) cmp(id, 'cs', LEGENDS[id].cs, LMODE);                     // заглавная — в режиме L (в K Caps Shift не меняет ключевое слово)
    else if (LEGENDS[id].cs !== undefined) cmp(id, 'cs', LEGENDS[id].cs);
  }
  check(fails === 0, `легенды против ПЗУ 48K: ${fails} расхождений${first.length ? '\n    ' + first.join('\n    ') : ''}`);
  // в режиме L Caps Shift + буква — та же заглавная, без Caps — строчная; в K режиме Caps Shift + буква — то же ключевое слово
  check(same(trySeq(keySeq('Q', 'cs'), LMODE), [0x51]) && same(trySeq(keySeq('Q'), LMODE), [0x71]) && same(trySeq(keySeq('Q', 'cs')), bytes(LEGENDS.Q.k)), 'режимы: K — ключевое слово (с Caps Shift тоже), L — строчная, L + Caps Shift — заглавная');
  // знак физической клавиатуры: SS+клавиша печатает тот же знак
  let pf = 0; const pfirst = [];
  for (const ch of Object.keys(punct)) {
    const got = trySeq([physToZX({ code: '', key: ch })]);
    if (got.length !== 1 || zxChar(got[0]) !== ch) { pf++; if (pfirst.length < 6) pfirst.push(`«${ch}» → ${hx(got)}`); }
  }
  check(pf === 0, `знаки физической клавиатуры на ПЗУ: ${pf} расхождений${pfirst.length ? '\n    ' + pfirst.join('\n    ') : ''}`);
  // после знака графики режим выключен: следующая буква — снова ключевое слово
  check(same(trySeq([...keySeq('1', 'g'), [ZX_KEYS.P]]), [0x81, 0x70]), 'графика: после блока режим графики выключен — P даёт букву p, а не знак графики $9F');
  // графика на экране: квадраты блока такие, как в blockQuads
  const qf = [];
  for (const d of ['1', '2', '3', '4', '5', '6', '7', '8']) {
    const s = new Spectrum('s48', null); s.setRomImage('48', rom); s.reset(true); s.autoRender = false; run(s, 150); for (const st of keySeq(d, 'g')) tap(s, st);
    const filled = [0, 0, 0, 0];
    for (let r = 0; r < 8; r++) { const b = rd(s, 0x4000 | (2 << 11) | (r << 8) | (7 << 5)); for (let k = 0; k < 8; k++) if (b & (0x80 >> k)) filled[(r < 4 ? 0 : 2) + (k < 4 ? 0 : 1)]++; }
    const got = filled.map(n => n === 16 ? 1 : 0).join('');
    if (got !== q(LEGENDS[d].g)) qf.push(`${d}: ${got} ≠ ${q(LEGENDS[d].g)}`);
  }
  check(qf.length === 0, `графика (Caps Shift + 9, затем цифра): квадраты на экране${qf.length ? ' — ' + qf.join(', ') : ''}`);
}
console.log(`keys: ${ok} ok, ${bad} bad`);
process.exit(bad ? 1 : 0);
