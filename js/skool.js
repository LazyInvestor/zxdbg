// Форматы SkoolKit: .skool (дизасемблирование) и .ctl (файл управления) — чтение, запись и преобразование
// в аннотации zxdbg. Код SkoolKit (GPL-3) в проект не входит: здесь только работа с его текстовыми форматами;
// грамматика сверена с SkoolKit 10.1 (skoolutils.py, skoolparser.py, ctlparser.py).
//
// Запись — общая модель для skool/ctl на входе и skool/ctl/HTML на выходе:
//   { kind: 'skool'|'ctl', type: 'b'|'c'|'g'|'i'|'s'|'t'|'u'|'w', bank: null|0..7, addr,
//     label, title, desc: [абзац], regs: [[имя, описание, 'I'|'O']], start: [абзац], endComment: [абзац],
//     lines: [{ addr, len, kind: 'code'|'data', text, comment: [строки], mid: [абзац], entry, label }] }
import { T } from './i18n.js';
import { decode } from './disasm.js';
import { PAGE, PAGE_SHIFT } from './consts.js';
import { zxChar } from './formats.js';
import { SYSVAR_LIST } from './romlabels.js';

const PM = PAGE - 1;
const TYPES = 'bcgistuw';                                                   // первая строка записи skool-файла
const DATA_RE = /^(DEFB|DEFM|DEFS|DEFW|DB|DW|DS|DM|HEX)\b/i;
const GENERIC_TITLE = /^(?:(?:data|message)(?: block)?|routine|unused(?: (?:RAM|code|data))?|game status buffer entry)(?: at \$?[0-9a-f]+)?$/i;
const TERMINAL = /^(?:RETI|RETN|HALT)\b|^(?:RET|JP|JR)\s*(?:\(|$)|^(?:JP|JR)\s+\$?\d/i;   // передача управления без продолжения
const SYSVAR_BY_ADDR = new Map(SYSVAR_LIST);

// целое SkoolKit: десятичное, $hex, %bin, "c" (0x — для мягкости)
export function skInt(s) {
  s = String(s ?? '').trim();
  let m;
  if (/^\d+$/.test(s)) return +s;
  if ((m = /^\$([0-9a-f]+)$/i.exec(s)) || (m = /^0x([0-9a-f]+)$/i.exec(s))) return parseInt(m[1], 16);
  if ((m = /^%([01]+)$/.exec(s))) return parseInt(m[1], 2);
  if (/^"/.test(s) && s.length >= 3 && s.endsWith('"')) return s.charCodeAt(s[1] === '\\' ? 2 : 1);
  return NaN;
}
// длина в ctl: до двух букв-оснований (b c d h m n) перед числом
const ctlInt = s => { const m = /^([bcdhmn]{0,2})(.*)$/.exec(String(s).trim()); return skInt(m[2] || s); };
// позиция символа ch вне кавычек "…" (одинарные — часть текста: EX AF,AF')
function unq(s, ch, from = 0) {
  let q = false;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === '"') q = false; }
    else if (c === '"') q = true;
    else if (c === ch) return i;
  }
  return -1;
}
const paragraphs = lines => { const out = [[]]; for (const l of lines) { const t = l.trim(); if (t === '.') out.push([]); else if (t) out[out.length - 1].push(t); } return out.filter(p => p.length).map(p => p.join(' ')); };
const cp = n => n > 0 && n <= 0x10FFFF ? String.fromCodePoint(n) : '';
const decLen = (rd, addr) => { try { return decode(addr, rd).len; } catch { return 0; } };

// ==========================================================================================
// чтение .skool
// ==========================================================================================

// заголовок записи: `;`-строки, пустая `;` переводит на следующий раздел (титул, описание, регистры, стартовый комментарий)
function parseHeader(comments) {
  const sec = [[], [], [], []];
  let i = 0, seen = false;
  for (const c of comments) { const s = c.trim(); if (s) { sec[i].push(s); seen = true; } else if (seen) i = Math.min(i + 1, 3); }
  return { title: sec[0].join(' '), desc: paragraphs(sec[1]), regs: parseRegs(sec[2]), start: paragraphs(sec[3]) };
}
// регистры: `; I:HL описание`, `; O:A результат`; без префикса — как в предыдущей строке
function parseRegs(lines) {
  const out = [];
  let mode = 'I', cur = null;
  for (const raw of lines) {
    const s = raw.trim();
    if (s === '.') continue;
    if (cur && s[0] === '.') { cur[1] = (cur[1] + ' ' + s.slice(1).trim()).trim(); continue; }
    let reg, desc = '';
    if (!/[0-9A-Za-z]/.test(s[0])) {
      const close = { '(': ')', '[': ']', '{': '}', '<': '>' }[s[0]] || s[0];
      const end = s.indexOf(close, 1);
      if (end > 0) { reg = s.slice(0, end + 1); desc = s.slice(end + 1).trim(); }
    }
    if (reg === undefined) { const m = /^(\S+)\s*(.*)$/.exec(s); reg = m[1]; desc = m[2]; }
    const ci = reg.indexOf(':');
    let prefix = '';
    if (ci >= 0) { prefix = reg.slice(0, ci); reg = reg.slice(ci + 1); }
    if (prefix) mode = prefix[0].toUpperCase() === 'O' ? 'O' : 'I';
    out.push(cur = [reg, desc, mode]);
  }
  return out;
}

// директива @…: { label, entry } — к следующей инструкции; bank/equ — в документ; остальное пропускается
function directive(doc, d) {
  const skip = n => { doc.skipped[n] = (doc.skipped[n] || 0) + 1; };
  if (d.startsWith('label=')) {
    const v = d.slice(6).trim();
    return v.startsWith('*') ? { label: v.length > 1 ? v.slice(1) : null, entry: true } : { label: v || null, entry: false };
  }
  const eq = d.indexOf('='), name = eq < 0 ? d.trim() : d.slice(0, eq);
  if (name === 'bank') {
    const parts = d.slice(5).split(',');
    const n = skInt(parts[0]);
    if (!Number.isNaN(n)) doc.bank = ((n % 8) + 8) % 8;
    if (parts.length > 1) skip('bank,file');
    return null;
  }
  if (name === 'equ') { const m = /^equ=([^=]+)=(.+)$/.exec(d); if (m) { const v = skInt(m[2]); if (!Number.isNaN(v)) doc.equs.push([m[1].trim(), v]); } return null; }
  skip(name || '?');
  return null;
}

function parseEntry(doc, block) {
  let e = null, cur = null, header = [], mid = [], pend = null;
  for (const line of block) {
    if (line[0] === '@') { const r = directive(doc, line.slice(1)); if (r) pend = r; continue; }
    if (line[0] === ';') { (e ? mid : header).push(line.slice(1).trim()); cur = null; continue; }
    if (/^\s*;/.test(line)) { if (cur) cur.comment.push(line.trim().slice(1).trim()); continue; }     // продолжение комментария инструкции
    // строка инструкции: колонка 0 — тип, 1–5 — адрес, далее текст и `; комментарий`
    const field = line.slice(1, 6);
    let addr = skInt(field), rest = line.slice(6);
    if (/^\s+\S/.test(field)) {                                     // нестандартные пробелы: `c 24576 LD A,1`
      const m = /^\s*(\$?[0-9A-Za-z]+)\s+/.exec(line.slice(1));
      if (m) { addr = skInt(m[1]); rest = line.slice(1 + m[0].length); }
    }
    if (Number.isNaN(addr)) { doc.warnings.push(line); continue; }
    const ci = unq(rest, ';');
    const text = (ci < 0 ? rest : rest.slice(0, ci)).trim(), cmt = ci < 0 ? '' : rest.slice(ci + 1).trim();
    const ctl = line[0];
    if (TYPES.includes(ctl)) {
      const h = parseHeader(header);
      e = { kind: 'skool', type: ctl, bank: doc.bank, addr, end: null, label: null, title: h.title, desc: h.desc, regs: h.regs, start: h.start, endComment: [], lines: [] };
      doc.entries.push(e);
      if (h.start.length) mid.push(...h.start);                     // стартовый комментарий — к первой инструкции
      header = [];
    }
    if (!e) continue;                                                // строка до начала записи — не принадлежит записи
    cur = { addr, len: 0, kind: !text || DATA_RE.test(text) ? 'data' : 'code', text, comment: cmt ? [cmt] : [], mid: [], entry: ctl === '*', label: null };
    if (pend) { if (pend.label) cur.label = pend.label; if (pend.entry) cur.entry = true; pend = null; }
    if (mid.length) { cur.mid = mid; mid = []; }
    e.lines.push(cur);
  }
  if (!e) return;
  if (mid.length) e.endComment = paragraphs(mid);                      // `;`-строки после последней инструкции — конечный комментарий
  if (e.lines[0].label) e.label = e.lines[0].label;
  groupComments(e.lines);                                            // комментарии в { … } на несколько инструкций
}

// комментарий в { … } общий для нескольких инструкций: текст — первой из них
function groupComments(lines) {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.comment.length) continue;
    let text = l.comment.join(' ');
    if (!text.startsWith('{')) continue;
    text = text.replace(/^\{\s?/, '');
    let depth = 1;
    while (depth > 0 && i + 1 < lines.length) {
      i++;
      const n = lines[i];
      for (const c of n.comment) depth += (c.match(/\{/g) || []).length - (c.match(/\}/g) || []).length;
      text += ' ' + n.comment.join(' ').replace(/\s*\}\s*$/, '');
      n.comment = [];
    }
    l.comment = [text];
  }
}

export function parseSkool(text) {
  const doc = { kind: 'skool', entries: [], bank: null, equs: [], labels: [], skipped: {}, warnings: [] };
  let block = [], include = true;
  const stack = [];
  const endBlock = () => {
    if (!block.length) return;
    if (block.some(l => TYPES.includes(l[0]))) parseEntry(doc, block);
    else for (const l of block) if (l[0] === '@') directive(doc, l.slice(1));
    block = [];
  };
  for (const raw of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (line[0] === '@') {                                           // блоки подстановок @isub+begin … @isub-end: «+» — только для ассемблера
      const m = /^(?:ofix|bfix|rfix|isub|ssub|rsub)([+-])(begin|else|end)(?:$|\s)/.exec(line.slice(1));
      if (m) {
        if (m[2] === 'begin') stack.push(m[1]);
        else if (m[2] === 'else' && stack.length) stack[stack.length - 1] = stack[stack.length - 1] === '+' ? '-' : '+';
        else if (m[2] === 'end') stack.pop();
        include = stack.every(s => s === '-');
        continue;
      }
    }
    if (!line) { if (include) endBlock(); continue; }
    if (include) block.push(line);
  }
  endBlock();
  for (let i = 0; i < doc.entries.length; i++) {                     // конец записи — начало следующей в том же банке
    const e = doc.entries[i], nx = doc.entries[i + 1];
    if (nx && nx.bank === e.bank && nx.addr > e.addr) e.end = nx.addr;
  }
  for (const e of doc.entries) if (e.label) doc.labels.push([e.addr, e.label, true]);
  for (const e of doc.entries) for (const l of e.lines) if (l.label) doc.labels.push([l.addr, l.label, l.entry]);
  return doc;
}

// длина строки данных по тексту DEFB/DEFW/DEFS/DEFM
function dataLen(text) {
  let m;
  if ((m = /^(?:DEFB|DB)\s+(.*)$/i.exec(text))) return m[1].split(',').length;
  if ((m = /^(?:DEFW|DW)\s+(.*)$/i.exec(text))) return m[1].split(',').length * 2;
  if ((m = /^DEFS\s+([^,]+)/i.exec(text))) { const n = skInt(m[1]); return Number.isNaN(n) ? 0 : n; }
  if ((m = /^(?:DEFM|DM)\s+(.*)$/i.exec(text))) {
    let n = 0, q = false;
    for (let i = 0; i < m[1].length; i++) {
      const c = m[1][i];
      if (q) { if (c === '\\') i++; else if (c === '"') q = false; else n++; }
      else if (c === '"') q = true;
      else if (/\d/.test(c) && (i === 0 || /[\s,]/.test(m[1][i - 1]))) n++;       // числовой элемент
    }
    return n;
  }
  return 0;
}

// длины строк записи: следующая строка; для последней — конец записи, текст DEFX или декодер по памяти
function measure(e, rd) {
  const L = e.lines;
  for (let i = 0; i < L.length; i++) {
    const l = L[i], nx = L[i + 1];
    let len = nx && nx.addr > l.addr && nx.addr - l.addr <= 4096 ? nx.addr - l.addr : 0;
    if (!len && e.end > l.addr && e.end - l.addr <= 4096) len = e.end - l.addr;
    if (!len) len = l.kind === 'data' ? dataLen(l.text) : rd ? decLen(rd, l.addr) : 0;
    l.len = len || 1;
  }
}

// ==========================================================================================
// чтение .ctl: блоки (строчные), субблоки B C S T W, комментарии D N E M R, циклы L, директивы @
// ==========================================================================================
export function parseCtl(text, env = {}) {
  const rd = env.rd || null;
  const doc = { kind: 'ctl', entries: [], bank: null, equs: [], labels: [], skipped: {}, warnings: [] };
  const rows = [];
  let last = null;                                                   // последняя строка-директива (для продолжений . и :)
  for (const raw of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line || '#%;'.includes(line[0])) continue;
    if ((line[0] === '.' || line[0] === ':') && last) { const m = /^(\S+)\s+(.*)$/.exec(line.slice(1).trim()); last.par.push([line[0] === ':' ? 1 : 0, m ? m[2].trim() : '']); continue; }   // `: адрес текст`
    const c0 = line[0], body = line.slice(1).trim();
    if (!body || !' >bBcCDEgiLMNRsStTuwW@'.includes(c0)) { doc.warnings.push(line); continue; }
    const sp = unq(body, ' '), head = sp < 0 ? body : body.slice(0, sp), txt = sp < 0 ? '' : body.slice(sp + 1).trim();
    const params = head.split(',').map(s => s.trim());
    const addr = skInt(params[0]);
    if (Number.isNaN(addr)) { doc.warnings.push(line); continue; }
    let len = 0, count = 0;
    const subs = [];
    for (let i = 1; i < params.length; i++) {                       // первый параметр — длина (для L — интервал), далее — поддлины с «*k»
      if (i === 1) len = ctlInt(params[i]) || 0;
      else if (c0 === 'L' && i === 2) count = ctlInt(params[i]) || 0;
      else if (c0 !== 'L' && c0 !== 'M') {
        const m = /^(.*?)\*(\d+)$/.exec(params[i]);
        const rep = m ? +m[2] : 1, spec = m ? m[1] : params[i];
        for (let k = 0; k < rep; k++) for (const s of (c0 === 'C' ? [spec] : spec.split(':'))) { const n = ctlInt(s) || 0; subs.push(n); if (c0 !== 'S') len += n; }
      }
    }
    rows.push(last = { ctl: c0, addr, len, count, subs, text: txt, par: [] });
  }
  // границы блоков — адреса строк-типов (строчные буквы)
  const starts = [...new Set(rows.filter(r => TYPES.includes(r.ctl)).map(r => r.addr))].sort((a, b) => a - b);
  const entries = starts.map(s => ({ kind: 'ctl', type: 'b', bank: null, addr: s, end: null, label: null, title: '', desc: [], regs: [], start: [], endComment: [], lines: [] }));
  entries.forEach((e, i) => { e.end = i + 1 < entries.length ? entries[i + 1].addr : null; });
  const entryOf = a => { for (let i = entries.length - 1; i >= 0; i--) if (entries[i].addr <= a) return entries[i]; return null; };
  const parText = r => { const out = [r.text]; for (const [k, t] of r.par) { if ((k || !out.length) && t) out.push(t); else out[out.length - 1] = (out[out.length - 1] + ' ' + t).trim(); } return out.filter(Boolean); };
  const midBy = new Map(), commBy = new Map();                       // адрес → [абзац] / комментарий субблока
  const specs = [];                                                  // субблоки и циклы
  let bank = null;
  for (const r of rows) {
    if (r.ctl === '@') {
      if (r.text.startsWith('label=')) { const v = r.text.slice(6).trim(); doc.labels.push([r.addr, v.startsWith('*') ? v.slice(1) : v, v.startsWith('*')]); }
      else { const q = directive(doc, r.text); if (q && q.label) doc.labels.push([r.addr, q.label, q.entry]); if (doc.bank !== bank) bank = doc.bank; }
      continue;
    }
    const e = entryOf(r.addr);
    if (!e) continue;
    if (TYPES.includes(r.ctl)) { e.type = r.ctl; e.title = r.text; e.bank = bank; }
    else if (r.ctl === 'D') e.desc.push(...parText(r));
    else if (r.ctl === 'R') {
      const p = parText(r), m = /^(\S+)\s*(.*)$/.exec(p[0] || '');
      if (m) {
        const ci = m[1].indexOf(':');
        const mode = ci >= 0 ? (m[1][0].toUpperCase() === 'O' ? 'O' : 'I') : (e.regs.length ? e.regs[e.regs.length - 1][2] : 'I');
        e.regs.push([ci >= 0 ? m[1].slice(ci + 1) : m[1], [m[2], ...p.slice(1)].join(' ').trim(), mode]);
      }
    }
    else if (r.ctl === 'N') { const p = parText(r); if (r.addr === e.addr) e.start.push(...p); else midBy.set(r.addr, (midBy.get(r.addr) || []).concat(p)); }
    else if (r.ctl === 'E') e.endComment.push(...parText(r));
    else if (r.ctl === 'M' || r.ctl === 'L') specs.push({ addr: r.addr, end: r.addr + r.len, ctl: r.ctl, count: r.count, subs: [], text: r.text });
    else if (r.ctl !== '>') { specs.push({ addr: r.addr, end: r.len ? r.addr + r.len : null, ctl: r.ctl, subs: r.subs }); if (r.text) commBy.set(r.addr, r.text); }
  }
  for (const L of specs.filter(s => s.ctl === 'L')) {                // цикл: субблоки и комментарии интервала повторяются count раз
    const span = L.end - L.addr;
    if (!span || L.count < 2) continue;
    for (let k = 1; k < L.count; k++) {
      for (const s of specs.filter(s => s !== L && s.ctl !== 'L' && s.addr >= L.addr && s.addr < L.end)) specs.push({ ...s, addr: s.addr + k * span, end: s.end ? s.end + k * span : null });
      for (const [a, p] of midBy) if (a >= L.addr && a < L.end) midBy.set(a + k * span, (midBy.get(a + k * span) || []).concat(p));
    }
  }
  specs.sort((a, b) => a.addr - b.addr);
  for (const e of entries) {                                         // строки: код/данные по типу блока и субблокам
    const mine = specs.filter(s => s.ctl !== 'L' && s.addr >= e.addr && (e.end === null || s.addr < e.end));
    const codeDefault = e.type === 'c';
    const lastSpec = a => { let s = null; for (const x of mine) { if (x.addr > a) break; if (x.ctl !== 'M') s = x; } return s; };
    const pts = [...new Set([e.addr, ...mine.map(s => s.addr)].filter(x => x !== null && x >= e.addr && (e.end === null || x < e.end)))].sort((x, y) => x - y);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = i + 1 < pts.length ? pts[i + 1] : e.end;
      const s = lastSpec(a), ctl = s ? s.ctl : null;
      const kind = ctl === 'C' || (ctl === ' ' ? codeDefault : codeDefault && ctl === null) ? 'code' : 'data';
      const comment = commBy.get(a) || '', mid = midBy.get(a) || [];
      if (b === null) { e.lines.push({ addr: a, len: rd ? (kind === 'code' ? decLen(rd, a) : 1) : 1, kind, text: '', comment: comment ? [comment] : [], mid, entry: a === e.addr, label: null }); break; }
      if (kind === 'code') {
        const subs = s && s.ctl === 'C' ? s.subs : [];
        for (let k = 0, x = a; x < b; k++) {                            // длины инструкций: поддлины C, декодер по памяти или до конца сегмента
          const len = Math.min(b - x, subs.length ? subs[k % subs.length] : rd ? decLen(rd, x) : b - x) || 1;
          e.lines.push({ addr: x, len, kind, text: '', comment: comment && x === a ? [comment] : [], mid: midBy.get(x) || [], entry: x === a, label: null });
          x += len;
        }
      } else e.lines.push({ addr: a, len: b - a, kind, text: '', comment: comment ? [comment] : [], mid, entry: a === pts[i], label: null });
    }
    for (const m of mine.filter(s => s.ctl === 'M')) for (const l of e.lines) if (l.addr >= m.addr && l.addr < m.end && !l.comment.length) l.comment = [m.text];
  }
  for (const [a, name, entry] of doc.labels) {                       // метки: началу записи — имя, строке — метка/точка входа
    const e = entryOf(a);
    if (!e) continue;
    if (a === e.addr) { e.label = name; e.lines.length && (e.lines[0].entry = true); continue; }
    const l = e.lines.find(x => x.addr === a);
    if (l) { l.label = name; if (entry) l.entry = true; }
  }
  doc.entries = entries;
  return doc;
}

// ==========================================================================================
// текст SkoolKit → читаемый: HTML-сущности и макросы (#REGa, #N(…)($), #R32768, #CHR(), #SYSVAR(), графика)
// ==========================================================================================
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const GRAPHIC = new Set(['UDG', 'UDGARRAY', 'UDGTABLE', 'FONT', 'SCR', 'FRAMES', 'COPY', 'OVER', 'PLOT', 'AUDIO']);
// закрывающая скобка для открывающей в s[i-1] (вне кавычек, с вложенностью)
function closeParen(s, i) {
  let q = false, d = 1;
  for (; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === '"') q = false; }
    else if (c === '"') q = true;
    else if (c === '(') d++;
    else if (c === ')' && --d === 0) return i;
  }
  return -1;
}
export function cleanComment(text, ctx = {}) {
  if (!text) return '';
  const s = String(text)
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => cp(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => cp(+d))
    .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENT ? ENT[n.toLowerCase()] : m));
  const addrName = v => Number.isNaN(v) ? '' : (ctx.label && ctx.label(v)) || '$' + v.toString(16).toUpperCase().padStart(4, '0');
  let out = '', i = 0;
  while (i < s.length) {
    if (s[i] !== '#') { out += s[i++]; continue; }
    const reg = /^#REG([a-z]{1,3}'?)/i.exec(s.slice(i));
    if (reg) { out += reg[1].toUpperCase(); i += reg[0].length; continue; }
    const m = /^#([A-Za-z]+)/.exec(s.slice(i));
    if (!m) { out += s[i++]; continue; }
    const name = m[1].toUpperCase();
    i += m[0].length;
    let args = null;
    if (s[i] === '(') { const e = closeParen(s, i + 1); if (e > 0) { args = s.slice(i + 1, e); i = e + 1; } }
    let rep = '';
    if (name === 'R') {
      if (args === null) { const a = /^(\$?[0-9a-f]+)/i.exec(s.slice(i)); if (a) { i += a[1].length; rep = addrName(skInt(a[1])); } }
      else rep = addrName(skInt(args.split(',')[0].trim()));
    } else if (name === 'N' && args !== null) {
      let fmt = '';
      if (s[i] === '(') { const e = closeParen(s, i + 1); if (e > 0) { fmt = s.slice(i + 1, e); i = e + 1; } }
      const p = args.split(','), v = skInt(p[0].trim()), w = +p[1] || 0;
      if (!Number.isNaN(v)) rep = fmt === 'd' ? String(v) : (fmt === '$' || fmt === '0x' ? fmt : '') + v.toString(16).toUpperCase().padStart(w, '0');
    } else if (name === 'CHR' && args !== null) { const v = skInt(args.split(',')[0].trim()); rep = !Number.isNaN(v) && ctx.ch ? `'${ctx.ch(v)}'` : ''; }
    else if (name === 'SYSVAR') rep = args ? args.trim() : '';
    else if (GRAPHIC.has(name)) rep = T('[графика]');
    else if (name === 'HTML' || name === 'RAW') rep = (args || '').replace(/<[^>]+>/g, '');
    else if (name === 'PEEK') rep = 'PEEK';
    out += rep;                                                     // прочие макросы (#VERSION, #CALL…) — убрать
  }
  return out.replace(/\*([^*\s][^*]*?)\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();
}

// ==========================================================================================
// модель → аннотации zxdbg. env: { map: [4 страницы], rd: логический адрес → байт (длины и недокументированные коды) }
// ==========================================================================================
export function skoolAnnotations(doc, env = {}) {
  const map = env.map || [], rd = env.rd || null;
  if (doc.kind === 'skool') for (const e of doc.entries) measure(e, rd);
  const A = { labels: [], comments: [], code: [], data: [], functions: [], equs: doc.equs || [], skipped: doc.skipped || {}, warnings: doc.warnings || [],
    stats: { entries: doc.entries.length, code: 0, data: 0, titles: 0 } };
  const pageOf = (e, a) => a >= 0xC000 && e.bank !== null ? e.bank : a < 0x4000 ? map[0] : a < 0x8000 ? 5 : a < 0xC000 ? 2 : map[3];
  const physOf = (e, a) => { const pg = pageOf(e, a); return pg === undefined || pg === null ? null : (pg << PAGE_SHIFT) | (a & PM); };
  const names = new Map();
  for (const [a, n] of doc.labels || []) if (!names.has(a)) names.set(a, n);
  const cl = t => cleanComment(t, { label: a => names.get(a) || SYSVAR_BY_ADDR.get(a) || null, ch: a => rd ? zxChar(rd(a) & 0x7F) : null });
  for (const e of doc.entries) {
    const hasCode = e.lines.some(l => l.kind === 'code');
    const ph0 = physOf(e, e.addr);
    const title = e.title && !GENERIC_TITLE.test(e.title) ? cl(e.title) : '';
    const desc = e.desc.map(cl).filter(Boolean);
    const regs = { in: e.regs.filter(r => r[2] !== 'O').map(([n, d]) => [n, cl(d)]), out: e.regs.filter(r => r[2] === 'O').map(([n, d]) => [n, cl(d)]) };
    if (e.label && ph0 !== null) A.labels.push([ph0, e.label]);
    if (hasCode) {
      A.stats.code++;
      if (ph0 !== null && (title || desc.length)) {
        A.stats.titles++;
        A.functions.push({ phys: ph0, name: e.label || null, source: 'skool', title, summary: desc.join('\n'), inputs: Object.fromEntries(regs.in), outputs: Object.fromEntries(regs.out), accepted: true });
      }
    } else A.stats.data++;
    const head = hasCode ? '' : [title, ...desc].filter(Boolean).join(' ');       // описание блока данных — комментарием к первой строке
    let prev = null;
    for (const l of e.lines) {
      const ph = physOf(e, l.addr);
      if (ph === null) continue;
      if (l.label) A.labels.push([ph, l.label]);
      const cmt = cl([l === e.lines[0] ? head : '', l.comment.join(' '), ...l.mid].filter(Boolean).join(' — '));
      if (cmt) A.comments.push([ph, cmt]);
      // DEFB внутри записи кода: недокументированный код, который SkoolKit не декодирует, — остаётся кодом
      let kind = l.kind;
      if (kind === 'data' && hasCode && rd) { try { const d = decode(l.addr, rd); if (d.len === l.len && d.undoc) kind = 'code'; } catch { /* не код */ } }
      if (kind === 'code') { if (!prev || l === e.lines[0] || l.entry || l.label || prev.kind !== 'code' || TERMINAL.test(prev.text)) A.code.push(ph); }
      else for (let i = 0; i < l.len && (l.addr + i & PM) >= (l.addr & PM); i++) A.data.push(ph + i);
      prev = l;
    }
  }
  for (const [a, n] of doc.labels || []) {                           // метки вне строк (ctl)
    const e = doc.entries.find(x => x.addr <= a && (x.end === null || a < x.end));
    const ph = physOf(e || { bank: null }, a);
    if (ph !== null && !A.labels.some(x => x[0] === ph && x[1] === n)) A.labels.push([ph, n]);
  }
  return A;
}

// директивы SkoolKit, у которых в zxdbg нет соответствия (подстановки ассемблера, правка байтов); служебные не в счёт
const TRIVIAL = new Set(['start', 'end', 'org', 'keep', 'nowarn', 'refs', 'ignoreua', 'remote', 'writer', 'assemble', 'expand', 'replace', 'if(', 'isub', 'ssub', 'rsub', 'ofix', 'bfix', 'rfix', 'label', 'bank']);
export function skoolLost(doc) {
  return Object.entries(doc.skipped || {}).filter(([k]) => !TRIVIAL.has(k)).map(([k, v]) => `${k === 'bank,file' ? T('@bank с файлом (подгрузка банка из другого .skool)') : '@' + k}: ${v}`).join(', ');
}

// .ref (настройки skool2html) → текст POK: секции [Poke:id:Title] со строками «адрес,значение»;
// префиксы значения: `>` — двухбайтовое (младший байт первый), `&` — адрес и значение поменяны местами
export function refToPok(text) {
  const out = [];
  let title = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const sec = /^\[Poke:([^:\]]*):([^\]]*)\]\s*$/.exec(line);
    if (sec) { title = sec[2].trim(); out.push('name: ' + title); continue; }
    if (line.startsWith('[')) { title = null; continue; }
    if (title === null || !line) continue;
    const m = /^([>&!]?)\s*(\$?\d+)\s*,\s*(\$?\d+)(?:\s*,\s*(\$?\d+))?\s*$/.exec(line);
    if (!m) continue;
    let a = skInt(m[2]), v = skInt(m[3]);
    if (m[1] === '&') [a, v] = [v, a];
    if (m[1] === '!') continue;                                         // процедура Interface 2 — не пок
    out.push(`Y ${a},${v & 255}`);
    if (m[1] === '>' || m[4] !== undefined) out.push(`Y ${a + 1},${(m[1] === '>' ? v >> 8 : skInt(m[4])) & 255}`);
  }
  return out.join('\n');
}

// ==========================================================================================
// экспорт: программа zxdbg → записи; запись .skool и .ctl
// ==========================================================================================
// инструкция в записи SkoolKit (десятичные числа, абсолютные цели JR/DJNZ); null — форма, которую SkoolKit не собирает
export function skoolInstr(d, o = {}) {
  const ddcbRot = d.undoc && d.idx && d.ops[0] && d.ops[0].k === 'mix' && d.ops[1] && d.ops[1].k === 'r8' && /^(rlc|rrc|rl|rr|sla|sra|sll|srl)$/.test(d.mnem);   // RLC (IX+d),B — SkoolKit собирает
  if (d.undoc && d.mnem !== 'sll' && !ddcbRot) return null;
  const num = (v, w) => o.hex ? '$' + (v & 0xFFFF).toString(16).toUpperCase().padStart(w, '0') : String(v & 0xFFFF);
  const IX = d.idx === 2 ? 'IY' : 'IX';
  const bitOp = d.mnem === 'bit' || d.mnem === 'res' || d.mnem === 'set';
  if (d.ops.some(op => /^i[xy][hl]$/.test(op.text || ''))) return null;
  const ops = d.ops.map((op, i) => {
    switch (op.k) {
      case 'n': return bitOp && i === 0 ? String(op.val) : num(op.val, 2);
      case 'nn': return num(op.val, d.mnem === 'rst' ? 2 : 4);
      case 'rel': return num(op.to, 4);
      case 'mnn': return `(${num(op.val, 4)})`;
      case 'mix': return `(${IX}${op.disp < 0 ? '-' : '+'}${Math.abs(op.disp)})`;
      case 'port': return `(${op.val})`;
      case 'cc': return op.text.toUpperCase();
      default: return op.text.toUpperCase();
    }
  }).join(',');
  return d.mnem.toUpperCase() + (ops ? ' ' + ops : '');
}

// уникальное имя метки SkoolKit: [A-Za-z_][A-Za-z0-9_]*, не совпадает с регистром
function skoolName(base, used) {
  let n = String(base).replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(n)) n = '_' + n;
  if (!used.has(n.toLowerCase())) { used.add(n.toLowerCase()); return n; }
  let i = 2;
  while (used.has((n + '_' + i).toLowerCase())) i++;
  used.add((n + '_' + i).toLowerCase());
  return n + '_' + i;
}
const wrap = (text, w) => { const out = []; for (const p of String(text).split('\n')) { let cur = ''; for (const w2 of p.split(/\s+/).filter(Boolean)) { if (cur && cur.length + 1 + w2.length > w) { out.push(cur); cur = w2; } else cur = cur ? cur + ' ' + w2 : w2; } out.push(cur); } return out; };

// ctx: { mem, ramPages, pageCode: Map(page→карта кода), pageData: Map(page→карта данных), label(page,off), comment(phys), fnInfo(phys),
//        userData: Set(phys), userLabelsIn(page), fnEntriesIn(page) }  → [{ page, bank, type, addr, label, title, desc, regs, lines }]
export function buildBlocks(ctx, prog, opts = {}) {
  const { mem } = ctx;
  const pages = opts.pages || [...Array(ctx.ramPages).keys()];
  const used = new Set(['a', 'b', 'c', 'd', 'e', 'h', 'l', 'i', 'r', 'f', 'bc', 'de', 'hl', 'sp', 'ix', 'iy', 'af', 'ixh', 'ixl', 'iyh', 'iyl']);
  const nameOf = n => n ? skoolName(n, used) : null;
  const labelOf = (p, off) => (ctx.label && ctx.label(p, off)) || (ctx.fnInfo && ctx.fnInfo(p * PAGE + off) || {}).name || null;
  const isPrint = v => v >= 32 && v <= 126 && v !== 34 && v !== 92;      // " и \\ — разделители/экранирование в DEFM
  const out = [];
  // адреса, которым нужны метки: цели переходов/вызовов, (nn) и 16-битные константы — внутри своей страницы и
  // в фиксированных окнах $4000/$8000 (они одни на все банки); вызовы ПЗУ — именами рутин через @equ
  const needBy = new Map(), equs = new Map();
  for (const p of new Set(pages)) {
    const bm = ctx.pageCode.get(p);
    if (!bm) continue;
    const base = p * PAGE, org = p === 5 ? 0x4000 : p === 2 ? 0x8000 : 0xC000, rd = a => mem[base | (a & PM)];
    for (let o = 0; o < PAGE; o++) {
      if (!(bm[o >> 3] >> (o & 7) & 1)) continue;
      const d = decode(org | o, rd);
      if (o + d.len > PAGE) continue;
      const refs = [];
      if (d.target !== null && !d.indirect && d.mnem !== 'rst') refs.push(d.target);
      if (d.memAddr !== null) refs.push(d.memAddr);
      for (const op of d.ops) if (op.k === 'nn') refs.push(op.val);
      for (const a of refs) {
        const q = a < 0x4000 ? null : a < 0x8000 ? 5 : a < 0xC000 ? 2 : p;
        if (q !== null && pages.includes(q)) { if (!needBy.has(q)) needBy.set(q, new Set()); needBy.get(q).add(a & PM); }
        else if (a < 0x4000 && ctx.romLabel && !equs.has(a)) { const n = ctx.romLabel(a); if (n) equs.set(a, nameOf(n.replace(/[^A-Za-z0-9_]/g, '_'))); }
      }
    }
  }
  for (const p of [5, 2, ...pages]) {
    if (!pages.includes(p) || out.some(b => b.page === p)) continue;
    const base = p * PAGE, org = p === 5 ? 0x4000 : p === 2 ? 0x8000 : 0xC000;
    let nonzero = 0;
    for (let i = 0; i < PAGE; i++) if (mem[base + i]) nonzero++;
    if (!nonzero) continue;
    const bm = ctx.pageCode.get(p) || null, dm = ctx.pageData ? ctx.pageData.get(p) : null;
    const pg = bm ? prog.page(p) : { owner: new Map(), byEntry: new Map() };
    const isCode = off => !!bm && (bm[off >> 3] >> (off & 7) & 1) && !ctx.userData?.has(base + off);
    const isData = off => !!ctx.userData?.has(base + off) || (!!dm && (dm[off >> 3] >> (off & 7) & 1));
    const rd = a => mem[base | (a & PM)];
    const bytes = (off, n) => Array.from(mem.subarray(base + off, base + off + n)).join(',');
    const cmtAt = off => ctx.comment ? ctx.comment(base + off) || '' : '';
    const userSet = new Set(ctx.userLabelsIn ? ctx.userLabelsIn(p) : []);
    const fnSet = new Set(ctx.fnEntriesIn ? ctx.fnEntriesIn(p) : []);
    const need = needBy.get(p) || new Set();
    const auto = new Map();
    const nameFor = (off, force) => { if (auto.has(off)) return auto.get(off); const n = nameOf(named(off) || (force ? `L${p}_${off.toString(16)}` : null)); if (n) auto.set(off, n); return n; };   // force — имя началу блока
    const taken = new Set();
    const labelAt = off => { if (taken.has(off)) return null; taken.add(off); return nameFor(off); };
    const isEntry = off => pg.byEntry.has(base + off) || fnSet.has(off);
    const blockHead = off => {
      const fi = ctx.fnInfo ? ctx.fnInfo(base + off) : null, f = pg.owner.get(off);
      const r = f && f.insns.length ? prog.regs(f) : null;
      return { title: fi && fi.title ? fi.title : '', desc: fi && fi.summary ? String(fi.summary).split('\n').map(s => s.trim()).filter(Boolean) : [],
        regs: r && r.in.length + r.out.length <= 8 ? [...r.in.map(x => ['I', x]), ...r.out.filter(x => !x.includes('(')).map(x => ['O', x])] : [] };
    };
    const blocks = [];
    const named = off => labelOf(p, off) || (need.has(off) ? `L${p}_${off.toString(16)}` : null);   // имя по адресу: метка, символ, функция, авто
    let off = 0;
    while (off < PAGE) {
      if (isCode(off)) {                                                    // запись кода — до первого байта не-кода
        const start = off, lines = [];
        while (off < PAGE && isCode(off)) {
          const lab = labelAt(off), cm = cmtAt(off);
          let d = decode(org | off, rd);
          let k = 0;
          while (k < 4 && (mem[base + off + k] === 0xDD || mem[base + off + k] === 0xFD)) k++;
          const extra = k - (d.waste ? 0 : 1);                              // лишние префиксы DD/FD — отдельной строкой байтов
          if (extra > 0) { lines.push({ addr: org | off, len: extra, kind: 'data', text: 'DEFB ' + bytes(off, extra), comment: lab ? '' : cm, label: lab, entry: false }); off += extra; d = decode(org | off, rd); }
          if (off + d.len > PAGE) { lines.push({ addr: org | off, len: PAGE - off, kind: 'data', text: 'DEFB ' + bytes(off, PAGE - off), comment: cm, label: lab, entry: false }); off = PAGE; break; }
          const text = skoolInstr(d, opts);
          lines.push({ addr: org | off, len: d.len, kind: text === null ? 'data' : 'code', text: text === null ? 'DEFB ' + bytes(off, d.len) : text, comment: extra > 0 ? '' : cm, label: extra > 0 ? labelAt(off) : lab, entry: isEntry(off) && text !== null, flow: d.flow, target: d.target, d: text === null ? null : d });
          off += d.len;
        }
        blocks.push({ page: p, bank: p === 5 || p === 2 ? null : p, type: 'c', addr: org | start, label: nameFor(start, true), ...blockHead(start), lines });
        continue;
      }
      const start = off;                                                    // данные и неизвестные байты — до кода или следующей метки
      let end = off;
      while (end < PAGE && !isCode(end) && (end === off || !(userSet.has(end) || fnSet.has(end)))) end++;
      const lines = [];
      let known = true;
      while (off < end) {
        const lab = labelAt(off), cm = cmtAt(off);
        let lim = end;                                                      // не пересекать следующую метку внутри данных
        for (let x = off + 1; x < end; x++) if (userSet.has(x) || fnSet.has(x) || need.has(x)) { lim = x; break; }
        const v = mem[base + off];
        let n = 1; while (off + n < lim && mem[base + off + n] === v) n++;
        let text;
        if (n >= 16) text = `DEFS ${n}${v ? ',' + v : ''}`;
        else {
          let s = 0; while (off + s < lim && isPrint(mem[base + off + s]) && s < 64) s++;
          if (s >= 4) { text = 'DEFM "' + Array.from(mem.subarray(base + off, base + off + s), c => String.fromCharCode(c)).join('') + '"'; n = s; }
          else { n = Math.min(8, lim - off); text = 'DEFB ' + bytes(off, n); }
        }
        for (let i = 0; i < n; i++) if (!isData(off + i)) known = false;
        lines.push({ addr: org | off, len: n, kind: 'data', text, comment: cm, label: lab, entry: false });
        off += n;
      }
      const type = !known ? 'u' : lines.every(l => l.text.startsWith('DEFS')) ? 's' : lines.every(l => l.text.startsWith('DEFM')) ? 't' : 'b';
      blocks.push({ page: p, bank: p === 5 || p === 2 ? null : p, type, addr: org | start, label: nameFor(start, true), ...blockHead(start), lines });
    }
    out.push(...blocks);
  }
  if (equs.size && out.length) out[0].equs = [...equs];          // директивы @equ — перед первой записью
  return out;
}

// записи → текст .skool (SkoolKit 10.1): @start/@org, записи через пустую строку, заголовок секциями, @label=, `c49152 LD A,1 ; комментарий`
export function writeSkool(blocks, opts = {}) {
  const A = a => opts.hex ? '$' + a.toString(16).toUpperCase().padStart(4, '0') : String(a);
  const out = ['@start', '@org'];
  let page = null, bank;
  blocks.forEach((b, bi) => {
    if (b.page !== page) {
      page = b.page;
      // @bank+N, @org: следующая строка снова адресуется в $C000 выбранного банка (иначе skool2bin выкладывает банки подряд)
      if (b.bank !== bank) { if (b.bank !== null && b.bank !== undefined) out.push('@bank=' + b.bank, '@org'); bank = b.bank; }
    }
    if (bi) out.push('');
    if (b.equs) for (const [a, n] of b.equs) out.push('@equ=' + n + '=' + a);
    let sec = 0;
    const sep = n => { while (sec < n) { out.push(';'); sec++; } };
    if (b.title) { for (const l of wrap(b.title, 76)) out.push('; ' + l); sec = 0; }
    if (b.desc && b.desc.length) { sep(1); b.desc.forEach((p, i) => { if (i) out.push('; .'); for (const l of wrap(p, 76)) out.push('; ' + l); }); sec = 1; }
    if (b.regs && b.regs.length) { sep(2); const all = b.regs.map(r => r[0] + ':' + r[1]); const w = Math.max(...all.map(x => x.length)); for (const x of all) out.push(('; ' + x.padEnd(w)).trimEnd()); sec = 2; }
    if (b.start && b.start.length) { sep(3); b.start.forEach((p, i) => { if (i) out.push('; .'); for (const l of wrap(p, 76)) out.push('; ' + l); }); sec = 3; }
    if (b.label) out.push('@label=' + b.label);
    const W = Math.min(40, Math.max(14, ...b.lines.map(l => l.text.length)));
    b.lines.forEach((l, i) => {
      if (i && l.label) out.push('@label=' + l.label);
      out.push(((i ? l.entry ? '*' : ' ' : b.type) + A(l.addr) + ' ' + (l.comment ? l.text.padEnd(W) + ' ; ' + l.comment : l.text)).replace(/\s+$/, ''));
    });
  });
  return out.join('\n') + '\n';
}

// записи → .ctl в формате skool2ctl: границы и типы блоков, титулы, описания, регистры, комментарии строк
export function writeCtl(blocks, opts = {}) {
  const A = a => opts.hex ? '$' + a.toString(16).toUpperCase().padStart(4, '0') : String(a);
  blocks = blocks.filter(b => b.type !== 'i' && (b.bank === null || b.bank === opts.bank));   // текущее окно 64K: sna2skool применяет ctl к одной странице
  if (!blocks.length) return '';
  const out = [`@ ${A(blocks[0].addr)} start`, `@ ${A(blocks[0].addr)} org`];
  for (const b of blocks) {
    out.push((b.type + ' ' + A(b.addr) + (b.title ? ' ' + b.title : '')).trimEnd());
    for (const p of b.desc || []) out.push(`D ${A(b.addr)} ${p}`);
    for (const [pre, n] of b.regs || []) out.push(`R ${A(b.addr)} ${pre}:${n}`);
    for (const p of b.start || []) out.push(`N ${A(b.addr)} ${p}`);
    if (b.type === 'c') { for (const l of b.lines) if (l.comment && l.kind === 'code') out.push(`C ${A(l.addr)},${l.len} ${l.comment}`); }
    else if (b.lines.length) {
      const L = b.lines, len = L[L.length - 1].addr + L[L.length - 1].len - L[0].addr;
      out.push(`${b.type === 't' ? 'T' : b.type === 's' ? 'S' : b.type === 'w' ? 'W' : 'B'} ${A(b.addr)},${len}${L[0].comment ? ' ' + L[0].comment : ''}`);
    }
  }
  return out.join('\n') + '\n';
}
