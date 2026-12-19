// HTML-дизасемблирование: один автономный файл по записям банков (тот же список, что идёт в .skool/.ctl) — аналог
// skool2html.py своим кодом. Оглавление с фильтром, записи с титулом, описанием и регистрами, строки (адрес, байты,
// инструкция, комментарий), ссылки на цели CALL/JP/RST внутри файла, «вызывает / вызывают», данные с hex и ASCII.
// Всё экранируется; светлая/тёмная тема, язык интерфейса — как у zxdbg на момент экспорта.
import { T, getLang } from './i18n.js';
import { format as fmt } from './disasm.js';

const PAGE = 16384, PM = PAGE - 1;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hx = (v, n) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
const TYPE_NAME = { c: 'код', b: 'байты', t: 'текст', w: 'слова', s: 'последовательность', g: 'буфер', u: 'неизвестно', i: 'игнорируется' };
const printable = b => b >= 0x20 && b < 0x7F;

// blocks — из buildBlocks (js/skool.js): [{ page, bank, type, addr, end, label, title, desc, regs: [['I'|'O', имя]], lines: [{ addr, len, kind, text, comment, label, entry, d }] }]
// opts: { name, mem (физ. адресация), romPage — страница ПЗУ в окне $0000, date, version }
export function exportHtml(blocks, opts = {}) {
  const mem = opts.mem, romPage = opts.romPage ?? 0;
  const physOf = (page, a) => (page << 14) | (a & PM);
  const tphys = (t, page) => t < 0x4000 ? (romPage << 14) | t : t < 0x8000 ? physOf(5, t) : t < 0xC000 ? physOf(2, t) : physOf(page, t);   // логический адрес → физический по карте
  const bytes = (page, a, n) => mem ? Array.from({ length: n }, (_, i) => mem[physOf(page, a) + i]) : [];
  const byId = new Map();                              // phys начала строки → id
  const blockOf = new Map();                           // phys → запись (для целей внутрь строки/данных)
  const callers = new Map(), callees = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
  for (const b of blocks) {
    const bp = physOf(b.page, b.addr);
    blockOf.set(bp, b);
    for (const l of b.lines) {
      byId.set(physOf(b.page, l.addr), 'l' + physOf(b.page, l.addr).toString(16));
      if (l.kind === 'code' && l.d && (l.d.flow === 'call' || l.d.flow === 'callcc' || l.d.flow === 'rst')) {
        const tp = l.d.target !== null ? tphys(l.d.target, b.page) : null;
        add(callees, bp, tp); add(callers, tp, bp);
      }
    }
  }
  const anchor = tp => {
    if (tp === null || tp === undefined) return null;
    if (byId.has(tp)) return byId.get(tp);
    for (let back = 0; back < 8 && (tp & PM) - back >= 0; back++) if (byId.has(tp - back)) return byId.get(tp - back);   // цель внутри инструкции
    const b = blockOf.get(tp);
    return b ? 'b' + tp.toString(16) : null;
  };
  const names = new Map();                             // phys → имя (метка записи или строки)
  for (const b of blocks) { if (b.label) names.set(physOf(b.page, b.addr), b.label); for (const l of b.lines) if (l.label) names.set(physOf(b.page, l.addr), l.label); }
  const linkName = tp => names.get(tp) || hx(tp & 0xFFFF, 4);
  const refs = list => [...list].map(tp => { const a = anchor(tp); return a ? `<a href="#${a}">${esc(linkName(tp))}</a>` : esc(linkName(tp)); }).join(' ');

  // инструкция: цель call/jp/rst — ссылкой
  const instr = (l, page) => {
    if (!l.d) return esc(l.text);
    const f = fmt(l.d, { label: a => names.get(tphys(a, page)) || null });
    const tgt = l.d.target, target = l.d.flow !== 'none' && l.d.flow !== 'block' ? tgt : null;
    const ops = f.ops.map((t, i) => {
      const is = target !== null && target !== undefined && (t.addr === target || t.to === target);
      const a = is ? anchor(tphys(target, page)) : null;
      return (i ? ', ' : ' ') + (is && a ? `<a href="#${a}">${esc(t.s)}</a>` : esc(t.s));
    }).join('');
    return `<span class="m">${esc(f.mnem.s)}</span>${ops}`;
  };
  const opWord = tok => { const v = /^[$]?([0-9A-Fa-f]+)$/.exec(tok.trim()); if (!v) return esc(tok); const x = parseInt(v[1], v[0] === '$' ? 16 : 10); const a = anchor(x < 0x4000 ? tphys(x, romPage) : x); return a ? `<a href="#${a}">${esc(tok)}</a>` : esc(tok); };

  const pages = [...new Set(blocks.map(b => b.page))];
  const perPage = new Map(pages.map(p => [p, blocks.filter(b => b.page === p)]));
  const total = blocks.reduce((n, b) => n + b.lines.length, 0);
  const now = opts.date || new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const title = T('Дизасемблирование: {0}', (opts.name || 'snapshot'));

  const nav = pages.map(p => `<a href="#p${p}">${esc(pageTitle(p, perPage.get(p).length))}</a>`).join(' ');
  const index = pages.map(p => `<section class="pg"><h3 id="i${p}">${esc(pageTitle(p, perPage.get(p).length))} <a class="up" href="#top">↑</a></h3><ul class="ix">${perPage.get(p).map(b => {
    const id = 'b' + physOf(b.page, b.addr).toString(16);
    return `<li data-k="${esc((b.label || '') + ' ' + b.title + ' ' + hx(b.addr, 4) + ' ' + (TYPE_NAME[b.type] || b.type))}"><a href="#${id}">${esc(b.label || hx(b.addr, 4))}</a>${b.title ? ` <small>${esc(b.title)}</small>` : ''} <span class="t">${b.type}</span></li>`;
  }).join('')}</ul></section>`).join('');

  const body = pages.map(p => `<section class="pg" id="p${p}"><h2>${esc(pageTitle(p, perPage.get(p).length))}</h2>${perPage.get(p).map(b => {
    const bp = physOf(b.page, b.addr), id = 'b' + bp.toString(16);
    const ins = b.regs.filter(r => r[0] === 'I').map(r => r[1]), outs = b.regs.filter(r => r[0] === 'O').map(r => r[1]);
    const head = [
      b.title ? `<div class="title">${esc(b.title)}</div>` : '',
      (ins.length || outs.length) ? `<div class="regs">${ins.length ? T('IN: {0}', esc(ins.join(' '))) : ''}${ins.length && outs.length ? ' · ' : ''}${outs.length ? T('OUT: {0}', esc(outs.join(' '))) : ''}</div>` : '',
      b.desc && b.desc.length ? `<div class="desc">${b.desc.map(d => `<p>${esc(d)}</p>`).join('')}</div>` : '',
    ].join('');
    const rows = b.lines.map(l => {
      const bs = bytes(b.page, l.addr, l.len), hex = bs.map(x => x.toString(16).padStart(2, '0')).join(' '), asc = bs.map(x => printable(x) ? String.fromCharCode(x) : '·').join('');
      const isDef = l.kind !== 'code';
      let code;
      if (isDef) { const m = /^(\w+)\s*(.*)$/.exec(l.text || ''); code = m ? (m[1] === 'DEFM' ? `${esc(m[1])} ${esc(m[2])}` : `${esc(m[1])} ${m[2].split(',').map(opWord).join(',')}`) : esc(l.text); }
      else code = instr(l, b.page);
      return `<tr id="l${physOf(b.page, l.addr).toString(16)}" class="${l.kind}${l.entry ? ' en' : ''}"><td class="a">${l.label ? esc(l.label) : ''}</td><td class="h">${esc(hx(l.addr, 4))}</td><td class="b">${esc(hex)}</td><td class="c">${code}</td><td class="s">${esc(asc)}</td><td class="m">${l.comment ? esc('; ' + l.comment) : ''}</td></tr>`;
    }).join('');
    const cal = callees.get(bp), clr = callers.get(bp);
    return `<article class="blk ${b.type}" id="${id}" data-k="${esc((b.label || '') + ' ' + b.title + ' ' + hx(b.addr, 4))}"><h4>${esc(b.label || hx(b.addr, 4))} <span class="addr">${esc(hx(b.addr, 4))}${b.end !== null && b.end !== undefined ? '–' + esc(hx(b.end, 4)) : ''}</span> <span class="t">${b.type}</span></h4>${head}${b.lines.length ? `<table class="asm"><tbody>${rows}</tbody></table>` : ''}${cal && cal.size ? `<p class="rf">${T('Вызывает: {0}', refs(cal))}</p>` : ''}${clr && clr.size ? `<p class="rf">${T('Вызывают: {0}', refs(clr))}</p>` : ''}</article>`;
  }).join('')}</section>`).join('');

  const html = `<!doctype html>
<html lang="${getLang() === 'en' ? 'en' : 'ru'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1b1b1b;--dim:#666;--line:#e3e3e3;--bg2:#f6f6f8;--lk:#0b57d0;--hd:#f0f0f3;--tb:#5b3f00;--ins:#111;--num:#0a7a0a;--cm:#808080;--hi:#ffe9a8}
html.dark{--bg:#141518;--fg:#d8d8d8;--dim:#8a8a8a;--line:#2a2c31;--bg2:#1c1d21;--lk:#8ab4f8;--hd:#202227;--tb:#d3a75a;--ins:#e8e8e8;--num:#7fd47f;--cm:#8f8f8f;--hi:#6a5300}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
header.top{position:sticky;top:0;z-index:5;background:var(--hd);border-bottom:1px solid var(--line);padding:10px 16px;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center}
header.top h1{font-size:17px;margin:0;flex:1 1 auto}
header.top .meta{color:var(--dim);font-size:13px;width:100%}
header.top input{font:inherit;padding:5px 9px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);min-width:240px}
header.top button{font:inherit;padding:5px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);cursor:pointer}
main{padding:0 16px 60px;max-width:1280px;margin:0 auto}
nav.toc{padding:12px 0;border-bottom:1px solid var(--line)}
nav.toc h2{font-size:14px;margin:0 0 8px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim)}
.toc .pg{display:inline-block;vertical-align:top;margin:0 24px 12px 0}
.toc h3{font-size:14px;margin:0 0 4px}
.toc ul{margin:0;padding:0;list-style:none;columns:240px}
.toc li{break-inside:avoid;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;white-space:nowrap}
.toc li small{font-family:inherit;color:var(--dim);font-size:12px}
.toc li a{text-decoration:none}
a{color:var(--lk)}
section.pg>h2{font-size:19px;margin:28px 0 10px;padding-bottom:4px;border-bottom:2px solid var(--line)}
article.blk{margin:0 0 22px;scroll-margin-top:70px}
article.blk h4{font:600 15px ui-monospace,Menlo,Consolas,monospace;margin:0 0 4px}
article.blk .addr{color:var(--dim);font-weight:400}
article.blk .t{display:inline-block;font:600 10px/1 ui-monospace,monospace;color:var(--tb);border:1px solid var(--tb);border-radius:4px;padding:2px 5px;vertical-align:2px}
.title{font-weight:600;margin:0 0 4px}
.regs{font:13px ui-monospace,Menlo,Consolas,monospace;color:var(--tb);margin:0 0 4px}
.desc{max-width:80ch;margin:0 0 6px;color:var(--fg)}
.desc p{margin:0 0 4px}
table.asm{border-collapse:collapse;font:13px/1.45 ui-monospace,Menlo,Consolas,monospace;margin:0}
table.asm td{padding:0 12px 0 0;vertical-align:top;white-space:pre}
td.a{color:var(--tb);padding-right:8px}
td.h{color:var(--dim)}
td.b{color:var(--num)}
td.s{color:var(--dim)}
td.m{color:var(--cm);white-space:pre-wrap}
td.c .m{text-transform:uppercase}
tr.data td.c{color:var(--num)}
tr.en td.h{font-weight:700}
.m{font-weight:600}
.rf{font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;color:var(--dim);margin:4px 0 0}
.up{text-decoration:none;font-size:12px}
mark{background:var(--hi);color:inherit}
[hidden]{display:none!important}
</style>
</head>
<body id="top">
<header class="top"><h1>${esc(title)}</h1><input id="q" type="search" placeholder="${esc(T('фильтр: метка, титул, адрес…'))}" autocomplete="off"><button id="th" type="button">${esc(T('тема'))}</button>
<div class="meta">${esc(opts.name || '')} · ${esc(date)} · ${T('страниц: {0}, записей: {1}, строк: {2}', (pages.length), (blocks.length), (total))} · ${esc(opts.version ? 'zxdbg ' + opts.version : 'zxdbg')}</div></header>
<main>
<nav class="toc"><h2>${esc(T('Оглавление'))}</h2>${index}</nav>
${body}
</main>
<script>
(function(){
  var root=document.documentElement;
  try{if(localStorage.getItem('zxdbg-html-theme')==='dark')root.classList.add('dark');else if(localStorage.getItem('zxdbg-html-theme')==='light')root.classList.remove('dark');else if(matchMedia('(prefers-color-scheme: dark)').matches)root.classList.add('dark');}catch(e){}
  document.getElementById('th').onclick=function(){root.classList.toggle('dark');try{localStorage.setItem('zxdbg-html-theme',root.classList.contains('dark')?'dark':'light');}catch(e){}};
  var q=document.getElementById('q');
  q.oninput=function(){
    var v=q.value.trim().toLowerCase();
    document.querySelectorAll('article.blk, .toc li').forEach(function(el){
      var own=el.classList.contains('blk')?el:null;
      var hit=!v||el.getAttribute('data-k').toLowerCase().indexOf(v)>=0||own&&own.textContent.toLowerCase().indexOf(v)>=0;
      el.hidden=!hit;
    });
    document.querySelectorAll('section.pg').forEach(function(s){var any=false;s.querySelectorAll('article.blk').forEach(function(a){if(!a.hidden)any=true;});s.hidden=!!v&&!any;});
  };
})();
</script>
</body>
</html>
`;
  return { html, stats: { pages: pages.length, blocks: blocks.length, lines: total } };
}

function pageTitle(p, n) {
  const w = p === 5 ? T(' ($4000-$7FFF)') : p === 2 ? T(' ($8000-$BFFF)') : '';
  return T('Банк {0}{1} — записей {2}', (p), (w), (n));
}
