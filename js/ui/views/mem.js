import { T } from '../../i18n.js';
// Консоль команд, карта памяти (банки/окна/тепло записей), AY-3-8910.
import { S, P, settings, h, on, emit, send, labelPhys, pageName, pageShort, physName, hex, clamp, PAGE, PAGE_SHIFT, showMenu, toast , icon } from '../core.js';
import { View } from '../view.js';
import { WM } from '../wm.js';

const CMDS = ['run', 'pause', 'stop', 'step', 'next', 'finish', 'out', 'back', 'rback', 'rout', 'rrun', 'frame', 'int', 'runto', 'bp', 'bpd', 'bpc', 'bl', 'wp', 'wpc', 'portbp', 'pbl', 'pbd', 'pbdc',
  'regs', 'set', 'poke', 'fill', 'peek', 'dump', 'disasm', 'a', 'sym', 'watch', 'unwatch', 'profile', 'trace', 'history', 'goto', 'speed', 'bank', 'mem', 'save', 'cls', 'pauseat', 'machine', 'raster',
  'tbreak', 'cdlog', 'slot', 'slots', 'find', 'mark', 'diff', 'hot', 'callargs', 'ay', 'help'];

const CONSOLE_LOG = [], CONSOLE_HIST = [];          // журнал и история команд общие: переживают закрытие окна и смену языка
export class ConsoleView extends View {
  static TYPE = 'console'; static get TITLE() { return T('Консоль'); } static ICON = 'terminal'; static INK = 'var(--accent)'; static SINGLE = true;
  static SIZE = { w: 620, h: 300 };
  constructor(params) { super(params); this.lines = CONSOLE_LOG; this.hist = CONSOLE_HIST; this.hi = this.hist.length; }
  init() {
    this.out = h('div.console');
    this.inp = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', placeholder: T('команда; help — список, Tab — подсказка') });
    this.body.append(this.out, h('div.console-in', {}, h('span', { html: icon('chevron-right', 12) }), this.inp));
    for (const l of this.lines) this.out.append(h('div.l.' + l.t, { text: l.s }));
    this._off = on('console', lines => { this.lines.push(...lines); if (this.lines.length > 3000) this.lines.splice(0, this.lines.length - 2000); if (this.visible) { const stick = this.out.scrollHeight - this.out.scrollTop - this.out.clientHeight < 30; for (const l of lines) this.out.append(h('div.l.' + l.t, { text: l.s })); while (this.out.childNodes.length > 2500) this.out.firstChild.remove(); if (stick) this.out.scrollTop = this.out.scrollHeight; } });
    this.inp.addEventListener('keydown', e => {
      e.stopPropagation();
      const v = this.inp.value;
      if (e.key === 'Enter') { const t = v.trim(); if (!t) return; if (this.hist[this.hist.length - 1] !== t) this.hist.push(t); this.hi = this.hist.length; this.inp.value = ''; send('cmd', { text: t }).catch(err => toast(err.message, 'err')); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (this.hi > 0) this.inp.value = this.hist[--this.hi] || ''; }
      else if (e.key === 'ArrowDown') { e.preventDefault(); this.hi = Math.min(this.hist.length, this.hi + 1); this.inp.value = this.hist[this.hi] || ''; }
      else if (e.key === 'Tab') { e.preventDefault(); this.complete(); }
      else if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); this.lines = []; this.out.innerHTML = ''; }
    });
    this.out.addEventListener('contextmenu', e => { e.preventDefault(); showMenu([{ label: T('Очистить'), on: () => { this.lines = []; this.out.innerHTML = ''; } }, { label: T('Копировать всё'), on: () => navigator.clipboard.writeText(this.lines.map(l => l.s).join('\n')) }], e.clientX, e.clientY); });
    if (!this.lines.length) send('cmd', { text: 'help' }).catch(() => {});
  }
  destroy() { if (this._off) this._off(); }
  show() { this.visible = true; this.out.innerHTML = ''; for (const l of this.lines.slice(-2000)) this.out.append(h('div.l.' + l.t, { text: l.s })); this.out.scrollTop = this.out.scrollHeight; }
  focus() { this.inp.focus(); }
  complete() {
    const v = this.inp.value, parts = v.split(/\s+/);
    const lastTok = parts[parts.length - 1].toLowerCase();
    let cands;
    if (parts.length <= 1) cands = CMDS.filter(c => c.startsWith(lastTok));
    else if (/^(bp|runto|wp|peek|dump|disasm|goto|a|sym|callargs)$/.test(parts[0].toLowerCase())) cands = S.symbols.list.filter(s => s.name.toLowerCase().startsWith(lastTok.replace(/^\$/, ''))).map(s => s.name).slice(0, 12);
    else cands = [];
    if (cands.length === 1) { parts[parts.length - 1] = cands[0]; this.inp.value = parts.join(' ') + ' '; }
    else if (cands.length > 1) { send('cmd', { text: 'help' }).catch(() => {}); }
  }
  menu() { return [{ label: T('Очистить'), on: () => { this.lines = []; this.out.innerHTML = ''; } }, { label: T('Скопировать всё'), on: () => navigator.clipboard.writeText(this.lines.map(l => l.s).join('\n')) }]; }
}

export class MapView extends View {
  static TYPE = 'map'; static get TITLE() { return T('Карта памяти'); } static ICON = 'map'; static INK = 'var(--green)'; static SINGLE = true;
  static SIZE = { w: 620, h: 300 };
  init() {
    this.grid = h('div.memmap');
    this.body.append(this.grid);
    this.grid.addEventListener('click', e => {
      const c = e.target.closest('.cellmap'); if (!c) return;
      const p = +c.dataset.page;
      emit('disasm-goto', { page: p, addr: p === 5 ? 0x4000 : p === 2 ? 0x8000 : p >= S.romBase ? 0 : 0xC000 });
    });
    this.grid.addEventListener('contextmenu', e => {
      e.preventDefault();
      const c = e.target.closest('.cellmap'); if (!c) return;
      const p = +c.dataset.page, w = c.dataset.w ? +c.dataset.w : -1;
      const P_ = S.profile || {};
      showMenu([
        { label: T('Открыть в дизасемблере'), on: () => emit('disasm-goto', { page: p, addr: p === 5 ? 0x4000 : p === 2 ? 0x8000 : p >= S.romBase ? 0 : 0xC000 }) },
        { label: T('Открыть в дампе'), on: () => emit('dump-goto', { page: p, addr: 0 }) },
        P_.paging && P_.paging !== 'none' && p < S.ramPages && { label: T("Отобразить банк в $C000 (7FFD)"), on: () => send('cmd', { text: 'bank ' + p }) },
        w >= 0 && { label: T("Банк сейчас в окне ${0}", (['0000', '4000', '8000', 'C000'][w])), check: false },
      ].filter(Boolean), e.clientX, e.clientY);
    });
    this._offs = [on('state', () => this.update()), on('frame', () => { if (!S.running) return; })];
    this.update();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.update(); }
  update() {
    if (!this.visible) return;
    this.grid.innerHTML = '';
    this.grid.append(h('span'), h('span', { text: '$0000', class: 'dim', style: { textAlign: 'center' } }), h('span', { text: '$4000', class: 'dim', style: { textAlign: 'center' } }), h('span', { text: '$8000', class: 'dim', style: { textAlign: 'center' } }), h('span', { text: '$C000', class: 'dim', style: { textAlign: 'center' } }),
      h('span.dim', { text: T('код/данные'), style: { gridColumn: 'span 4', textAlign: 'center' } }), h('span.dim', { text: T('записи'), style: { textAlign: 'center' } }), h('span.dim', { text: T('банк'), style: { textAlign: 'center' } }));
    const P_ = S.profile || {}, romN = (P_.romCount || 2) + (P_.hasTrdos ? 1 : 0);
    const total = S.ramPages + romN;
    for (let p = 0; p < total; p++) {
      const isRom = p >= S.romBase, page = isRom ? p : p;
      const code = codeBits(page), wr = wrBits(page), hits = hitBits(page);
      const cell = h('div.cellmap' + (S.map.includes(page) ? ' mapped' : ''), { 'data-page': page, title: `${pageName(page)}${S.map.includes(page) ? T(' · отображён в $') + ['0000', '4000', '8000', 'C000'][S.map.indexOf(page)] : ''}` + (isRom ? T(' (ПЗУ)') : '') },
        h('span', { text: pageShort(page) }), S.map.includes(page) ? h('span.w', { text: ['0', '1', '2', '3'][S.map.indexOf(page)] }) : null);
      cell.style.background = `linear-gradient(0deg, rgba(255,120,40,${wr}) 0 0), linear-gradient(90deg, rgba(74,158,255,${code}) 0 100%)`;
      cell.style.opacity = isRom && !S.hasPage(page) ? '0.3' : '';
      this.grid.append(cell);
    }
    this.setFoot(T("<span>7FFD <b>{0}</b>{1}</span><span>синий — код по анализу, оранжевый — недавние записи</span>", (hex(S.port7ffd, 2)), (S.port1ffd !== undefined && S.profile && S.profile.id && (S.profile.paging === 'plus3' || S.profile.paging === 'scorpion') ? ' · 1FFD <b>' + hex(S.port1ffd, 2) + '</b>' : '')));
  }
}
function codeBits(page) {
  const bm = S.pageCode[page]; if (!bm) return 0;
  let n = 0; for (let i = 0; i < 2048; i += 4) n += bm[i]; return Math.min(0.55, n / 500);
}
function wrBits(page) {
  if (page >= S.ramPages || !S.wr) return 0;
  let n = 0; const base = (page * PAGE) >> 3; for (let i = 0; i < 2048; i += 2) n += S.wr[base + i];
  return Math.min(0.7, n / 200);
}
function hitBits() { return 0; }

export class AyView extends View {
  static TYPE = 'ay'; static TITLE = 'AY-3-8910'; static ICON = 'audio-lines'; static INK = 'var(--magenta)'; static SINGLE = true;
  static SIZE = { w: 460, h: 300 };
  static get NAMES() { return [T('Тон A мл.'), T('Тон A ст.'), T('Тон B мл.'), T('Тон B ст.'), T('Тон C мл.'), T('Тон C ст.'), T('Шум'), T('Микшер'), T('Громк. A'), T('Громк. B'), T('Громк. C'), T('Огиб. мл.'), T('Огиб. ст.'), T('Форма огиб.'), T('Порт A'), T('Порт B')]; }
  init() {
    this.bar = h('div.view-toolbar');
    this.tbl = h('table.list');
    this.body.append(this.bar, this.tbl);
    this.tbl.addEventListener('change', e => {
      const inp = e.target.closest('[data-r]'); if (!inp) return;
      const v = parseInt(inp.value.replace(/^\$/, ''), inp.value.startsWith('$') ? 16 : 10);
      if (v >= 0 && v <= 255) send('cmd', { text: `ay ${inp.dataset.r} $${v.toString(16)}` });
    });
    this.bar.append(h('button', { type: 'button', text: S.profile && S.profile.hasAy ? T('AY есть') : T('Добавить AY (для 48K)'), class: S.profile && S.profile.hasAy ? 'on' : '', on: { click: () => { settings.ayAddOn = !(S.profile && S.profile.hasAy); send('settings', { ayAddOn: settings.ayAddOn }); } } }),
      h('span.hint', { text: T('периоды и громкости можно править; значения применяются сразу') }));
    this._offs = [on('state', () => this.update()), on('frame', () => { if (!S.running) return; }), on('load', () => this.update())];
    this.update();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.update(); }
  update() {
    if (!this.visible) return;
    const hz = S.profile && S.profile.ayHz || 1773400;
    let html = T('<thead><tr><th>рег.</th><th>назначение</th><th>значение</th><th></th></tr></thead>');
    for (let r = 0; r < 16; r++) {
      const v = S.ay[r];
      let note = '';
      if (r < 2 || (r >= 2 && r < 4) || r >= 4 && r < 6) { const base = r & ~1, per = S.ay[base] | S.ay[base + 1] << 8; note = per ? (hz / (16 * per)).toFixed(1) + T(' Гц') : '—'; }
      else if (r === 6) { const per = v << 1; note = per ? (hz / (16 * per)).toFixed(0) + T(' Гц') : '—'; }
      else if (r === 7) note = [...Array(3)].map((_, i) => `${'ABC'[i]}:${v >> (i + 3) & 1 ? T('тон') : ''}${v >> i & 1 ? '' : T('+шум')}`).join(' ');
      else if (r >= 8 && r <= 10) { const vol = v & 15, env = v >> 4 & 1; const bar = '▮'.repeat(vol) + '▯'.repeat(15 - vol); note = env ? T('огов. ') + bar : bar; }
      else if (r === 11 || r === 12) { const per = S.ay[11] | S.ay[12] << 8; note = per ? (hz / (256 * per)).toFixed(2) + T(' Гц') : '—'; }
      else if (r === 13) note = ['_\u203e', '\\_', '/\\', '\\/', '\\_', '/\\', '/\\', '/\\'][v & 15] || '';
      html += `<tr><td class="dim">${r}</td><td>${AyView.NAMES[r]}</td><td><input type="text" data-r="${r}" value="$${v.toString(16).padStart(2, '0')}" style="width:44px;height:18px;padding:0 3px${S.aySel === r ? ';border-color:var(--accent)' : ''}"></td><td class="dim">${note}</td></tr>`;
    }
    this.tbl.innerHTML = html;
    this.setFoot(T("<span>выбран рег. <b>{0}</b>{1}</span><span>тактовая AY <b>{2} МГц</b></span>", (S.aySel), (S.aySel >= 8 && S.aySel <= 10 ? T(' (громкость ') + 'ABC'[S.aySel - 8] + ')' : ''), (hz / 1e6)));
  }
}
