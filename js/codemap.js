// Карта исполнения — адреса, где побывал PC (профайлер эмулятора, журнал трассировки).
// Импорт — диалекты, которые читает sna2ctl.py --map:
//   rzxplay.py    — «$XXXX» на строке (этот же формат пишем на экспорт);
//   Fuse          — «0xXXXX»;
//   журнал Spud   — «PC = XXXX …»;
//   журнал SpecEmu — «PC:XXXX …» (строки с IX:/HL:/DE:/BC:/AF: — не PC, пропускаются);
//   журнал Zero   — адрес до первого пробела/табуляции, десятичный, если шапка кончается на «in decimal», иначе шестнадцатеричный;
//   двоичные: Z80 — 8192 байт (бит на адрес, младший бит — младший адрес), SpecEmu — 65536 байт (бит 0 байта).
// Диалект текста определяется по первой непустой строке. Комментарии (# ; //) не мешают.
import { T } from './i18n.js';

const RX = {
  // за адресом не должно идти ещё одной шестнадцатеричной цифры: «$10000» — ошибка, а не $1000
  rzxplay: /^\$([0-9A-Fa-f]{1,4})(?![0-9A-Fa-f])/,
  fuse: /^0[xX]([0-9A-Fa-f]{1,4})(?![0-9A-Fa-f])/,
  spud: /^PC\s*=\s*([0-9A-Fa-f]{1,4})(?![0-9A-Fa-f])/i,
  specemu: /^PC:\s*([0-9A-Fa-f]{1,4})(?![0-9A-Fa-f])/i,
};
export const CODE_MAP_DIALECTS = {
  rzxplay: () => T('rzxplay.py / SkoolKit'), fuse: () => T('Fuse'), spud: () => T('журнал Spud'), specemu: () => T('журнал SpecEmu'), zero: () => T('журнал Zero'),
  z80bin: () => T('двоичная карта Z80 (8 КБ)'), specemubin: () => T('двоичная карта SpecEmu (64 КБ)'),
};

const looksText = u8 => { for (let i = 0; i < Math.min(u8.length, 512); i++) { const b = u8[i]; if (!(b === 9 || b === 10 || b === 13 || b >= 0x20 && b <= 0x7E)) return false; } return true; };

// похож ли файл на карту исполнения (detectFormat по расширению .map): двоичные размеры или первая строка известного диалекта
export function looksLikeCodeMap(u8) {
  if (u8.length === 8192 || u8.length === 65536) return !looksText(u8) || looksLikeCodeMapText(new TextDecoder().decode(u8.subarray(0, 4096)));
  return looksLikeCodeMapText(new TextDecoder().decode(u8.subarray(0, 4096)));
}
function looksLikeCodeMapText(text) {
  const f = (String(text).split(/\r?\n/).find(l => l.trim()) || '').trim();
  return /^(?:\$[0-9A-Fa-f]|0x[0-9A-Fa-f]|PC\s*=|PC:)/i.test(f) || /decimal$/i.test(f);
}

// → { addrs: отсортированные уникальные 16-битные адреса, dialect, lines, skipped }
export function parseCodeMap(input) {
  if (!(input instanceof Uint8Array)) return parseCodeMapText(String(input));
  if (input.length === 8192 && !looksText(input)) {
    const addrs = [];
    for (let a = 0; a < 65536; a++) if (input[a >> 3] >> (a & 7) & 1) addrs.push(a);
    return { addrs, dialect: 'z80bin', lines: 0, skipped: 0 };
  }
  if (input.length === 65536 && !looksText(input)) {
    const addrs = [];
    for (let a = 0; a < 65536; a++) if (input[a] & 1) addrs.push(a);
    return { addrs, dialect: 'specemubin', lines: 0, skipped: 0 };
  }
  return parseCodeMapText(new TextDecoder().decode(input));
}
export function parseCodeMapText(text) {
  const lines = String(text).split(/\r?\n/);
  const first = lines.find(l => l.trim());
  if (first === undefined) throw new Error(T('карта исполнения: файл пуст'));
  const f = first.trim();
  let dialect, base = 16;
  if (f.startsWith('$')) dialect = 'rzxplay';
  else if (/^0x/i.test(f)) dialect = 'fuse';
  else if (/^PC\s*=/i.test(f)) dialect = 'spud';
  else if (/^PC:/i.test(f)) dialect = 'specemu';
  else if (/decimal$/i.test(f)) { dialect = 'zero'; base = /in decimal$/i.test(f) ? 10 : 16; }
  else throw new Error(T('карта исполнения: неизвестный формат (первая строка: «{0}»)', (f.slice(0, 40))));
  const set = new Set();
  let n = 0, skipped = 0;
  for (const raw of lines) {
    const s = raw.trim();
    if (!s || /^(?:#|;|\/\/)/.test(s)) continue;
    n++;
    let v = null;
    if (dialect === 'zero') {
      const m = /^(\d+)/.exec(s);
      if (m) v = parseInt(m[1], base);
    } else {
      const m = RX[dialect].exec(s);
      if (m) v = parseInt(m[1], 16);
      else if (dialect === 'specemu' && /^(?:IX|IY|HL|DE|BC|AF|SP):/i.test(s)) { n--; continue; }   // прочие регистры журнала
    }
    if (v === null || v > 0xFFFF) skipped++;
    else set.add(v);
  }
  if (!set.size) throw new Error(T('карта исполнения: нет адресов (строк {0}, не разобрано {1})', (n), (skipped)));
  return { addrs: [...set].sort((a, b) => a - b), dialect, lines: n, skipped };
}

// формат rzxplay.py: «$XXXX» на строке, по возрастанию
export function writeCodeMap(addrs) {
  const list = [...new Set(addrs)].sort((a, b) => a - b);
  return list.length ? list.map(a => '$' + (a & 0xFFFF).toString(16).toUpperCase().padStart(4, '0')).join('\n') + '\n' : '';
}

// логические адреса → физические по карте памяти map (окно → страница); ПЗУ (страницы от romBase и старше) не входят
// → { phys: Set физических адресов, rom: сколько адресов пришлось на ПЗУ }
export function codeMapPhys(addrs, map, romBase) {
  const phys = new Set();
  let rom = 0;
  for (const a of addrs) {
    const pg = map[a >> 14];
    if (pg === undefined || pg === null) continue;
    if (pg >= romBase) { rom++; continue; }
    phys.add((pg << 14) | (a & 0x3FFF));
  }
  return { phys, rom };
}
