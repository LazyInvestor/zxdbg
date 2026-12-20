// Именованные импорты: каждое имя из «import { … } from './x.js'» должно быть экспортировано модулем x.js.
// Модули интерфейса в Node не загрузишь (нужен DOM), поэтому опечатка в имени импорта ловится только в браузере —
// пустой страницей. Здесь исходники читаются статически: объявления export и блоки «export { … }», «export * from».
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'js');
const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'lang') walk(p, out); } else if (p.endsWith('.js')) out.push(p);
  }
  return out;
};
const files = walk(SRC);
const text = f => fs.readFileSync(f, 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');   // комментарии: в них бывают имена, которых нет
// экспортируемые имена модуля (с учётом «export * from»)
// имена в «export const a = 1, b = [1, 2];» — до «;» на верхнем уровне вложенности
const declNames = (s, i) => {
  const names = [];
  for (;;) {
    const m = /^\s*([A-Za-z_$][\w$]*)/.exec(s.slice(i));
    if (!m) return names;
    names.push(m[1]); i += m[0].length;
    for (let depth = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return names; depth--; }
      else if (c === ';' && depth === 0) return names;
      else if (c === ',' && depth === 0) { i++; break; }
    }
    if (i >= s.length) return names;
  }
};
const exported = (file, seen = new Set()) => {
  if (seen.has(file)) return new Set();
  seen.add(file);
  const s = strip(text(file)), names = new Set();
  for (const m of s.matchAll(/\bexport\s+(?:(async\s+)?(?:function\*?|class)|(const|let|var))\s+([A-Za-z_$][\w$]*)/g)) {
    if (m[2]) for (const n of declNames(s, m.index + m[0].length - m[3].length)) names.add(n);   // список имён через запятую
    else names.add(m[3]);
  }
  for (const m of s.matchAll(/\bexport\s*\{([^}]*)\}/g)) for (const spec of m[1].split(',')) { const n = spec.trim().split(/\s+as\s+/).pop().trim(); if (n && !n.startsWith('type ')) names.add(n); }
  for (const m of s.matchAll(/\bexport\s*\*\s*from\s*['"]([^'"]+)['"]/g)) {
    const t = path.resolve(path.dirname(file), m[1]);
    if (fs.existsSync(t)) for (const n of exported(t, seen)) names.add(n);
  }
  return names;
};
let checked = 0, modules = 0;
const cache = new Map();
for (const f of files) {
  modules++;
  for (const m of strip(text(f)).matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
    const target = path.resolve(path.dirname(f), m[2]);
    if (!fs.existsSync(target)) { ok(false, `${path.relative(ROOT, f)}: импорт из несуществующего ${m[2]}`); continue; }
    if (!cache.has(target)) cache.set(target, exported(target));
    const ex = cache.get(target);
    for (const spec of m[1].split(',')) {
      const name = spec.trim().split(/\s+as\s+/)[0].trim();
      if (!name) continue;
      checked++;
      if (!ex.has(name)) ok(false, `${path.relative(ROOT, f)}: «${name}» не экспортируется ${path.relative(ROOT, target)}`);
    }
  }
}
ok(files.length > 20 && fails === 0, `модулей ${modules}, именованных импортов ${checked}, ошибок ${fails}`);
console.log(fails ? `imports: ${fails} FAIL` : 'imports: ok');
process.exit(fails ? 1 : 0);
