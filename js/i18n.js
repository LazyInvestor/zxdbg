// Язык интерфейса. Все тексты в коде написаны по-русски и обёрнуты в T('…'): для русского T() возвращает строку как есть,
// для английского берёт перевод из словаря lang/en.js, где ключ — та же русская строка (словарь ведёт tools/i18n.mjs).
// В шаблонах {0}, {1}… — значения по порядку аргументов, «{{» и «}}» — фигурные скобки буквально; после числового значения
// существительное можно дать в двух формах: "{0} файл|файла" → en: "{0} file|files" (форма выбирается по числу).
// Модуль общий для интерфейса и worker'а: worker получает язык в сообщении init/lang.
import EN from './lang/en.js';

const DICTS = { en: EN };
export const LANGS = { ru: 'Русский', en: 'English' };
let lang = 'ru';
try { lang = JSON.parse(typeof localStorage !== 'undefined' ? localStorage.getItem('zxdbg.settings') || '{}' : '{}').lang || 'ru'; } catch { /* повреждённые настройки — русский */ }
if (!DICTS[lang]) lang = 'ru';
let dict = lang === 'ru' ? null : DICTS[lang];
const cache = new Map();

export const getLang = () => lang;
export function setLang(l) {
  if (!DICTS[l]) l = 'ru';
  if (l === lang) return false;
  lang = l; dict = l === 'ru' ? null : DICTS[l]; cache.clear();
  return true;
}
function fmt(s, args) {
  const v = args.map(a => a === null || a === undefined ? '' : a);
  return s.replace(/\{(\d+)\}(\s+)([^\s{}|]+)\|([^\s{}|]+)|\{\{|\}\}|\{(\d+)\}/g, (m, i1, sp, sg, pl, i2) => {
    if (m === '{{') return '{';
    if (m === '}}') return '}';
    if (i1 !== undefined) { const x = v[+i1]; return String(x) + sp + (typeof x === 'number' && x === 1 ? sg : pl); }
    return String(v[+i2]);
  });
}
export function T(pat, ...args) {
  if (lang === 'ru') return args.length ? fmt(pat, args) : pat;
  let s = cache.get(pat);
  if (s === undefined) { s = dict[pat] || pat; cache.set(pat, s); }
  return args.length ? fmt(s, args) : s;
}

// ---------- статический HTML (index.html) ----------
// Тексты узлов и атрибуты title/placeholder/aria-label заменяются переводом; исходник запоминается, чтобы вернуть русский обратно.
const CYR = /[\u0400-\u04FF]/, srcText = new WeakMap(), srcAttr = new WeakMap();
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
export function translateDom(root) {
  if (typeof document === 'undefined') return;
  const put = (map, key, cur, set) => {
    const src = map.get(key) ?? cur;
    if (src === cur) map.set(key, src);                              // первый раз (русский) — запомнить
    if (!CYR.test(src)) return;
    const t = T(src);
    if (t !== cur) set(t);
  };
  for (const el of root.querySelectorAll('*')) {
    let srcs = srcAttr.get(el);
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const cur = el.getAttribute(a), src = srcs && srcs[a] !== undefined ? srcs[a] : cur;
      if (!srcs || srcs[a] === undefined) { srcs = srcs || {}; srcs[a] = src; srcAttr.set(el, srcs); }
      if (!CYR.test(src)) continue;
      const t = T(src);
      if (t !== cur) el.setAttribute(a, t);
    }
  }
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (!n.parentElement || /^(SCRIPT|STYLE)$/i.test(n.parentElement.tagName)) continue;
    const cur = n.nodeValue, src = srcText.get(n) ?? cur, lead = /^\s*/.exec(src)[0], tail = /\s*$/.exec(src)[0], body = src.slice(lead.length, src.length - tail.length);
    if (!CYR.test(body)) continue;
    srcText.set(n, src);
    const t = T(body);
    if (t !== body) n.nodeValue = lead + t + tail;
  }
  document.documentElement.lang = lang === 'en' ? 'en' : 'ru';
}
