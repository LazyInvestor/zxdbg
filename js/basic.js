// Листинг BASIC: программа (PROG…VARS) и переменные снимка — аналог snapinfo --basic из SkoolKit, своим кодом.
// Формат строки: номер (ст., мл.), длина (мл., ст.; текст вместе с $0D, без заголовка), текст, $0D.
// Ключевые слова — токены $A5–$FF. За набранным текстом числа стоит $0E и 5 байтов значения (порядок — как на
// стеке калькулятора): целое — $00, знак ($00/$FF), мл., ст., $00; иначе экспонента и мантисса с неявным старшим
// битом (знак — бит 7 первого байта).
// Переменная начинается байтом, в котором старшие 3 бита — тип, младшие 5 — первая буква имени.

export const TOKENS = [
  'RND', 'INKEY$', 'PI', 'FN', 'POINT', 'SCREEN$', 'ATTR', 'AT', 'TAB', 'VAL$', 'CODE', 'VAL', 'LEN', 'SIN', 'COS', 'TAN', 'ASN', 'ACS', 'ATN', 'LN',
  'EXP', 'INT', 'SQR', 'SGN', 'ABS', 'PEEK', 'IN', 'USR', 'STR$', 'CHR$', 'NOT', 'BIN', 'OR', 'AND', '<=', '>=', '<>', 'LINE', 'THEN', 'TO', 'STEP',
  'DEF FN', 'CAT', 'FORMAT', 'MOVE', 'ERASE', 'OPEN #', 'CLOSE #', 'MERGE', 'VERIFY', 'BEEP', 'CIRCLE', 'INK', 'PAPER', 'FLASH', 'BRIGHT', 'INVERSE',
  'OVER', 'OUT', 'LPRINT', 'LLIST', 'STOP', 'READ', 'DATA', 'RESTORE', 'NEW', 'BORDER', 'CONTINUE', 'DIM', 'REM', 'FOR', 'GO TO', 'GO SUB', 'INPUT',
  'LOAD', 'LIST', 'LET', 'PAUSE', 'NEXT', 'POKE', 'PRINT', 'PLOT', 'RUN', 'SAVE', 'RANDOMIZE', 'IF', 'CLS', 'DRAW', 'CLEAR', 'RETURN', 'COPY',
];
import { zxChar } from './formats.js';

const TOKEN_BASE = 0xA5, REM = 0xEA, NUMBER = 0x0E;
const WORD = /^[A-Z ]+\$?( #)?$/;                     // токены-слова (не <=, <>, …)
const hex = b => (b & 0xFF).toString(16).toUpperCase().padStart(2, '0');
const nameOf = b => String.fromCharCode((b & 31) + 96);

// 5 байтов b[o..o+4] → число
export function decodeFloat(b, o = 0) {
  const e = b[o];
  if (e === 0) {                                         // целое со знаком: знак, мл., ст.
    const v = b[o + 2] | b[o + 3] << 8;
    return b[o + 1] ? v - 65536 : v;
  }
  const m = ((b[o + 1] | 0x80) * 2 ** 24) + (b[o + 2] << 16) + (b[o + 3] << 8) + b[o + 4];
  return (b[o + 1] & 0x80 ? -m : m) * 2 ** (e - 160);
}

// как STR$ ПЗУ: до 8 значащих цифр, без хвостовых нулей
export function formatNum(v) {
  if (!isFinite(v)) return String(v);
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
  let s = v.toPrecision(8).replace(/\.?0+(e|$)/, '$1');
  if (/e/i.test(s)) {                                     // 1e-7 → 0.0000001 (как STR$ ПЗУ — без экспоненты)
    const d = +(s.split('e')[1] || 0);
    s = v.toFixed(Math.max(0, Math.min(20, 7 - d))).replace(/\.?0+$/, '');
  }
  return s === '-0' ? '0' : s;
}

// символ в тексте: набор ZX (formats.zxChar), управляющие — {HH}
const ch = b => b < 0x20 ? '{' + hex(b) + '}' : zxChar(b);

// текст строки; text — байты без $0D. $0E с 5 байтами — число: остаётся набранный текст, а если скрытое значение
// с ним расходится — оно дописывается в фигурных скобках. После REM: там только печатные символы — слова раскрываются
// («REM: LOAD "x" CODE», как в LIST ПЗУ); встретился управляющий байт — дальше машинный код, показываем как есть
export function lineText(text) {
  let out = '', raw = false;
  for (let i = 0; i < text.length; i++) {
    const b = text[i];
    if (raw) { out += ch(b); continue; }
    if (b >= TOKEN_BASE) {
      const tok = TOKENS[b - TOKEN_BASE];
      if (tok === 'REM' && text.some((x, k) => k > i && x < 0x20)) raw = true;
      if (WORD.test(tok)) {                               // слово, а не знак: читаемо и без пробелов в самом тексте — «a AND b», «LOAD "" CODE»
        if (/[0-9A-Za-z$)"'}]/.test(out.slice(-1))) out += ' ';
        out += tok;
        const nx = text[i + 1];
        if (tok !== 'REM' && !tok.endsWith(' #') && nx !== undefined && !/[\s(),;:)<>=+*/]/.test(String.fromCharCode(nx))) out += ' ';
      } else out += tok;
      continue;
    }
    if (b === NUMBER) {
      const v = decodeFloat(text, i + 1);
      i += 5;
      const s = /[0-9]*\.?[0-9]+$/.exec(out)?.[0];
      if (!s) out += formatNum(v);                        // числа в тексте нет — показываем скрытое значение
      else if (formatNum(v) !== formatNum(+s)) out += ' {' + formatNum(v) + '}';
      continue;
    }
    if (b === 0x0D) { out += ':'; continue; }             // $0D внутри строки ПЗУ читает как разделитель операторов
    if (b >= 0x10 && b <= 0x17) {                         // цвет, атрибуты, AT, TAB: параметр — следующие 1–2 байта
      const n = b <= 0x15 ? 1 : 2, args = [];
      for (let k = 1; k <= n && text[i + k] !== undefined; k++) args.push(hex(text[i + k]));
      out += '{' + [hex(b), ...args].join(' ') + '}';
      i += n;
      continue;
    }
    out += ch(b);
  }
  return out;
}

// строки программы rd(from…to) → [{ line, addr, len, text }]; конец — первый байт ≥ $40 (переменные, $80) или обрыв.
// Если на заявленном месте нет $0D (у загрузчиков бывает длина $FFFF или испорченный заголовок), строка с номером ≤ 9999
// читается до первого $0D: cut: true, declared — длина из заголовка; дальше разбирается, только если там снова заголовок
export function listProgram(rd, from, to) {
  const lines = [];
  for (let a = from; a + 4 <= to;) {
    const num = rd(a), lo = rd(a + 1), len = rd(a + 2) | rd(a + 3) << 8, line = num << 8 | lo;
    if ((num & 0xC0) !== 0 || len === 0 || (lines.length && num > 0x27)) break;   // имя переменной, обрыв; дальше первой — строки как с клавиатуры (≤ 9999)
    let end = a + 4 + len, cut = false;                    // адрес за строкой
    if (end > to || rd(end - 1) !== 0x0D) {
      if (num > 0x27) break;                               // номер > 9999 набрать нельзя — это не строка
      for (end = a + 4; end < to && rd(end) !== 0x0D; end++);
      if (end >= to) break;
      end++; cut = true;
    }
    const text = [];
    for (let i = 0; i < end - a - 5; i++) text.push(rd(a + 4 + i));   // без завершающего $0D
    const item = { line, addr: a, len: end - a - 4, text: lineText(text) };
    if (cut) { item.cut = true; item.declared = len; }
    lines.push(item);
    a = end;
  }
  return lines;
}

// переменные rd(from…to) → [{ name, kind, text, addr, … }]; kind: num | str | arr | sarr | for
export function listVars(rd, from, to) {
  const vars = [];
  const w = a => rd(a) | rd(a + 1) << 8;
  const num = p => decodeFloat([rd(p), rd(p + 1), rd(p + 2), rd(p + 3), rd(p + 4)]);
  const chars = (p, n) => Array.from({ length: n }, (_, i) => ch(rd(p + i))).join('');
  for (let a = from; a < to && a < 0x10000;) {
    const h = rd(a);
    if (h === 0x80 || (h & 0xC0) === 0) break;            // конец области или начало строки программы
    const name = nameOf(h), t = h & 0xE0;
    if (t === 0x60) {
      const v = num(a + 1);
      vars.push({ name, kind: 'num', value: v, text: `${name}=${formatNum(v)}`, addr: a });
      a += 6;
    } else if (t === 0xA0) {                              // имя длиннее одной буквы: последний символ — с битом 7
      let e = a + 1;
      while (e < to && rd(e) < 0x80) e++;
      const full = name + Array.from({ length: e - a }, (_, i) => String.fromCharCode(rd(a + 1 + i) & 0x7F)).join('');
      const v = num(e + 1);
      vars.push({ name: full, kind: 'num', value: v, text: `${full}=${formatNum(v)}`, addr: a });
      a = e + 6;
    } else if (t === 0x40) {                              // строка: длина (мл., ст.), затем символы
      const n = w(a + 1), s = chars(a + 3, n);
      vars.push({ name: name + '$', kind: 'str', value: s, text: `${name}$="${s.replace(/"/g, '""')}"`, addr: a });
      a += 3 + n;
    } else if (t === 0x80 || t === 0xC0) {                // массив: объём (мл., ст.), число измерений, измерения, элементы
      const total = w(a + 1), nd = rd(a + 3), dims = Array.from({ length: nd }, (_, i) => w(a + 4 + 2 * i));
      const start = a + 4 + 2 * nd, end = a + 3 + total, str = t === 0xC0, width = str ? dims[dims.length - 1] || 1 : 5;
      const values = [];
      if (width > 0) for (let p = start; p + width <= Math.min(end, to); p += width) values.push(str ? chars(p, width) : num(p));
      const shown = values.map(v => str ? `"${v}"` : formatNum(v));
      vars.push({ name: name + (str ? '$' : ''), kind: str ? 'sarr' : 'arr', dims, values, addr: a,
        text: `${name}${str ? '$' : ''}(${dims.join(',')})=${shown.join(' ')}` });
      a = Math.max(end, start);
    } else {                                              // счётчик FOR: значение, предел, шаг, строка (мл., ст.), оператор + 1
      const v = num(a + 1), limit = num(a + 6), step = num(a + 11), ln = w(a + 16), st = rd(a + 18) - 1;
      vars.push({ name, kind: 'for', value: v, limit, step, line: ln, statement: st, addr: a,
        text: `${name}=${formatNum(v)} (limit=${formatNum(limit)}, step=${formatNum(step)}, line=${ln}, statement=${st})` });
      a += 19;
    }
  }
  return vars;
}

// области по системным переменным: программа PROG…VARS−1, переменные VARS…E-LINE−2 (последний байт — $80)
export function basicAreas(rd) {
  const w = a => rd(a) | rd(a + 1) << 8;
  const prog = w(0x5C53), vars = w(0x5C4B), eLine = w(0x5C59);
  return { prog, vars, eLine, progTo: Math.max(prog, vars), varsTo: Math.max(vars, eLine - 1) };
}

// блок ленты (Program, числовой или символьный массив) или BASIC-файл диска: данные — как область программы;
// nameByte — байт имени массива (тип в старших битах, буква в младших), для программы не нужен
export function listBlock(data, typeCode, nameByte = 0) {
  const rd = a => data[a] ?? 0;
  if (typeCode === 1 || typeCode === 2) {                  // массив: в блоке всё после байта имени
    const pre = new Uint8Array([nameByte || ((typeCode === 2 ? 0xC0 : 0x80) | 0x01)]);
    return { lines: [], vars: listVars(a => a ? rd(a - 1) : pre[0], 0, data.length + 1) };
  }
  const lines = listProgram(rd, 0, data.length);
  const end = lines.length ? lines[lines.length - 1].addr + 4 + lines[lines.length - 1].len : 0;
  return { lines, vars: listVars(rd, end, data.length) };
}

// сообщения об ошибках BASIC по коду ERR_NR ($5C3A; $FF — ошибки нет) — такими, какими их печатает ПЗУ в нижней строке.
// 0–22 — 48K, 23–25 — только у 128K
export const BASIC_ERRORS = ['OK', 'NEXT without FOR', 'Variable not found', 'Subscript wrong', 'Out of memory', 'Out of screen', 'Number too big', 'RETURN without GOSUB',
  'End of file', 'STOP statement', 'Invalid argument', 'Nonsense in BASIC', 'BREAK - CONT repeats', 'Out of DATA', 'Invalid file name', 'No room for line',
  'STOP in INPUT', 'FOR without NEXT', 'Invalid I/O device', 'Invalid colour', 'BREAK into program', 'RAMTOP no good', 'Statement lost',
  'Invalid stream', 'FN without DEF', 'Parameter error'];
export const basicError = code => code > 0 && code < BASIC_ERRORS.length ? `${code} ${BASIC_ERRORS[code]}` : code === 0 ? '0 OK' : '#' + code;
