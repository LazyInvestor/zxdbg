#!/usr/bin/env node
// Интернационализация: тексты в коде написаны по-русски и обёрнуты в T('…') (js/i18n.js); английский — словарь js/lang/en.js,
// где ключ — та же русская строка (для шаблонов {0}, {1}… — значения по порядку аргументов T()). Этот инструмент ведёт словарь:
//   node tools/i18n.mjs scan   — отчёт: сколько строк, что ещё не обёрнуто, что без перевода (ничего не меняет)
//   node tools/i18n.mjs wrap   — обернуть кириллические строки в T('…') и добавить импорт (код-мод; повторно безопасен)
//   node tools/i18n.mjs gen    — переписать js/lang/en.js по текущим строкам кода (новые ключи — с пустым переводом)
//   node tools/i18n.mjs merge f1.json f2.json — влить переводы (JSON «русская строка»: «english») и переписать словарь
//   node tools/i18n.mjs check   — ненулевой код, если есть строки без перевода или не обёрнутые строки (для pre-commit/CI)
// Строки в таблицах уровня модуля (константы) не оборачиваются: они вычисляются при загрузке, до смены языка, — переводить
// нужно в месте использования: T(ТАБЛИЦА[ключ]). Такие строки scan перечисляет отдельно.
// Строки между /* i18n:ignore */ и /* i18n:end */ — не тексты интерфейса (служебные списки слов): словарь их не содержит.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');      // fileURLToPath: URL.pathname даёт «/C:/…» на Windows
const DICT = 'js/lang/en.js';
const CYR = /[\u0400-\u04FF]/;
const NO_WRAP = new Set(['js/i18n.js']);                                  // + всё в js/lang/
const argv = process.argv.slice(2);
const cmd = argv[0] || 'scan';

function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = dir + '/' + e.name;
    if (e.isDirectory()) walk(rel, out); else if (rel.endsWith('.js')) out.push(rel);
  }
  return out;
}
const jsFiles = () => walk('js').filter(f => !NO_WRAP.has(f) && !f.startsWith('js/lang/'));

// ---------- лексер ----------
// Достаточно для поиска строк: пропускает комментарии и регулярные выражения, разбирает шаблонные строки с вложенными ${…}.
const PUNCT = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'].sort((a, b) => b.length - a.length);
const KW_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'instanceof', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'throw']);
const CTRL = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'function']);
const isIdStart = c => /[A-Za-z_$\u0080-\uFFFF]/.test(c);
const isId = c => /[A-Za-z0-9_$\u0080-\uFFFF]/.test(c);

function unescape(src, p) {                                              // src[p] === '\\'
  const c = src[p + 1], simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' };
  if (c === 'x') return { s: String.fromCharCode(parseInt(src.substr(p + 2, 2), 16)), end: p + 4 };
  if (c === 'u') {
    if (src[p + 2] === '{') { const e = src.indexOf('}', p); return { s: String.fromCodePoint(parseInt(src.slice(p + 3, e), 16) || 0), end: e + 1 }; }
    return { s: String.fromCharCode(parseInt(src.substr(p + 2, 4), 16)), end: p + 6 };
  }
  if (c === '\n') return { s: '', end: p + 2 };                          // продолжение строки
  if (c === '\r') return { s: '', end: src[p + 2] === '\n' ? p + 3 : p + 2 };
  if (c === '0' && /[0-9]/.test(src[p + 2] || '')) return { s: '\\0', end: p + 2 };
  return { s: c in simple ? simple[c] : c, end: p + 2 };
}
function readStr(src, i) {
  const q = src[i]; let p = i + 1, v = '';
  while (p < src.length && src[p] !== q) {
    if (src[p] === '\\') { const r = unescape(src, p); v += r.s; p = r.end; continue; }
    if (src[p] === '\n') break;
    v += src[p++];
  }
  return { end: Math.min(src.length, p + 1), v };
}
function skipRegex(src, i) {
  let p = i + 1, cls = false;
  for (; p < src.length; p++) {
    const c = src[p];
    if (c === '\\') { p++; continue; }
    if (c === '\n') return p;
    if (c === '[') cls = true; else if (c === ']') cls = false;
    else if (c === '/' && !cls) { p++; while (/[a-z]/i.test(src[p] || '')) p++; return p; }
  }
  return p;
}
const regexAllowed = prev => !prev || (prev.k === 'punc' ? prev.v !== ')' && prev.v !== ']' : prev.k === 'id' && KW_REGEX.has(prev.v));

// токены от pos; brace = true — остановиться на '}' своей глубины (конец ${…}). flat — все токены файла по порядку
function lex(src, pos, brace, flat) {
  const toks = []; let prev = null, i = pos, bd = 0; const n = src.length;
  const push = t => { t.prev = prev; if (prev) prev.next = t; prev = t; toks.push(t); flat.push(t); };
  const parens = [];
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ' ') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '/' && regexAllowed(prev)) { const e = skipRegex(src, i); push({ k: 're', start: i, end: e, v: src.slice(i, e) }); i = e; continue; }
    if (c === "'" || c === '"') { const s = readStr(src, i); push({ k: 'str', start: i, end: s.end, v: s.v }); i = s.end; continue; }
    if (c === '`') {
      const parts = [], exprs = []; let p = i + 1, buf = '';
      while (p < n) {
        const d = src[p];
        if (d === '`') { p++; break; }
        if (d === '\\') { const r = unescape(src, p); buf += r.s; p = r.end; continue; }
        if (d === '$' && src[p + 1] === '{') {
          parts.push(buf); buf = '';
          const inner = lex(src, p + 2, true, flat), last = inner.toks[inner.toks.length - 1], e = last && last.k === 'end' ? last.start + 1 : n;
          exprs.push({ start: p + 2, end: e - 1 }); p = e; continue;
        }
        if (d === '\r') { buf += '\n'; p += src[p + 1] === '\n' ? 2 : 1; continue; }
        buf += d; p++;
      }
      parts.push(buf);                                                  // хвост после последнего ${…}
      push({ k: 'tpl', start: i, end: p, parts, exprs }); i = p; continue;
    }
    if (isIdStart(c)) { let e = i + 1; while (e < n && isId(src[e])) e++; push({ k: 'id', start: i, end: e, v: src.slice(i, e) }); i = e; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let e = i + 1; while (e < n && (isId(src[e]) || (src[e] === '.' && /[0-9]/.test(src[e + 1] || '')))) e++;
      push({ k: 'num', start: i, end: e, v: src.slice(i, e) }); i = e; continue;
    }
    const op = PUNCT.find(p2 => src.startsWith(p2, i)) || c;
    if (c === '(') parens.push(prev);
    const t = { k: 'punc', v: op, start: i, end: i + op.length }; push(t); i += op.length;
    if (c === ')') { const opener = parens.pop(); t.fnBody = opener && opener.k === 'id' && !CTRL.has(opener.v); }   // «) {» после имени — начало тела функции
    if (brace && c === '}' && bd === 0) { toks.pop(); flat.pop(); push({ k: 'end', start: i - 1, end: i }); break; }   // конец ${…}
    if (c === '{') bd++; else if (c === '}') bd--;
  }
  return { toks };
}
const lineOf = (src, pos) => { let l = 1; for (let k = 0; k < pos; k++) if (src.charCodeAt(k) === 10) l++; return l; };

// ---------- классификация строк ----------
// Ключ словаря: значение строки или шаблон с {0}, {1}…
function keyOf(t) {
  if (t.k === 'str') return t.v;
  let pat = '';
  t.parts.forEach((s, i) => { pat += s; if (i < t.exprs.length) pat += '{' + i + '}'; });
  return pat;
}
// /* i18n:ignore */ … /* i18n:end */ — строки между маркерами не тексты интерфейса (служебные списки слов, образцы)
function ignoredRanges(src) {
  const r = [];
  for (const m of src.matchAll(/\/\*\s*i18n:ignore\s*\*\/[\s\S]*?(?:\/\*\s*i18n:end\s*\*\/|$)/g)) r.push([m.index, m.index + m[0].length]);
  return pos => r.some(([a, b]) => pos >= a && pos < b);
}
function analyse(file, src) {
  const flat = [], { toks } = lex(src, 0, false, flat);
  const out = [], ign = ignoredRanges(src);
  // таблицы уровня модуля: const/let/var X = {…}|[…] без тел функций внутри — строки там не оборачиваем
  const table = new Set();
  let decl = false, fnSeen = false, depth = 0, declDepth = -1;
  for (const t of flat) {
    if (!decl && depth === 0 && t.k === 'id' && /^(const|let|var)$/.test(t.v)) { decl = true; fnSeen = false; declDepth = -1; }
    if (decl) {
      if (t.k === 'id' && /^(function|class)$/.test(t.v) || t.k === 'punc' && (t.v === '=>' || t.fnBody)) fnSeen = true;
      if (declDepth < 0 && t.k === 'punc' && (t.v === '{' || t.v === '[')) declDepth = depth;
      if ((t.k === 'str' || t.k === 'tpl') && declDepth >= 0 && depth > declDepth - 1 && !fnSeen && CYR.test(keyOf(t))) table.add(t);
    }
    if (t.k === 'punc') {
      if (t.v === ';' && depth === 0) decl = false;
      if ('{[('.includes(t.v)) depth++; else if ('}])'.includes(t.v)) depth--;
    }
  }
  for (const t of flat) {
    if (t.k !== 'str' && t.k !== 'tpl') continue;
    if (ign(t.start)) continue;                                       // служебная строка между i18n:ignore и i18n:end
    const key = keyOf(t);
    if (!CYR.test(key)) continue;
    if (t.k === 'tpl' && !t.parts.some(p => CYR.test(p))) { out.push({ t, key, why: 'punct' }); continue; }   // только пунктуация между значениями — переводить нечего
    const p = t.prev, nx = t.next;
    const inT = p && p.k === 'punc' && p.v === '(' && p.prev && p.prev.k === 'id' && (p.prev.v === 'T' || p.prev.v === 'tr');
    const isKey = nx && nx.k === 'punc' && nx.v === ':' && p && p.k === 'punc' && (p.v === '{' || p.v === ',');
    const cmp = p && p.k === 'punc' && /^(==|!=|===|!==)$/.test(p.v) || nx && nx.k === 'punc' && /^(==|!=|===|!==)$/.test(nx.v) || p && p.k === 'id' && p.v === 'case';
    let why = 'wrap';
    if (inT) why = 'ok'; else if (table.has(t)) why = 'table'; else if (isKey) why = 'key'; else if (cmp) why = 'cmp';
    out.push({ t, key, why, line: lineOf(src, t.start) });
  }
  return out;
}

function loadDict() {
  const file = path.join(ROOT, DICT), dict = {};
  if (!fs.existsSync(file)) return dict;
  const src = fs.readFileSync(file, 'utf8');
  const body = src.slice(src.indexOf('{') + 1, src.lastIndexOf('}'));
  for (const m of body.matchAll(/^\s*("(?:[^"\\]|\\.)*"):(.*)$/gm)) { try { dict[JSON.parse(m[1])] = JSON.parse(m[2].replace(/,\s*$/, '')); } catch { /* не парсится — будет переписан */ } }
  return dict;
}
function htmlStrings() {
  const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const keys = new Set();
  for (const m of src.matchAll(/>([^<>]+)</g)) if (CYR.test(m[1]) && m[1].trim()) keys.add(m[1].trim());
  for (const m of src.matchAll(/\b(?:title|placeholder|alt|aria-label)="([^"]*)"/g)) if (CYR.test(m[1])) keys.add(m[1]);
  return [...keys];
}

if (cmd === 'selftest') {
  const sample = "const a = 'да' + `x ${b ? 'нет' : \"да\"} хвост ${ {k: 'в'} } конец`; // 'коммент'\n/* 'тоже' */ const r = /[а-я]+/g; const d = x / y / z; f('да'); T('уже'); `пунктир ${a} — ${b}`;";
  const flat = []; lex(sample, 0, false, flat);
  const keys = flat.filter(t => t.k === 'str' || t.k === 'tpl').map(keyOf);
  const want = ['да', 'нет', 'да', 'в', 'x {0} хвост {1} конец', 'да', 'уже', 'пунктир {0} — {1}'];   // вложенные строки идут раньше обрамляющего шаблона
  console.log(JSON.stringify(keys) === JSON.stringify(want) ? 'selftest: ok' : 'selftest: FAIL\n' + JSON.stringify(keys) + '\n' + JSON.stringify(want));
  process.exit(JSON.stringify(keys) === JSON.stringify(want) ? 0 : 1);
}
const data = jsFiles().map(f => ({ f, src: fs.readFileSync(path.join(ROOT, f), 'utf8') })).map(x => ({ ...x, items: analyse(x.f, x.src) }));
const allKeys = () => { const s = new Set(htmlStrings()); for (const d of data) for (const it of d.items) if (it.why !== 'punct' && it.why !== 'cmp') s.add(it.key); return s; };

if (cmd === 'scan' || cmd === 'check') {
  const dict = loadDict();
  const keys = allKeys(), missing = [...keys].filter(k => !dict[k]);
  const counts = { ok: 0, wrap: 0, table: 0, key: 0, cmp: 0 };
  for (const d of data) for (const it of d.items) if (it.why in counts) counts[it.why]++;
  console.log(`файлов ${data.length}; строк с кириллицей: уже в T() ${counts.ok}, обернуть ${counts.wrap}, в таблицах ${counts.table}, ключи объектов ${counts.key}, сравнения ${counts.cmp}`);
  console.log(`уникальных ключей ${keys.size}; в словаре ${Object.keys(dict).length}; без перевода ${missing.length}; пустых переводов ${Object.values(dict).filter(v => !v).length}`);
  if (missing.length) console.log('\nбез перевода:\n' + missing.map(k => '  ' + JSON.stringify(k).slice(0, 110)).join('\n'));
  for (const d of data) {
    const un = d.items.filter(it => it.why === 'wrap');
    if (un.length) console.log(`\n${d.f}: не обёрнуто в T():`), un.forEach(it => console.log(`  :${it.line}  ${JSON.stringify(it.key).slice(0, 110)}`));
  }
  if (cmd === 'scan') {
    for (const d of data) {
      const rows = d.items.filter(it => it.why === 'table' || it.why === 'key' || it.why === 'cmp');
      if (rows.length) console.log(`\n${d.f}:`), rows.forEach(it => console.log(`  [${it.why}] :${it.line}  ${JSON.stringify(it.key).slice(0, 110)}`));
    }
  }
  if (cmd === 'check') { process.exit(missing.length || Object.values(dict).filter(v => !v).length || counts.wrap ? 1 : 0); }
}
else if (cmd === 'wrap') {
  for (const d of data) {
    const items = d.items.filter(it => it.why === 'wrap');
    if (!items.length) continue;
    let s = d.src;
    // изнутри наружу: вложенные строки внутри ${…} переписываем в тексте выражения
    const inRange = (a, b) => items.filter(it => it.t.start >= a && it.t.end <= b);
    const rewrite = (a, b) => {                                        // возвращает текст диапазона [a, b) с обёрнутыми строками
      let text = '', cur = a;
      for (const it of inRange(a, b).sort((x, y) => x.t.start - y.t.start)) {
        const t = it.t;
        if (t.start < cur) continue;                                   // уже внутри переписанного шаблона
        text += s.slice(cur, t.start);
        if (t.k === 'str') text += 'T(' + s.slice(t.start, t.end) + ')';
        else {
          const args = t.exprs.map(e => '(' + rewrite(e.start, e.end) + ')');
          text += 'T(' + JSON.stringify(keyOf(t)) + (args.length ? ', ' + args.join(', ') : '') + ')';
        }
        cur = t.end;
      }
      return text + s.slice(cur, b);
    };
    s = rewrite(0, s.length);
    if (!/import \{ T \} from '/.test(s)) {
      const rel = path.relative(path.dirname(path.join(ROOT, d.f)), path.join(ROOT, 'js/i18n.js')).replace(/\\/g, '/');
      s = "import { T } from '" + (rel.startsWith('.') ? rel : './' + rel) + "';\n" + s;
    }
    fs.writeFileSync(path.join(ROOT, d.f), s);
    console.log(`${d.f}: обёрнуто ${items.length}`);
  }
}
else if (cmd === 'gen' || cmd === 'merge') {           // gen — каркас словаря; merge — влить переводы из JSON-файлов (ключ → английский)
  const dict = loadDict(), keys = [...allKeys()].sort((x, y) => x < y ? -1 : 1), have = new Set(keys), bad = [];
  const ph = t => (t.match(/\{\d+\}/g) || []).sort().join();
  for (const file of argv.slice(1)) {
    const part = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [k, v] of Object.entries(part)) {
      if (!have.has(k)) { bad.push(`лишний ключ: ${JSON.stringify(k).slice(0, 80)}`); continue; }
      if (typeof v !== 'string' || !v.trim()) { bad.push(`пустой перевод: ${JSON.stringify(k).slice(0, 80)}`); continue; }
      if (ph(k) !== ph(v)) bad.push(`плейсхолдеры не совпали: ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
      if (CYR.test(v)) bad.push(`осталась кириллица: ${JSON.stringify(v).slice(0, 80)}`);
      dict[k] = v;
    }
  }
  const lines = [
    '// Английские тексты интерфейса. Ключ — русская строка из кода (js/i18n.js, T("…")); ведётся tools/i18n.mjs gen,',
    '// правятся только значения. В шаблонах {0}, {1}… — подставляемые значения в порядке аргументов T(); после числа-заполнителя',
    '// существительное пишется как "block|blocks" (ед.|мн.). Пустое значение — перевода нет, в английском интерфейсе останется русский.',
    'export default {',
  ];
  for (const k of keys) lines.push(JSON.stringify(k) + ': ' + JSON.stringify(dict[k] || '') + ',');
  lines.push('};', '');
  fs.mkdirSync(path.join(ROOT, 'js/lang'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, DICT), lines.join('\n'));
  console.log(`ключей ${keys.length}, с переводом ${keys.filter(k => dict[k]).length}` + (bad.length ? '\n' + bad.join('\n') : ''));
  if (bad.length) process.exit(1);
}
else { console.log('использование: node tools/i18n.mjs scan|wrap|gen|merge f.json…|check'); process.exit(2); }
