import { T } from './i18n.js';
// Экспорт аннотированного листинга: собираемый исходник (sjasmplus), таблица меток (.sym),
// skool-файл (SkoolKit) и импорт меток/комментариев (EQU-файлы, sjasmplus SLD, DeZog .list, skool).
import { decode, format, assemble } from './disasm.js';
import { PAGE, PAGE_SHIFT } from './consts.js';
import { ROM48_LABELS } from './romlabels.js';

const PM = PAGE - 1;
const h4 = v => '$' + (v & 0xFFFF).toString(16).padStart(4, '0');
const h2 = v => '$' + (v & 0xFF).toString(16).padStart(2, '0');
const isPrint = v => v >= 32 && v <= 126;
const ROM_ADDR = new Map(Object.entries(ROM48_LABELS).map(([a, n]) => [n, +a]));     // имя рутины ПЗУ → адрес (для проверочной сборки)
// уникальное имя метки
function uniqName(base, used) {
  let n = (base || 'lbl').replace(/[^\w.@?$]/g, '_');
  if (!/^[A-Za-z_.@?$]/.test(n)) n = '_' + n;
  if (!used.has(n)) { used.add(n); return n; }
  let i = 2;
  while (used.has(n + '_' + i)) i++;
  used.add(n + '_' + i);
  return n + '_' + i;
}

// ctx: { name, mem, romBase, ramPages, pageCode: Map(page→bitmap), pageData, label(page,off), comment(phys), fnInfo(phys), vars: Map(phys→{name}), out }
// → { text, bins: [{ file, addr, size }], stats }
export function exportAsm(ctx, opts = {}) {
  const { mem, romBase } = ctx;
  const pages = opts.pages || [...Array(ctx.ramPages).keys()];
  const used = new Set(['a', 'b', 'c', 'd', 'e', 'h', 'l', 'i', 'r', 'f', 'ix', 'iy', 'sp', 'af', 'bc', 'de', 'hl']);
  const out = [];
  const bins = [];
  const now = new Date().toISOString().slice(0, 10);
  out.push(T("; zxdbg: дизасемблирование {0}  ({1})", (ctx.name), (now)));
  out.push(T("; аннотации: {0}", (ctx.stats ? Object.entries(ctx.stats).map(([k, v]) => v ? `${k} ${v}` : '').filter(Boolean).join(', ') : '—')));
  out.push(T('; Формат: sjasmplus. Секции банков следуют в порядке $4000/$8000/$C000; после каждой —'));
  out.push(T('; заполнение до границы 16K и savebin банка. Метки: пользовательские → символы → функции (ИИ) → авто L<банк>_<адрес>.'));
  out.push(T('    device zxspectrum48          ; плоское 64K-пространство внутри файла; банки — секциями org (см. savebin)'));
  out.push('');
  // EQU переменных
  const eq = [...(ctx.vars || new Map())].filter(([, v]) => v && v.name).sort((a, b) => a[0] - b[0]);
  const logicalOf = ph => { const pg = ph >> PAGE_SHIFT; return pg === 5 ? 0x4000 | (ph & PM) : pg === 2 ? 0x8000 | (ph & PM) : pg >= romBase ? (ph & PM) : 0xC000 | (ph & PM); };
  if (eq.length) { out.push(T('; ---- переменные')); for (const [ph, v] of eq) out.push(`${v.name.padEnd(28)} EQU ${h4(logicalOf(ph))}${v.comment ? '   ; ' + v.comment : ''}`); out.push(''); }
  let insTotal = 0, labTotal = 0, cmtTotal = 0;
  const order = [5, 2, ...pages.filter(p => p !== 5 && p !== 2)];
  for (const p of order) {
    if (!pages.includes(p)) continue;
    const base = p * PAGE;
    let nonzero = 0; for (let i = 0; i < PAGE; i++) if (mem[base + i]) nonzero++;
    if (!nonzero) { out.push(T("; ---- банк {0}: пустой", (p))); out.push(''); continue; }
    const win = p === 5 ? 1 : p === 2 ? 2 : 3, org = win * PAGE;
    const bm = ctx.pageCode.get(p) || null, dm = ctx.pageData ? ctx.pageData.get(p) : null;
    const isCode = off => !!bm && (bm[off >> 3] >> (off & 7) & 1) && !ctx.userData?.has(base + off);
    const rd = a => mem[base | (a & PM)];
    // 1. собрать все адреса, которым нужны метки
    const need = new Map();                       // off → приоритет (2 — обязательно имя: вход/метка пользователя, 1 — цель)
    for (let off = 0; off < PAGE; off++) {
      if (!isCode(off)) continue;
      const d = decode(org | off, rd);
      const la = d.flow === 'jcc' || d.flow === 'jmp' || d.flow === 'call' || d.flow === 'callcc' || d.flow === 'rst' ? d.target : null;
      if (la !== null && !d.indirect && la >= org && la < org + PAGE) need.set(la & PM, Math.max(need.get(la & PM) || 0, 1));
      if (d.memAddr !== null && d.memAddr >= org && d.memAddr < org + PAGE) need.set(d.memAddr & PM, Math.max(need.get(d.memAddr & PM) || 0, 1));
    }
    for (const off of ctx.userLabelsIn ? ctx.userLabelsIn(p) : []) need.set(off, 2);
    for (const off of ctx.fnEntriesIn ? ctx.fnEntriesIn(p) : []) need.set(off, Math.max(need.get(off) || 0, 2));
    // 2. имена
    const names = new Map();
    for (const [off, pri] of [...need].sort((a, b) => a[0] - b[0])) {
      const n = ctx.label(p, off);
      names.set(off, uniqName(n || `L${p}_${off.toString(16)}`, used));
      if (n) labTotal++;
    }
    const nameOf = la => names.get(la & PM) || h4(la);
    const nameOff = new Map([...names].map(([o, n]) => [n, o]));
    // метки на байтах внутри инструкции (самомодифицирующийся код пишет в операнды) — присваиванием адреса
    const innerLabels = (start, len) => { for (let i = 1; i < len; i++) { const nm = names.get(start + i); if (nm) out.push(`${nm} = $ - ${len - i}`); } };
    out.push(T("; ---- банк {0} @ {1}", (p), (h4(org))));
    out.push(`    org ${h4(org)}`);
    let off = 0, emitted = 0;
    while (off < PAGE) {
      if (isCode(off)) {
        let d = decode(org | off, rd);
        let k = 0; while (k < 4 && (mem[base + off + k] === 0xDD || mem[base + off + k] === 0xFD)) k++;
        // формы без точной записи в ассемблере: ED-nop, недокументированные синонимы neg/reti/retn/im — байтами
        if ((d.len > 1 && d.mnem === 'nop') || (d.undoc && /^(neg|reti|retn|im)$/.test(d.mnem))) {
          const bs = []; for (let i = 0; i < d.len; i++) bs.push(h2(mem[base + off + i]));
          const nmR = names.get(off); if (nmR) out.push(`${nmR}:`);
          out.push(`    db ${bs.join(',')}`.padEnd(44) + T("; {0} (недок.)", (format(d, { hexStyle: '$' }).mnem.s)));
          innerLabels(off, d.len);
          off += d.len; emitted += d.len;
          if (opts.asserts && org + off < 0x10000) out.push(`    assert $ == ${h4(org + off)}`);
          continue;
        }
        // относительный переход за границу страницы (перенос PC через $FFFF) — нельзя выразить меткой: байтами
        if (d.ops.some(o => o.k === 'rel') && (d.target < org || d.target >= org + PAGE)) {
          const bs = []; for (let i = 0; i < d.len; i++) bs.push(h2(mem[base + off + i]));
          const nmR = names.get(off); if (nmR) out.push(`${nmR}:`);
          out.push(`    db ${bs.join(',')}`.padEnd(44) + T("; {0} (цель вне страницы: перенос PC)", (format(d, { hexStyle: '$' }).mnem.s)));
          innerLabels(off, d.len);
          off += d.len; emitted += d.len;
          if (opts.asserts && org + off < 0x10000) out.push(`    assert $ == ${h4(org + off)}`);
          continue;
        }
        // лишние префиксы DD/FD (не используемые инструкцией) — отдельными байтами, чтобы сборка была бит-в-бит
        const extra = k - (d.waste ? 0 : 1);
        const nm0 = names.get(off);
        if (nm0) out.push(`${nm0}:`);
        if (extra > 0) { out.push(`    db ${Array.from({ length: extra }, (_, i) => h2(mem[base + off + i])).join(',')}`); d = decode(org | off + extra, rd); off += extra; emitted += extra; insTotal++; }   // байты как в памяти (префиксы могут быть разными)
        const nm = names.get(off);
        if (nm && nm !== nm0) { out.push(`${nm}:`); }
        // комментарий функции перед входом
        const fi = ctx.fnInfo ? ctx.fnInfo(base + off) : null;
        if (fi && (fi.summary || fi.title) && nm) {
          out.push(`    ; ┌─ ${fi.name || nm}${fi.title ? ' — ' + fi.title : ''}${fi.proto ? '  [' + fi.proto + ']' : ''}`);
          if (fi.summary) for (const line of String(fi.summary).split('\n').slice(0, 12)) out.push(`    ; │ ${line}`);
          out.push('    ; └─' + (fi.source === 'ai' ? T(' (ИИ: ') + (fi.model || '') + ')' : ''));
        }
        const f = format(d, { label: a => (a >= org && a < org + PAGE ? names.get(a & PM) : null) || (a < 0x4000 && ctx.label(ctx.romBase, a)) || null, hexStyle: '$' });
        // (nn) вне страницы → $xxxx; внутри — имя
        const ops = f.ops.map(t => t.s).join(', ');
        // вызов/переход в ПЗУ: в экспорте имя рутин не определено — пишем адресом, имя — в комментарий
        const romName = d.target != null && d.target < 0x4000 && !(d.target >= org && d.target < org + PAGE) ? ctx.label(ctx.romBase, d.target) : null;
        // текст может собраться иначе, чем в памяти (ED 63 «ld (nn),hl» даёт короткую форму 22, ED 6B — 2A): такие — байтами
        let same = false;
        try { const ab = assemble(`${f.mnem.s} ${romName ? ops.replace(romName, h4(d.target)) : ops}`, org | off, name => nameOff.get(name) === undefined ? ROM_ADDR.get(name) : org | nameOff.get(name)); same = ab.length === d.len && ab.every((v, i) => v === mem[base + off + i]); } catch { same = false; }
        if (!same) {
          const bs = []; for (let i = 0; i < d.len; i++) bs.push(h2(mem[base + off + i]));
          out.push(`    db ${bs.join(',')}`.padEnd(44) + T("; {0} {1} (другая кодировка)", (f.mnem.s), (ops)));
          innerLabels(off, d.len);
          off += d.len; emitted += d.len; insTotal++;
          if (opts.asserts && org + off < 0x10000) out.push(`    assert $ == ${h4(org + off)}`);
          continue;
        }
        let line = `    ${f.mnem.s.padEnd(7)}${romName ? ops.replace(romName, h4(d.target)) : ops}${opts.addrComments ? '   ; @' + h4(org + off) : ''}`;
        const cmt = ctx.comment ? ctx.comment(base + off) : null;
        if (cmt) { line = line.padEnd(44) + '; ' + cmt; cmtTotal++; }
        out.push(line);
        insTotal++;
        // метки на байтах внутри инструкции (самомодифицирующийся код пишет в операнды) — присваиванием адреса
        innerLabels(off, d.len);
        off += d.len; emitted += d.len;
        if (opts.asserts && org + off < 0x10000) out.push(`    assert $ == ${h4(org + off)}`);
        continue;
      }
      // данные: до следующей инструкции кода; границы — не пересекать адреса с метками
      let end = off;
      while (end < PAGE && !isCode(end)) end++;
      let a = off;
      const labelOffs = [...names.keys()].filter(x => x >= off && x <= end).sort((x, y) => x - y);
      let li = 0;
      while (a < end) {
        while (li < labelOffs.length && labelOffs[li] <= a) li++;
        const nextL = li < labelOffs.length ? labelOffs[li] : end;
        const nm = names.get(a);
        if (nm) out.push(`${nm}:`);
        // нулевой прогон
        let z = 0; while (a + z < Math.min(end, nextL) && mem[base + a + z] === 0) z++;
        if (z >= 16) { out.push(`    ds ${z}`); a += z; emitted += z; if (opts.asserts && org + a < 0x10000) out.push(`    assert $ == ${h4(org + a)}`); continue; }
        // строка
        let s = 0; while (a + s < Math.min(end, nextL) && isPrint(mem[base + a + s]) && s < 64) s++;
        if (s >= 4) {
          let txt = '';
          for (let i = 0; i < s; i++) { const ch = String.fromCharCode(mem[base + a + i]); txt += ch === '"' || ch === '\\' ? '\\' + ch : ch; }
          const cm = ctx.comment ? ctx.comment(base + a) : null;
          out.push(`    db "${txt}"`.padEnd(44) + (cm ? '; ' + cm : T('; строка')));
          a += s; emitted += s;
          if (opts.asserts && org + a < 0x10000) out.push(`    assert $ == ${h4(org + a)}`);
          continue;
        }
        const n = Math.min(8, end - a, nextL - a);
        const bs = []; let asc = '';
        for (let i = 0; i < n; i++) { const v = mem[base + a + i]; bs.push(h2(v)); asc += isPrint(v) ? String.fromCharCode(v) : '.'; }
        const cm = ctx.comment ? ctx.comment(base + a) : null;
        out.push(`    db ${bs.join(',')}`.padEnd(44) + `; ${asc}${cm ? '  ' + cm : ''}${opts.addrComments ? ' @' + h4(org + a) : ''}`);
        if (cm) cmtTotal++;
        a += n; emitted += n;
        if (a >= nextL) li++;
        if (opts.asserts && org + a < 0x10000) out.push(`    assert $ == ${h4(org + a)}`);
      }
      off = end;
    }
    const pad = PAGE - emitted;
    if (pad > 0) out.push(`    ds ${pad}${pad > 0 ? T('   ; до границы банка') : ''}`);
    const file = `${ctx.name.replace(/\.[^.]+$/, '')}_b${p}.bin`;
    out.push(`    savebin "${file}", ${h4(org)}, $4000`);
    out.push('');
    bins.push({ file, addr: org, size: PAGE, page: p });
  }
  return { text: out.join('\n') + '\n', bins, stats: { ins: insTotal, labels: labTotal, comments: cmtTotal } };
}

// таблица меток в стиле sjasmplus (--sym / --exp): NAME: EQU 0xADDR
export function exportSym(ctx) {
  const lines = [T("; zxdbg: метки {0}", (ctx.name)), T("; формат: NAME: EQU 0xADDR (совместимо с sjasmplus --exp, DeZog, DeZog .list) ")];
  const entries = [];
  for (const [phys, name] of ctx.allLabels()) {
    const pg = phys >> PAGE_SHIFT, off = phys & PM;
    const la = pg === 5 ? 0x4000 | off : pg === 2 ? 0x8000 | off : pg >= ctx.romBase ? off : 0xC000 | off;
    entries.push([phys, name, la, pg]);
  }
  entries.sort((a, b) => a[2] - b[2] || a[3] - b[3]);
  for (const [phys, name, la, pg] of entries) lines.push(`${name}: EQU 0x${la.toString(16).padStart(4, '0').toUpperCase()}${pg < ctx.romBase && pg !== 5 && pg !== 2 ? `   ; bank ${pg}` : pg >= ctx.romBase ? '   ; ROM' : ''}`);
  return lines.join('\n') + '\n';
}

// skool-файл (SkoolKit): функции с заголовками, инструкции c<addr>, комментарии
export function exportSkool(ctx, prog) {
  const out = [];
  const pages = [...Array(ctx.ramPages).keys()];
  for (const p of [...new Set([5, 2, ...pages])]) {         // 5 и 2 — первыми (в 48K они всегда в окнах $4000/$8000), без повторов
    const pg = prog.page(p);
    if (!pg.haveCode) continue;
    for (const f of pg.funcs) {
      if (!f.insns.length) continue;
      out.push('');
      const nm = ctx.label(p, f.off) || `L${p}_${f.off.toString(16)}`;
      out.push(`; @label=${nm}`);
      out.push(`; b${f.entry - p * PAGE + (p === 5 ? 0x4000 : p === 2 ? 0x8000 : 0xC000)}: ${nm}`);
      const fi = ctx.fnInfo(f.entry);
      if (fi && (fi.title || fi.summary)) { out.push('; ' + (fi.title || nm)); if (fi.summary) for (const l of String(fi.summary).split('\n')) out.push('; ' + l); }
      const r = prog.regs(f);
      if (r.in.length || r.out.length) out.push(`; -- IN: ${r.in.join(' ') || '-'}  OUT: ${r.out.join(' ') || '-'}  MOD: ${r.mod.join(' ') || '-'}`);
      out.push(';');
      const org = f.win * PAGE, rd = a => ctx.mem[p * PAGE + (a & PM)];
      for (const { off, d } of f.insns) {
        // адрес перехода — логический: свой банк, ПЗУ или фиксированные банки 5 ($4000) и 2 ($8000)
        const targetLabel = a => a >= org && a < org + PAGE ? ctx.label(p, a - org) : a < 0x4000 ? ctx.label(ctx.romBase, a)
          : a < 0x8000 && p !== 5 ? ctx.label(5, a - 0x4000) : a < 0xC000 && p !== 2 ? ctx.label(2, a - 0x8000) : null;
        const t = format(d, { label: targetLabel, hexStyle: '$' });
        const lbl = ctx.label(p, off);
        const cmt = ctx.comment(f.entry - f.off + off);
        out.push(`c${org + off} ${lbl ? lbl + ': ' : ''}${t.mnem.s} ${t.ops.map(x => x.s).join(', ')}${cmt ? ' ; ' + cmt : ''}`);
      }
    }
  }
  return out.join('\n') + '\n';
}

// ==========================================================================================
// импорт меток: универсальный разбор EQU-файлов, sjasmplus SLD, DeZog .list, skool
// → { labels: [{ name, value, pages: number[]|null }], comments: [{ value, text }] }
export function parseLabels(text) {
  const labels = [], comments = [];
  const seen = new Set();
  const add = (name, value, pages) => {
    if (!name || !/^[A-Za-z_.@?$][\w.@?$]*$/.test(name) || !(value >= 0 && value <= 0xFFFF)) return;
    const k = name.toLowerCase() + ':' + value;
    if (seen.has(k)) return;
    seen.add(k);
    labels.push({ name, value, pages: pages || null });
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    // sjasmplus SLD v1: источник|строка|файл определения|строка определения|страница|значение|тип|данные
    // (sjasmplus ≥ 1.15 пишет строку с имени файла; старые версии и некоторые инструменты — с ведущей «|»).
    // Значение — десятичное (как пишет sjasmplus); допускается и шестнадцатеричное с буквами.
    if (line.includes('|L|') || line.includes('|K|')) {
      const c = line.split('|');
      const i0 = c[0] === '' ? 1 : 0;                         // индекс поля «источник»
      const type = c[i0 + 6], data = c[i0 + 7] || '';
      const val = c[i0 + 5] || '', value = /^\d+$/.test(val) ? +val : /^[0-9a-fA-F]+$/.test(val) ? parseInt(val, 16) : NaN;
      const nm = data.split(',').map(s => s.trim()).filter(Boolean).pop() || '';
      const name = nm.replace(/^[.+@]+/, '');
      if ((type === 'L' || type === 'K') && c[i0] && name && value >= 0 && value <= 0xFFFF) { const page = +(c[i0 + 4]); add(name, value, type === 'L' && page >= 0 ? [page] : null); }
      continue;
    }
    // skool: c24576 LABEL: LD A,1 ; comment
    let m = /^([cbtswgui*;])\$?([0-9a-fA-F]+)\s+(.*)$/.exec(line);
    if (m && !/^[a-z]{3,}$/i.test(m[1])) {
      const addr = /^\d+$/.test(m[2]) ? +m[2] : parseInt(m[2], 16);
      const body = m[3];
      const ci = body.indexOf(';');
      if (ci >= 0) comments.push({ value: addr, text: body.slice(ci + 1).trim() });
      const lm = /^([A-Za-z_.@?][\w.@?$]*):\s*/.exec(body);
      if (lm) add(lm[1], addr, null);
      continue;
    }
    // DeZog .list: C000.2 label: / label: bytes
    m = /^(?:([0-9A-Fa-f]{1,4})(?:\.(\d+))?\s+)?([A-Za-z_.@?][\w.@?$]*):\s*(.*)$/.exec(line);
    if (m && m[3] && !/^(db|dw|ds|defb|defw|defs|org|if|else|endif|SKIP|CODE|WPMEM|LOGPOINT|ASSERTION)$/i.test(m[3])) {
      if (m[1]) { const v = parseInt(m[1], 16); add(m[3], v, m[2] !== undefined ? [+m[2]] : null); const ci = m[4].indexOf(';'); if (ci >= 0) comments.push({ value: v, text: m[4].slice(ci + 1).trim() }); }
      else add(m[3], NaN, null);
      if (m[1]) continue;
    }
    // EQU / = / SET: NAME EQU 0x1234 | NAME: EQU 1234 | equ NAME,1234 | NAME = $1234 | NAME equ 1234h
    m = /^([A-Za-z_.@?$][\w.@?$]*):?\s+(?:EQU|=|SET|DEFL|equ)\s+(.+?)(?:\s*;.*)?$/i.exec(line) || /^equ\s+([A-Za-z_.@?$][\w.@?$]*)\s*,\s*(.+?)(?:\s*;.*)?$/i.exec(line);
    if (m) {
      const v = parseNum(m[2]);
      if (v !== null) add(m[1], v & 0xFFFF, null);
      else { const addName = { name: m[1], value: NaN, pages: null }; labels.push(addName); }
    }
  }
  return { labels, comments };
}
export function parseNum(s) {
  s = String(s).trim();
  let m;
  if ((m = /^\$([0-9a-f]+)$/i.exec(s)) || (m = /^#([0-9a-f]+)$/i.exec(s)) || (m = /^0x([0-9a-f]+)$/i.exec(s))) return parseInt(m[1], 16);
  if ((m = /^([0-9][0-9a-f]*)h$/i.exec(s))) return parseInt(m[1], 16);
  if ((m = /^%([01]+)$/.exec(s))) return parseInt(m[1], 2);
  if ((m = /^(\d+)$/.exec(s))) return +m[1];
  return null;
}

// экспорт текущих меток/комментариев аннотаций в текст (для обмена)
export function exportAnnotationsText(ann, romBase) {
  const L = [];
  for (const [phys, n] of [...ann.labels].sort((a, b) => a[0] - b[0])) L.push(`${n.padEnd(28)} EQU 0x${phys.toString(16)}`);
  return L.join('\n');
}
