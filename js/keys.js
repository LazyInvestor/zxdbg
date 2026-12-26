// Клавиатура ZX Spectrum: матрица 8 рядов × 5 бит, настоящие легенды клавиш и то, что печатает каждое сочетание.
// Без DOM: отсюда берут экранная клавиатура (ui/views/kbd.js), клавиши машины (ui/zxkeys.js) и тест на настоящем ПЗУ (test/keys_test.mjs).
//
// Что печатает каждая клавиша, снято с ПЗУ 48K в эмуляторе и сверено с ZEsarUX 13.0 (набор на клавиатуре, чтение строки
// ввода E-LINE). Режимы ввода ПЗУ:
//   K          — курсор K: буква даёт ключевое слово (токен $A5–$FF), цифра — цифру;
//   SS         — Symbol Shift: цифры дают ! " £ $ % & ' ( ) _, буквы — знаки и слова (Q «<=», Y AND, H «↑» …);
//   CS         — Caps Shift: буква — заглавная, Space — BREAK, цифры — EDIT, CAPS LOCK, TRUE VIDEO, INV. VIDEO,
//                стрелки (5–8), GRAPHICS (9), DELETE (0);
//   E          — Extended mode: щёлкнуть Caps Shift + Symbol Shift, отпустить, нажать клавишу: Q SIN … P TAB, A READ …;
//                цифры — PAPER 1…7, 0 и BRIGHT 0/1;
//   E + CS     — ASN ACS ATN VERIFY MERGE …, буквы — BEEP INK PAPER FLASH BRIGHT INVERSE OVER CIRCLE VAL$ SCREEN$ ATTR;
//                цифры — INK n, FLASH 0/1;
//   GRAPHICS   — Caps Shift + 9, отпустить, затем клавиша: цифры 1–7 — блоки $81–$87, 8 — $80 (с SS или CS — те же
//                блоки инверсно: $8E…$88, $8F), A–U — определённые пользователем знаки $90–$A4.
// Красные слова под цифрами (DEF FN, FN, LINE … FORMAT) — ключевые слова 128K BASIC, напечатанные на корпусе Spectrum+.
// В 128K BASIC ключевые слова набираются целиком, по буквам, а E-режим нужен только для знаков над буквами
// (руководство ZX Spectrum 128), поэтому эти слова — подписи, а не кнопки.
import { TOKENS } from './basic.js';
import { zxChar } from './formats.js';

export const CS = [0, 0], SS = [7, 1], SPACE = [7, 0], ENTER = [6, 0];           // [ряд, бит]; бит = 0 → нажата
const BIT = { CS, SS, SPACE, ENTER, '1': [3, 0], '2': [3, 1], '3': [3, 2], '4': [3, 3], '5': [3, 4], '6': [4, 4], '7': [4, 3], '8': [4, 2], '9': [4, 1], '0': [4, 0],
  Q: [2, 0], W: [2, 1], E: [2, 2], R: [2, 3], T: [2, 4], Y: [5, 4], U: [5, 3], I: [5, 2], O: [5, 1], P: [5, 0],
  A: [1, 0], S: [1, 1], D: [1, 2], F: [1, 3], G: [1, 4], H: [6, 4], J: [6, 3], K: [6, 2], L: [6, 1],
  Z: [0, 1], X: [0, 2], C: [0, 3], V: [0, 4], B: [7, 4], N: [7, 3], M: [7, 2] };
// четыре ряда клавиш, как на корпусе
export const ZX_ROWS = [['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'], ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'], ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', 'ENTER'],
  ['CS', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', 'SS', 'SPACE']];
export const ZX_KEYS = BIT;

// Легенды: код или последовательность байтов, которую даёт сочетание (число ≥ $A5 — токен из TOKENS, меньше — знак
// набора ZX; null — сочетание ничего не печатает).
//   k    — ключевое слово K-режима (красная легенда под буквой; для цифры — сама цифра)
//   ss   — красная легенда на колпачке: Symbol Shift
//   e    — жёлтая легенда над клавишей: E-режим
//   ecs  — E-режим + Caps Shift (на клавишах не печаталось; есть в руководстве 48K; $5B–$5D, $7B–$7E — знаки не определены,
//          печатаются как «?»)
//   cs   — Caps Shift: буква — заглавная, цифры 3 и 4 — INVERSE 0/1 (TRUE VIDEO / INV. VIDEO), остальные цифры — функция
//          без текста (csName)
//   g    — графика (Caps Shift + 9, затем клавиша); gS — то же с Symbol Shift
//   csName, paper, tok128 — подписи вокруг цифры: функция над клавишей, цвет (PAPER n; с Caps Shift — INK n),
//                           ключевое слово 128K BASIC под клавишей
const L = (k, ss, e, ecs) => ({ k, ss, e, ecs });
export const LEGENDS = {
  Q: L(0xF6, 0xC7, 0xB2, 0xB5), W: L(0xFC, 0xC9, 0xB3, 0xB6), E: L(0xEA, 0xC8, 0xB4, 0xB7), R: L(0xF7, 0x3C, 0xBA, 0xD6), T: L(0xF9, 0x3E, 0xA5, 0xD5),
  Y: L(0xFE, 0xC6, 0xC1, 0x5B), U: L(0xFA, 0xC5, 0xC2, 0x5D), I: L(0xEE, 0xAC, 0xAF, 0xBF), O: L(0xF4, 0x3B, 0xBE, 0xDF), P: L(0xF5, 0x22, 0xAD, 0x7F),
  A: L(0xE6, 0xE2, 0xE3, 0x7E), S: L(0xF8, 0xC3, 0xE5, 0x7C), D: L(0xE9, 0xCD, 0xE4, 0x5C), F: L(0xEB, 0xCC, 0xBC, 0x7B), G: L(0xEC, 0xCB, 0xBD, 0x7D),
  H: L(0xED, 0x5E, 0xBB, 0xD8), J: L(0xEF, 0x2D, 0xB0, 0xAE), K: L(0xF0, 0x2B, 0xB1, 0xAA), L: L(0xF1, 0x3D, 0xC0, 0xAB),
  Z: L(0xFF, 0x3A, 0xB8, 0xD7), X: L(0xFD, 0x60, 0xB9, 0xD9), C: L(0xE8, 0x3F, 0xE0, 0xDA), V: L(0xFB, 0x2F, 0xE1, 0xDB),
  B: L(0xE7, 0x2A, 0xC4, 0xDC), N: L(0xF3, 0x2C, 0xA6, 0xDE), M: L(0xF2, 0x2E, 0xA7, 0xDD),
};
for (const [i, id] of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').entries()) {                    // графика: A–U — знаки пользователя $90–$A4, V–Z — коды $A5–$A9 (совпадают с токенами); Caps Shift — заглавная
  LEGENDS[id].g = 0x90 + i; LEGENDS[id].gS = LEGENDS[id].g; LEGENDS[id].cs = 0x41 + i;
}
// цифры: SS-знак, функция Caps Shift, цвет, слово 128K; E-режим: 1–7, 0 — PAPER n, 8/9 — BRIGHT 0/1; с Caps Shift — INK n, FLASH 0/1
const SS_DIGIT = { '1': 0x21, '2': 0x40, '3': 0x23, '4': 0x24, '5': 0x25, '6': 0x26, '7': 0x27, '8': 0x28, '9': 0x29, '0': 0x5F };   // ! @ # $ % & ' ( ) _
const CS_NAME = { '1': 'EDIT', '2': 'CAPS LOCK', '3': 'TRUE VIDEO', '4': 'INV. VIDEO', '5': '←', '6': '↓', '7': '↑', '8': '→', '9': 'GRAPHICS', '0': 'DELETE' };
const COLOUR = ['BLUE', 'RED', 'MAGENTA', 'GREEN', 'CYAN', 'YELLOW', 'WHITE'];                // PAPER n → цвет номер n; 0 — чёрный, 8 и 9 — нет
const TOK128 = { '1': 'DEF FN', '2': 'FN', '3': 'LINE', '4': 'OPEN #', '5': 'CLOSE #', '6': 'MOVE', '7': 'ERASE', '8': 'POINT', '9': 'CAT', '0': 'FORMAT' };
const inv = code => 0x80 | (0x0F ^ (code & 0x0F));                                               // тот же блок с Symbol Shift / Caps Shift
for (const d of ZX_ROWS[0]) {
  const n = d === '0' ? 0 : +d, paper = [0x11, n], bright = d === '8' || d === '9';              // $11 PAPER, $10 INK, $13 BRIGHT, $12 FLASH, $14 INVERSE
  const g = n === 0 || n === 9 ? null : 0x80 + (n & 7);                                 // 1–7 → $81–$87, 8 → $80; 0 и 9 ничего не печатают
  LEGENDS[d] = { k: 0x30 + n, ss: SS_DIGIT[d], e: bright ? [0x13, n - 8] : paper, ecs: bright ? [0x12, n - 8] : [0x10, n],
    cs: d === '3' || d === '4' ? [0x14, n - 3] : null, csName: CS_NAME[d], paper: n >= 1 && n <= 7 ? COLOUR[n - 1] : n === 0 ? 'BLACK' : null, tok128: TOK128[d],
    g, gS: g === null ? null : inv(g) };
}
LEGENDS.SPACE = { k: 0x20, ss: 0x20, e: 0x20, ecs: 0x20, cs: 0x20 };                // Space: с SS, в E-режиме и с Caps Shift у приглашения — тот же пробел;
                                                                               // Caps Shift + Space во время выполнения программы — BREAK (keySeq('SPACE', 'brk'))
LEGENDS.ENTER = { k: null, ss: null, e: null, ecs: null };                            // Enter заканчивает строку, ничего не печатая
LEGENDS.CS = { k: null, ss: null, e: null, ecs: null }; LEGENDS.SS = LEGENDS.CS;       // сами по себе ничего не печатают: модификаторы
// блок $80–$8F: бит 0 — верхний правый квадрат, 1 — верхний левый, 2 — нижний правый, 3 — нижний левый
export const blockQuads = code => [!!(code & 2), !!(code & 1), !!(code & 8), !!(code & 4)];       // [TL, TR, BL, BR]

// текст легенды: токен — слово, знак — по набору ZX (в нём «"» — это $40, «£» — $60)
const CTRL = ['INK', 'PAPER', 'FLASH', 'BRIGHT', 'INVERSE', 'OVER', 'AT', 'TAB'];                  // $10–$17: за кодом — параметр
export function legendText(code) {
  if (code === null || code === undefined) return '';
  if (!Array.isArray(code)) return code >= 0xA5 ? TOKENS[code - 0xA5] : zxChar(code);
  let s = '';
  for (let i = 0; i < code.length; i++) { const b = code[i]; if (b >= 0x10 && b <= 0x17 && i + 1 < code.length) { s += CTRL[b - 0x10] + ' ' + code[++i] + ' '; } else s += legendText(b) + ' '; }
  return s.trim();
}

// Последовательности нажатий: шаг — какие клавиши зажимаются вместе; между шагами всё отпускается.
// layer: k (просто клавиша), ss, cs, e, ecs, g, gs; 'brk' — BREAK (Caps Shift + Space)
export function keySeq(id, layer = 'k') {
  const k = ZX_KEYS[id];
  if (id === 'ENTER') return [[ENTER]];
  if (id === 'SPACE') return layer === 'brk' ? [[CS, SPACE]] : [[SPACE]];
  if (id === 'CS' || id === 'SS') return [[k]];
  switch (layer) {
    case 'ss': return [[SS, k]];
    case 'cs': return [[CS, k]];
    case 'e': return [[CS, SS], [k]];
    case 'ecs': return [[CS, SS], [CS, k]];
    // графика: режим остаётся, пока его не выключить тем же Caps Shift + 9 — для одного знака выключаем сразу за ним
    case 'g': return [[CS, ZX_KEYS['9']], [k], [CS, ZX_KEYS['9']]];
    case 'gs': return [[CS, ZX_KEYS['9']], [SS, k], [CS, ZX_KEYS['9']]];
    default: return [[k]];
  }
}

// матрица клавиатуры 8 × 5 (по байту на ряд; бит 0 → клавиша нажата) по нажатым комбинациям [id, комбинация][].
// Физический Shift (id вида «k:Shift…») — это Caps Shift, но как модификатор (Shift+= → «+», Shift+буква → ключевое
// слово) он Caps не требует; иначе Caps+SS = вход в Extended-режим и знак теряется — подмешиваем Caps, только если его
// ждёт другая зажатая клавиша (Caps уже есть в её комбинации) или больше ничего не зажато
export function zxMatrix(pressed) {
  const m = [255, 255, 255, 255, 255, 255, 255, 255];
  let shift = null, needCS = false;
  const combos = [];
  for (const [id, combo] of pressed) { if (/^k:Shift/.test(id)) shift = combo; else { combos.push(combo); if (combo.some(([r, b]) => r === 0 && b === 0)) needCS = true; } }
  for (const combo of combos) for (const [r, b] of combo) m[r] &= ~(1 << b) & 255;
  if (shift && (needCS || !combos.length)) for (const [r, b] of shift) m[r] &= ~(1 << b) & 255;
  return m;
}

// знаки физической клавиатуры — с Symbol Shift (как на настоящей клавиатуре ZX): «(» — SS+8, «)» — SS+9, «"» — SS+P, «£» — SS+X
const ZX_PUNCT = { '"': 'P', ':': 'Z', ';': 'O', ',': 'N', '.': 'M', '/': 'V', '(': '8', ')': '9', '-': 'J', '+': 'K', '*': 'B', '=': 'L', '<': 'R', '>': 'T', '?': 'C', '£': 'X', '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '&': '6', "'": '7', '_': '0' };
// физическая клавиша → комбинация клавиш ZX. Буква = Caps+буква (даёт букву в любом режиме ввода), Shift+буква = ключевое слово;
// Ctrl/⌘ остаются за отладчиком; Alt = Symbol Shift
export function physToZX(e) {
  const c = e.code || '';
  let m;
  if ((m = /^Key([A-Z])$/.exec(c))) return e.shiftKey ? [ZX_KEYS[m[1]]] : [CS, ZX_KEYS[m[1]]];
  if ((m = /^Digit(\d)$/.exec(c))) return [ZX_KEYS[m[1]]];
  if (c === 'Enter' || c === 'NumpadEnter') return [ENTER];
  if (c === 'Space') return [SPACE];
  if (c === 'Backspace') return [CS, ZX_KEYS['0']];                          // DELETE = CS+0
  if (c === 'Escape') return [CS, SPACE];                                   // BREAK
  if (c === 'ArrowUp') return [CS, ZX_KEYS['7']];                            // красные символы: 5 ←, 6 ↓, 7 ↑, 8 →
  if (c === 'ArrowDown') return [CS, ZX_KEYS['6']];
  if (c === 'ArrowLeft') return [CS, ZX_KEYS['5']];
  if (c === 'ArrowRight') return [CS, ZX_KEYS['8']];
  if (c === 'ShiftLeft' || c === 'ShiftRight') return [CS];
  if (c === 'AltLeft' || c === 'AltRight') return [SS];
  const p = ZX_PUNCT[e.key];
  return p ? [SS, ZX_KEYS[p]] : null;
}
