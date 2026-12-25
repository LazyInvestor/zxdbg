// Поле «перейти по адресу»: $8000, 2:$9500, R0:$0D6B, T:3D2F, имя метки, функции или символа, выражение.
// Адрес, набранный в русской раскладке («К0:3Ф42»), понимается тоже. Вне набора поле показывает адрес выделенной строки:
// первый щелчок по нему выделяет весь текст — новый адрес заменяет показанный, а не дописывается в его середину
// Пока набирается — подсказки списком под полем: метки проекта, функции, символы, авто-метки, процедуры ПЗУ (CLS…)
// и сам адрес с пояснением, в какой странице он откроется. Стоит на главной панели (переход в активный дизасемблер) и в панели
// дизасемблера. map() — карта окон, по ней адрес без префикса попадает в показанную страницу.
import { S, P, h, logicalAddr, pageFromPrefix, pageName, PAGE_SHIFT, PAGE } from './core.js';
import { T } from '../i18n.js';
import { splitAddr, latinKeys } from '../expr.js';

export function makeGoto({ map = () => S.map, go, blur = null, attrs = {} } = {}) {
  const input = h('input', { type: 'text', class: 'goto', spellcheck: 'false', autocomplete: 'off', ...attrs });
  const list = h('div', { class: 'menu goto-list hidden' });
  document.body.append(list);                     // список позиционируется относительно окна: лежит в теле документа, поверх панелей
  let items = [], sel = 0;
  const hide = () => list.classList.add('hidden');
  const pick = it => { hide(); go(it); input.blur(); };
  const render = () => {
    const r = input.getBoundingClientRect();
    if (!r.width) { hide(); return; }             // поле не видно (окно спрятано за вкладкой)
    Object.assign(list.style, { left: Math.max(4, Math.min(r.left, innerWidth - 364)) + 'px', top: (r.bottom + 3) + 'px' });
    list.innerHTML = '';
    for (const [i, it] of items.entries()) list.append(h('div.sugg' + (i === sel ? ' sel' : ''), { on: { mousedown: e => { e.preventDefault(); pick(it); } } },
      h('span', { text: it.name + '  ' + (it.addr !== undefined ? '$' + it.addr.toString(16).padStart(4, '0') : '') }), h('span', { text: it.sub || '' })));
    list.classList.toggle('hidden', !items.length);
  };
  const suggest = () => {
    const typed = input.value.trim(), raw = typed.toLowerCase();
    const q = (latinKeys(typed) || typed).toLowerCase(), m = map();
    const { prefix, rest } = splitAddr(q);
    const want = prefix !== null ? pageFromPrefix(prefix) : null;     // префикс «2:», «R0:», «T:» — подсказывать только эту страницу
    items = []; sel = 0;
    if (q.length) {
      const has = new Set();
      const hit = (name, how = 'starts') => { const n = String(name).toLowerCase(); return (how === 'starts' ? n.startsWith(rest) : n.includes(rest)) || (raw !== q && (how === 'starts' ? n.startsWith(raw) : n.includes(raw))); };   // набрано и в английской, и в русской раскладке
      const push = (name, page, off, sub) => {
        if (items.length >= 14 || has.has(name) || !(page >= 0)) return;
        if (want !== null && page !== want) return;
        has.add(name); items.push({ name, page, addr: logicalAddr(page, off, m), sub });
      };
      for (const [phys, name] of P.ann.labels) if (hit(name)) push(name, phys >> PAGE_SHIFT, phys & (PAGE - 1), pageName(phys >> PAGE_SHIFT));
      for (const [phys, f] of P.ann.functions) if (f.name && hit(f.name, 'includes') && !P.ann.labels.has(phys)) push(f.name, phys >> PAGE_SHIFT, phys & (PAGE - 1), (f.source === 'ai' ? T('ИИ') : T('функция')) + ' · ' + pageName(phys >> PAGE_SHIFT));
      for (const s of S.symbols.list) {
        if (!s.name || s.sys || !hit(s.name)) continue;
        const page = s.pages && s.pages.length === 1 ? s.pages[0] : s.value < 0x4000 ? m[0] : s.value < 0x8000 ? 5 : m[s.value >> PAGE_SHIFT];
        push(s.name, page, s.value & (PAGE - 1), s.value >= 0x5C00 && s.value <= 0x5CB5 ? T('системная переменная') : T('символ'));
      }
      for (const [phys, name] of S.autoLabels) if (hit(name)) push(name, phys >> PAGE_SHIFT, phys & (PAGE - 1), T('авто'));
      for (const [page, labels] of S.symbols.rom) for (const [a, name] of Object.entries(labels || {})) if (hit(name)) push(name, page, +a, pageName(page));
      if (/^\$?[0-9a-f]{1,4}$/.test(rest)) {
        const a = parseInt(rest.replace(/^\$/, ''), 16), w = a >> PAGE_SHIFT;
        const page = want !== null ? want : m[w];
        if (page !== undefined && page !== null) push('$' + a.toString(16).padStart(4, '0'), page, a, pageName(page) + T(' · окно $') + (w << PAGE_SHIFT).toString(16).toUpperCase().padStart(4, '0'));
      }
    }
    render();
  };
  input.addEventListener('input', suggest);
  // фокус мышью: выделить всё; первый mouseup (переставляет курсор) отменяется — иначе набранное встаёт между цифрами старого адреса.
  // Второй щелчок по полю, которое уже в фокусе, и клавиатурный фокус (Tab, Ctrl+G → focus().select()) работают как обычно
  let pickAll = false;
  input.addEventListener('focus', () => { pickAll = true; input.select(); });
  input.addEventListener('mouseup', e => { if (pickAll) { pickAll = false; e.preventDefault(); } });
  input.addEventListener('keydown', () => { pickAll = false; }, true);
  input.addEventListener('keydown', e => {
    e.stopPropagation();                           // стрелки и Enter — не командам окна под полем
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); const it = items[sel]; if (it) pick(it); else { hide(); go({ text: input.value }); input.blur(); } }
    else if (e.key === 'Escape') { input.value = ''; hide(); input.blur(); }
  });
  input.addEventListener('blur', () => { setTimeout(hide, 150); if (blur) blur(); });
  return { input, hide, focus() { input.focus(); input.select(); } };
}
