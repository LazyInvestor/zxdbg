import { T } from '../../i18n.js';
// BASIC: листинг программы и переменные — снимка (PROG…VARS), блока ленты или BASIC-файла диска.
import { S, h, on, emit, send, hex, download, toast } from '../core.js';
import { WM } from '../wm.js';
import { View } from '../view.js';

const BLOCK_KIND = [() => T('программа'), () => T('массив чисел'), () => T('массив строк')];
const KIND = { num: () => T('число'), str: () => T('строка'), arr: () => T('массив чисел'), sarr: () => T('массив строк'), for: () => T('счётчик FOR') };

export class BasicView extends View {
  static TYPE = 'basic'; static get TITLE() { return T('BASIC'); } static ICON = 'list'; static INK = 'var(--yellow)'; static SINGLE = true;
  static SIZE = { w: 640, h: 460 };
  static DEFAULTS = { source: 'mem', tab: 'prog' };        // source: 'mem' | { tape: индекс заголовка } | { disk: индекс файла }
  constructor(params) { super(params); this.data = null; this.rev = 0; }
  get subtitle() {
    const s = this.params.source;
    return s === 'mem' ? T('снимок') : s.name || (s.tape !== undefined ? T('лента') : T('диск'));
  }
  init() {
    this.bar = h('div.view-toolbar');
    this.tabs = h('div.view-toolbar');
    this.box = h('div', { style: { flex: '1', minHeight: '0', display: 'flex', flexDirection: 'column' } });   // не this.pane: это поле занято доком (WM)
    this.body.append(this.bar, this.tabs, this.box);
    this.build();
    this._offs = [on('load', () => this.load()), on('state', () => { if (this.visible && !S.running && this.params.source === 'mem') this.soon(); })];
    this.load();
  }
  destroy() { for (const f of this._offs || []) f(); clearTimeout(this._t); }
  show() { this.visible = true; this.load(); }
  hide() { this.visible = false; }
  // уже открытое окно переключается на другой источник (блок ленты, файл диска)
  navigate(params) { this.params = { ...this.constructor.DEFAULTS, ...params }; this.data = null; this.build(); this.load(); WM.tabTitle(this); }
  menu() {
    return [
      { label: T('Обновить'), on: () => this.load() },
      { label: T('Копировать листинг'), on: () => navigator.clipboard.writeText(this.listingText()) },
      { label: T('Экспорт листинга (.txt)'), on: () => this.export() },
    ];
  }
  soon() { clearTimeout(this._t); this._t = setTimeout(() => { if (this.alive) this.load(); }, 200); }
  async load() {
    const s = this.params.source, q = s === 'mem' ? {} : s.tape !== undefined ? { tape: s.tape } : { disk: s.disk };
    const rev = ++this.rev;
    try { const r = await send('basic', q); if (rev !== this.rev || !this.alive) return; this.data = r; this.error = null; this.render(); }
    catch (e) { if (rev !== this.rev || !this.alive) return; this.data = null; this.error = e.message; this.render(); }
  }
  listingText() { return (this.data ? this.data.lines : []).map(l => l.text ? `${l.line} ${l.text}` : '').filter(Boolean).join('\n'); }
  export() {
    const d = this.data, name = d && d.kind !== 'mem' && d.name ? d.name : (S.snapName || 'basic').replace(/\.[^.]*$/, '');
    download(name + '.bas.txt', this.listingText() + '\n', 'text/plain');
  }
  build() {
    const s = this.params.source;
    this.bar.innerHTML = '';
    this.bar.append(
      h('button', { type: 'button', text: T('Обновить'), on: { click: () => this.load() } }),
      h('button', { type: 'button', text: T('Копировать'), on: { click: () => navigator.clipboard.writeText(this.listingText()).then(() => toast(T('скопировано'))) } }),
      h('button', { type: 'button', text: T('Экспорт .txt'), on: { click: () => this.export() } }),
      h('span.grow'),
    );
    if (s !== 'mem') this.bar.append(h('button', { type: 'button', text: T('снимок'), title: T('листинг программы в памяти машины'), on: { click: () => this.navigate({ source: 'mem' }) } }));
    this.tabs.innerHTML = '';
    const d = this.data, n = d ? d.lines.length : 0, v = d ? d.vars.length : 0;
    for (const [t, label] of [['prog', T('Программа') + (d ? ` (${n})` : '')], ['vars', T('Переменные') + (d ? ` (${v})` : '')]])
      this.tabs.append(h('button', { type: 'button', text: label, class: this.params.tab === t ? 'on' : '', on: { click: () => { this.params.tab = t; this.build(); this.render(); } } }));
  }
  render() {
    const P = this.box, d = this.data;
    P.innerHTML = '';
    if (!d) { P.append(h('div.empty', { text: this.error || T('загрузка…') })); this.setFoot(''); return; }
    if (this.params.tab === 'vars') {
      if (!d.vars.length) P.append(h('div.empty', { text: T('переменных нет') }));
      else {
        const tbl = h('table.list');
        tbl.innerHTML = T('<thead><tr><th>имя</th><th>тип</th><th>значение</th><th>адрес</th></tr></thead>');
        const tb = tbl.createTBody();
        for (const v of d.vars) {
          const go = d.kind === 'mem';
          tb.append(h('tr', go ? { 'data-addr': v.addr, style: { cursor: 'pointer' }, title: T('открыть в дизасемблере') } : {},
            h('td', { text: v.name }), h('td', { class: 'dim', text: (KIND[v.kind] || (() => v.kind))() }), h('td', { style: { whiteSpace: 'pre-wrap' }, text: v.text.slice(v.name.length) }), h('td', { class: 'dim', text: d.kind === 'mem' ? hex(v.addr) : '' })));
        }
        if (d.kind === 'mem') tbl.addEventListener('click', e => { const r = e.target.closest('tr[data-addr]'); if (r) emit('disasm-goto', { page: 5, addr: +r.dataset.addr }); });
        P.append(tbl);
      }
    } else {
      if (!d.lines.length) P.append(h('div.empty', { text: d.kind === 'mem' ? T('в памяти машины нет BASIC-программы (PROG и VARS сомкнуты)') : T('строк нет') }));
      else {
        const box = h('div.basic');
        if (d.kind === 'mem') box.addEventListener('click', e => { const r = e.target.closest('.bl[data-addr]'); if (r) emit('disasm-goto', { page: 5, addr: +r.dataset.addr }); });
        for (const l of d.lines) {
          const mark = l.cut ? T('в заголовке длина {0} — строка читается до первого $0D', hex(l.declared)) : null;   // «защищённые» загрузчики
          box.append(h('div.bl' + (d.kind === 'mem' ? ' goto' : ''), d.kind === 'mem' ? { 'data-addr': l.addr, title: T('строка {0} · открыть в дизасемблере', (hex(l.addr))) } : {},
            h('span.ln', { text: l.cut ? `${l.line}*` : String(l.line), title: mark }), h('span.tx', { text: l.text, title: mark })));
        }
        P.append(box);
      }
    }
    const same = d.lines.length ? d.lines[d.lines.length - 1].addr + 4 + d.lines[d.lines.length - 1].len : d.prog;
    this.setFoot(d.kind === 'mem'
      ? T('<span>PROG <b>{0}</b>–<b>{1}</b> · VARS <b>{2}</b>–<b>{3}</b></span><span>строк <b>{4}</b> · переменных <b>{5}</b></span>', (hex(d.prog)), (hex(Math.min(d.varsAddr, same))), (hex(d.varsAddr)), (hex(d.eLine)), (d.lines.length), (d.vars.length))
      : T('<span><b>{0}</b> · {1}</span><span>строк <b>{2}</b> · переменных <b>{3}</b></span>', (d.name || '?'), (BLOCK_KIND[d.typeCode] || BLOCK_KIND[0])(), (d.lines.length), (d.vars.length)));
  }
}
