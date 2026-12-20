// Символы sjasmplus: .sym (NAME: EQU 0xADDR), .lst (листинг: номер строки, адрес, байты, текст
// исходника, маркеры файлов) и привязка строк листинга к банкам по совпадению байтов с памятью.
import { PAGE, PAGE_SHIFT } from './consts.js';
import { SYSVAR_LIST } from './romlabels.js';

export function parseSym(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^\s*([^\s:;]+):?\s+EQU\s+(?:0x([0-9A-Fa-f]+)|(\d+))/i.exec(line);
    if (m) out.push({ name: m[1], value: m[2] ? parseInt(m[2], 16) : +m[3] });
  }
  return out;
}

// листинг, фиксированные колонки: [0:4] номер строки, [4] '+' (внутри макро), [6:10] адрес,
// [11:23] до 4 байтов «XX », [23:] текст исходника; «# file opened: X» / «# file closed: X»
export function parseLst(text) {
  const lines = [];
  let file = '';
  for (const raw of text.split('\n')) {
    if (raw.startsWith('# file opened:')) { file = raw.slice(14).trim(); continue; }
    if (raw.startsWith('# file closed:') || raw.length < 10) continue;
    if (!/^\s*\d/.test(raw) || !/^[0-9A-Fa-f]{4}$/.test(raw.slice(6, 10))) continue;
    // «XX XX XX...» — строка длиннее трёх байтов (список db, ds): cont, длина run считается в loadLst
    const col = raw.slice(11, 23), run = /\.\.\./.test(col);
    const bytes = col.replace(/\.\.\./g, ' ').trim().split(/\s+/).filter(h => /^[0-9A-Fa-f]{2}$/.test(h)).map(h => parseInt(h, 16));
    // разворот макро/DUP помечен «>» в начале колонки текста (sjasmplus) или «+» в 5-й позиции (старые версии)
    const text = raw.slice(23).replace(/\s+$/, ''), macro = raw[4] === '+' || (/^\d{3}\+/.test(raw)) || text.startsWith('>');
    lines.push({ file, line: parseInt(raw.slice(0, 4), 10), macro, addr: parseInt(raw.slice(6, 10), 16), off: -1, bytes, cont: run, run: 0, text: macro && text.startsWith('>') ? text.slice(1) : text, page: -1 });
  }
  return lines;
}

// банк (физическая страница) каждой строки с байтами — по совпадению байтов с памятью снапшота.
// Если байты не совпали по адресу (код в бинарнике сдвинут, например модуль PT3 перед плеером),
// ищем первые байты строки по всем банкам и запоминаем сдвиг для этого файла/окна.
export function inferPages(lines, mem, ramPages = 8) {
    const all = [...Array(ramPages).keys()];
  const lastIn = [-1, -1, -1, -1];               // последняя страница, совпавшая в окне: нули и короткие строки совпадают во многих банках
  const shifts = new Map();                      // "file|win" → сдвиг
  const matchAt = (p, off, bytes) => {
    if (off < 0 || off + bytes.length > PAGE) return false;
    for (let i = 0; i < bytes.length; i++) if (mem[p * PAGE + off + i] !== bytes[i]) return false;
    return true;
  };
  const find = bytes => {                        // поиск образца по банкам → [page, off] | null
    if (bytes.length < 3) return null;
    for (let p = 0; p < ramPages; p++) {
      const base = p * PAGE;
      for (let i = 0; i + bytes.length <= PAGE; i++) {
        if (mem[base + i] !== bytes[0]) continue;
        let ok = true;
        for (let k = 1; k < bytes.length; k++) if (mem[base + i + k] !== bytes[k]) { ok = false; break; }
        if (ok) return [p, i];
      }
    }
    return null;
  };
  // короткая строка (1 байт в DUP) совпадает со многими банками — сверяем вместе с байтами следующих строк
  const seq = i => {
    const l0 = lines[i];
    let b = l0.bytes.slice(), a = (l0.addr + b.length) & 0xFFFF;
    for (let j = i + 1; b.length < 8 && j < lines.length; j++) {
      const l = lines[j];
      if (l.addr !== a || (l.addr >> PAGE_SHIFT) !== (l0.addr >> PAGE_SHIFT)) break;
      if (l.bytes.length) { b = b.concat(l.bytes); a = (a + l.bytes.length) & 0xFFFF; }
    }
    return b;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.bytes.length || l.addr < 0x4000) continue;
    const win = l.addr >> PAGE_SHIFT, off = l.addr & (PAGE - 1);
    const probe = l.bytes.length >= 4 ? l.bytes : seq(i);
    if (win === 1) { l.page = 5; lastIn[1] = 5; continue; }
    const key = l.file + '|' + win;
    let page = -1;
    const trySet = (cands, o) => { for (const p of cands) if (matchAt(p, o, probe)) return p; return -1; };
    const order = lastIn[win] >= 0 ? [lastIn[win], ...all.filter(p => p !== lastIn[win])] : all;
    if (shifts.has(key)) page = trySet(order, off + shifts.get(key));
    if (page < 0) page = trySet(order, off);
    if (page >= 0) { if (shifts.has(key)) { /* сдвиг подтверждён */ } }
    else { const f = find(probe); if (f) { page = f[0]; shifts.set(key, f[1] - off); } }
    l.page = page;
    if (page >= 0) { lastIn[win] = page; l.off = shifts.has(key) ? (off + shifts.get(key)) & (PAGE - 1) : off; }
  }
  return lines;
}

const MNEMONIC_RE = /^(nop|halt|di|ei|exx|ldi|r?ld[ir]|cpi?r?|ini?r?|oti?r?|outi?|ind?r?|ret[ni]?|ret|call|jp|jr|djnz|push|pop|rst|im|neg|rrd|rld|db|dw|ds|defb|defw|defs|byte|word|org|page|incbin|include|module|endmodule|if|else|endif|repeat|endrepeat|assert|display|align|disp|mapping|savebin|savenex|savecode|savesna|export|ifdef|ifndef|output|lua|endlua|dup|edup|macro|endm|proc|endp|struct|ends|device|label|equ|set|out|in|ex|add|adc|sub|sbc|and|xor|or|cp|inc|dec|rlc|rrc|rl|rr|sla|sra|sll|srl|bit|res|set|rlca|rrca|rla|rra|daa|cpl|scf|ccf|ld)\b/i;

export class Symbols {
  constructor() {
    this.list = [];
    this.byName = new Map();
    this.byValObj = new Map();       // значение → [символы] (для быстрого label())
    this.byValue = new Map();
    this.lst = [];
    this.srcAt = new Map();        // phys → строка листинга
    this.lstFiles = [];
    this.haveLst = false;
    this.rom = new Map();                // страница ПЗУ → {адрес: имя} — встроенные метки (romlabels.js: romLabelPages)
    this.extra = [];                     // дополнительные системные переменные модели (рабочая область редактора 128K)
    for (const [a, n] of SYSVAR_LIST) this.list.push({ name: n, value: a, pages: [5], sys: true });   // системные переменные $5C00..
    this.reindex();
  }
  // встроенные метки страниц ПЗУ: Map(страница → {адрес: имя}) из romLabelPages()
  setRomPages(pages) { this.rom.clear(); this.romByName = null; if (pages) for (const [p, labels] of pages) this.rom.set(+p, labels); }
  // имя → { page, addr } среди встроенных меток ПЗУ: точное совпадение без учёта регистра (так строки «перейти» понимают CLS,
  // KEY-SCAN…); индекс имён строится по первому запросу и пересобирается при смене страниц. Нет такого — undefined
  romFind(name) {
    if (!this.romByName) {
      this.romByName = new Map();
      for (const [page, labels] of this.rom) for (const [addr, n] of Object.entries(labels || {})) { const k = String(n).toLowerCase(); if (!this.romByName.has(k)) this.romByName.set(k, { page, addr: +addr }); }
    }
    return this.romByName.get(String(name).toLowerCase());
  }
  // дополнительные системные переменные модели: [[адрес, имя], …] в банке 5
  setExtraSysvars(list) {
    this.list = this.list.filter(s => !s.extra);
    this.extra = (list || []).map(([a, n]) => ({ name: n, value: a, pages: [5], sys: true, extra: true }));
    this.list.push(...this.extra);
    this.reindex();
  }
  loadSym(text) {
    this.list = parseSym(text).map(s => ({ ...s, pages: s.value >= 0x4000 ? null : [] }));
    for (const [a, n] of SYSVAR_LIST) this.list.push({ name: n, value: a, pages: [5], sys: true });   // константы (<$4000) метками не бывают
    this.list.push(...this.extra);
    this.reindex();
    return this.list.length;
  }
  loadLst(text, mem, ramPages = 8) {
    this.lst = parseLst(text);
    if (mem) inferPages(this.lst, mem, ramPages);
    // длина строки с «...»: до следующей строки с байтами в том же окне (иначе неизвестна — 0); в пределах страницы
    const withBytes = this.lst.filter(l => l.bytes.length && l.addr >= 0x4000);
    for (let i = 0; i < withBytes.length; i++) {
      const l = withBytes[i];
      if (!l.cont) continue;
      const nx = withBytes[i + 1];
      const gap = nx && (nx.addr >> PAGE_SHIFT) === (l.addr >> PAGE_SHIFT) && nx.addr > l.addr ? nx.addr - l.addr : 0;
      const off = (l.off >= 0 ? l.off : l.addr) & (PAGE - 1);
      l.run = Math.max(0, Math.min(gap, PAGE - off));
    }
    this.haveLst = true;
    this.lstFiles = [...new Set(this.lst.map(l => l.file))];
    this.srcAt.clear();
    for (const l of this.lst) if (l.page >= 0 && l.bytes.length) {
      const phys = l.page * PAGE + ((l.off >= 0 ? l.off : l.addr) & (PAGE - 1));
      if (!this.srcAt.has(phys)) this.srcAt.set(phys, l);
    }
    // страницы меток: имя → Set(страниц); метки с отдельных строк ждут следующей строки с байтами
    const pages = new Map();
    const addPage = (name, page) => { const k = name.toLowerCase(); if (!pages.has(k)) pages.set(k, new Set()); pages.get(k).add(page); };
    let pend = [], pendAddr = -1;
    for (const l of this.lst) {
      const t = l.text.trim(), code = t.replace(/;.*$/, '').trim();      // комментарий после метки — не часть строки
      if (l.bytes.length && l.page >= 0) {
        const m = /^([.\w@$]+):?\s+(\S.*)$/.exec(t);
        if (m && !MNEMONIC_RE.test(m[1])) addPage(m[1], l.page);
        for (const nm of pend) addPage(nm, l.page);
        pend = [];
      } else if (/^[.\w@$]+:?$/.test(code)) { pend.push(code.replace(/:$/, '')); pendAddr = l.addr; }
      else if (code && !/^[.#;]/.test(code) && l.addr !== pendAddr) pend = [];     // директива со сменой адреса (ORG, ALIGN) — метки остались по старому адресу
    }
    for (const s of this.list) {
      if (s.value < 0x4000) { s.pages = []; continue; }                  // константа: меткой не бывает
      if (s.value < 0x8000) { s.pages = [5]; continue; }
      const set = pages.get(s.name.toLowerCase());
      s.pages = set ? [...set] : null;                                     // null — адрес без банка (подходит любому)
    }
    this.reindex();
    return this.lst.length;
  }
  // пользовательские метки из UI (заменяют предыдущие)
  setUser(list) {
    this.list = this.list.filter(s => !s.user);
    for (const u of list) this.list.push({ name: u.name, value: u.value, pages: u.pages || null, user: true });
    this.reindex();
  }
  reindex() {
    this.byName.clear(); this.byValue.clear(); this.byValObj.clear();
    for (const s of this.list) {
      const k = s.name.toLowerCase();
      if (!this.byName.has(k)) this.byName.set(k, []);
      const arr = this.byName.get(k);
      if (s.user) arr.unshift(s); else arr.push(s);              // пользовательские метки — первыми
      if (!this.byValue.has(s.value)) this.byValue.set(s.value, []);
      if (!this.byValue.get(s.value).includes(s.name)) this.byValue.get(s.value).push(s.name);
      if (!this.byValObj.has(s.value)) this.byValObj.set(s.value, []);
      this.byValObj.get(s.value).push(s);
    }
  }
  // имя метки для страницы/адреса (или null); prefersExact — брать только метки с известным банком
  label(page, addr) {
    let fallback = null;
    for (const s of this.byValObj.get(addr) || []) {
      if (s.pages) { if (s.pages.includes(page)) return s.user || !fallback ? s.name : fallback; }
      else if (!fallback || s.user) fallback = s.name;
    }
    if (!fallback) { const r = this.rom.get(page); if (r) fallback = r[addr] || null; }
    return fallback;
  }
  namesAt(addr) { return this.byValue.get(addr) || []; }
  // строки листинга с байтами, совпадающие с памятью: [логич. адрес в карте, строка]; для точного код/данные
  matchedLines(map, mem) {
    const out = [];
    if (!this.haveLst) return out;
    for (const l of this.lst) {
      if (!l.bytes.length || l.page < 0) continue;
      const w = map.indexOf(l.page);
      if (w < 0) continue;
      const off = (l.off >= 0 ? l.off : l.addr) & (PAGE - 1);
      if (off + l.bytes.length > PAGE) continue;
      const base = l.page * PAGE + off;
      let ok = true;
      for (let i = 0; i < l.bytes.length; i++) if (mem[base + i] !== l.bytes[i]) { ok = false; break; }
      if (ok) out.push([(w << PAGE_SHIFT) | off, l]);
    }
    return out;
  }
  resolve(name) {
    const list = this.byName.get(name.toLowerCase());
    return list ? list[0] : undefined;
  }
}

// типичные имена процедур ПЗУ 48K BASIC (адреса 48K ROM; у 128K это ROM1, у Pentagon — ROM0)
export const ROM_LABELS = {
  0x0000: 'START', 0x0008: 'ERROR-1', 0x0038: 'INTERRUPT', 0x0066: 'NMI', 0x02BF: 'KEYBOARD', 0x028E: 'KEY-SCAN',
  0x09F4: 'PRINT-OUT', 0x0D4D: 'TEMPS', 0x0D6B: 'CLS', 0x0D94: 'CLS-LOWER', 0x11B7: 'NEW', 0x12A2: 'MAIN-EXEC', 0x1601: 'CHAN-OPEN', 0x1F54: 'BREAK-KEY',
};
