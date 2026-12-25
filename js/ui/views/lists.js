import { T } from '../../i18n.js';
// Списки: журнал инструкций, watches, брейкпоинты/вотчи/порты, горячие точки, трасса, поиск/дифф памяти.
import { S, settings, h, on, emit, send, label, labelPhys, pageName, pageShort, physName, hex, clamp, PAGE, PAGE_SHIFT, showMenu, toast, prompt2, resolveAddr, download , icon } from '../core.js';
import { decode, format } from '../../disasm.js';
import { checkSyntax } from '../../expr.js';
import { View } from '../view.js';

const laOf = phys => { const pg = phys >> PAGE_SHIFT, off = phys & (PAGE - 1); return pg === 5 ? 0x4000 | off : pg === 2 ? 0x8000 | off : pg >= S.romBase ? off : 0xC000 | off; };
export const gotoPhys = phys => emit('disasm-goto', { page: phys >> PAGE_SHIFT, addr: laOf(phys) });

// ---------- журнал ----------
export class HistoryView extends View {
  static TYPE = 'history'; static get TITLE() { return T('Журнал'); } static ICON = 'history'; static INK = 'var(--blue)';
  static SIZE = { w: 720, h: 320 };
  constructor(params) { super(params); this.pool = []; this.n = 0; }
  init() {
    this.list = h('div.list', { tabindex: '0' });
    this.body.append(this.list);
    this.list.addEventListener('click', e => { const el = e.target.closest('.row'); if (el) { const seq = +el.dataset.seq; send('step', { kind: 'goto', seq }).catch(err => toast(err.message, 'err')); } });
    this.list.addEventListener('contextmenu', e => { const el = e.target.closest('.row'); if (!el) return; e.preventDefault(); const seq = +el.dataset.seq, j = this.get(seq); showMenu([{ label: T("Перемотать время к инструкции #{0}", (seq)), on: () => send('step', { kind: 'goto', seq }) }, { label: T('Перейти к адресу в дизасемблере'), on: () => j && gotoPhys(j.phys) }, { label: T('Копировать строку'), on: () => navigator.clipboard.writeText(el.textContent) }], e.clientX, e.clientY); });
    this._offs = [on('state', () => this.render()), on('frame', () => { if (S.running) this.render(); }), on('settings', () => this.render())];
    this.render();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.render(); }
  resized() { this.render(); }
  get(seq) {
    const J = S.journal; if (!J || seq < J.from || seq >= J.from + J.count) return null;
    const i = (seq - J.from) * 8, w = k => J.buf[i + k];
    const pc = w(0) & 0xFFFF, page = J.banks[seq - J.from];
    return { seq, pc, sp: w(0) >>> 16, af: w(1) & 0xFFFF, bc: w(1) >>> 16, de: w(2) & 0xFFFF, hl: w(2) >>> 16, ix: w(3) & 0xFFFF, iy: w(3) >>> 16, page, phys: (page << PAGE_SHIFT) | (pc & (PAGE - 1)), t: w(7) & 0x1FFFF, frame: (w(7) >>> 17) & 0x7FFF };
  }
  render() {
    const L = this.list; if (!L || !this.visible) return;
    const J = S.journal, r = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row')) || 21;
    if (!J || !J.count) { L.innerHTML = T('<div class="empty">журнал пуст — выполните шаги или запустите программу</div>'); this.pool = []; this.setFoot(''); return; }
    const last = J.from + J.count - 1;
    if (L.dataset.last !== String(last) || this.pool.length !== J.count) {
      L.dataset.last = String(last);
      let html = '';
      for (let s = J.from; s <= last; s++) {
        const i = (s - J.from) * 8, w = k => J.buf[i + k];
        const pc = w(0) & 0xFFFF, page = J.banks[s - J.from], sp = w(0) >>> 16;
        const d = decode(pc, a => S.memAt(page, a));
        const t = format(d, { label: a => label(page, a), hexStyle: settings.hexStyle });
        const txt = `${t.mnem.s} ${t.ops.map(x => x.s).join(', ')}`;
        const f = w(7) & 0x1FFFF, fr = (w(7) >>> 17) & 0x7FFF;
        html += `<div class="row${s === S.seq - 1 ? ' pc' : ''}" data-seq="${s}"><span style="width:110px" class="dim">#${s}</span><span style="width:86px">${pageShort(page)}:${pc.toString(16).padStart(4, '0')}</span><span style="flex:1" class="mono">${escH(txt)}</span><span style="width:250px" class="dim">AF=${h4(w(1) & 0xFFFF)} BC=${h4(w(1) >>> 16)} DE=${h4(w(2) & 0xFFFF)} HL=${h4(w(2) >>> 16)} SP=${h4(sp)}</span><span style="width:120px" class="dim">f${fr} T${f}</span></div>`;
      }
      L.innerHTML = html.replace(/class="row/g, 'style="position:relative;height:' + r + 'px;display:flex;align-items:center;gap:4px;padding:0 8px" class="row');
      this.pool = new Array(J.count);                   // иначе условие выше истинно всегда и список перестраивается каждый кадр
      L.scrollTop = L.scrollHeight;
    }
    for (const el of L.querySelectorAll('.row.pc')) el.classList.remove('pc');
    this.setFoot(T("<span><b>{0}</b> инструкций, в памяти журнала <b>{1}</b></span><span>назад: <b>{2}</b></span><span class=\"dim\">щелчок — перемотать время к инструкции</span>", (J.count), (S.jcount >= 131072 ? '131k' : S.jcount), (Math.min(S.seq - S.jfirst, 131072))));
  }
}
const h4 = v => '$' + (v & 0xFFFF).toString(16).padStart(4, '0');
const escH = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// ---------- watches ----------
export class WatchesView extends View {
  static TYPE = 'watches'; static get TITLE() { return T('Вотчпоинты'); } static ICON = 'eye'; static INK = 'var(--yellow)';
  static SIZE = { w: 420, h: 240 };
  init() {
    this.tbl = h('table.list');
    this.inp = h('input', { type: 'text', placeholder: T('выражение: hl, (bc), $5c78, frame, a == 3'), style: { flex: '1' } });
    this.inp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && this.inp.value.trim()) {
        const expr = this.inp.value.trim();
        try { checkSyntax(expr); } catch (err) { toast(T("ошибка в выражении «{0}»: {1}", (expr), (err.message)), 'err'); e.stopPropagation(); return; }
        const list = S.watches.map(w => w.expr); if (!list.includes(expr)) list.push(expr); send('watch', { list }); this.inp.value = '';
      }
      e.stopPropagation();
    });
    this.body.append(this.tbl, h('div.console-in', {}, h('span', { text: '+' }), this.inp));
    this.tbl.addEventListener('click', e => {
      const b = e.target.closest('button[data-i]');
      if (b) { const list = S.watches.map(w => w.expr); list.splice(+b.dataset.i, 1); send('watch', { list }); }
    });
    this._offs = [on('state', () => this.update()), on('frame', () => { if (S.running) this.update(); })];
    this.update();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.update(); }
  update() {
    if (!this.visible) return;
    this.tbl.innerHTML = T('<thead><tr><th>выражение</th><th>значение</th><th>история</th><th></th></tr></thead>');
    const tb = this.tbl.createTBody();
    if (!S.watches.length) tb.append(h('tr', {}, h('td.dim', { colspan: '4', text: T('нет watches — добавьте выражение ниже') })));
    S.watches.forEach((w, i) => {
      const hist = w.history || [], n = hist.length;
      let spark = '';
      if (n > 1) {
        const lo = Math.min(...hist), hi = Math.max(...hist), sp = hi > lo ? 1 / (hi - lo) : 0;
        const pts = hist.slice(-96).map((v, k) => `${(k / Math.max(1, Math.min(n, 96) - 1)) * 90},${18 - (v - lo) * sp * 16}`).join(' ');
        spark = `<svg width="90" height="20"><polyline fill="none" stroke="var(--accent)" stroke-width="1.2" points="${pts}"/></svg>`;
      }
      tb.append(h('tr', {}, h('td', { text: w.expr }), h('td', { text: w.value === null ? T('ошибка') : hex(w.value) + (w.value < 256 && /^(\(.*\)|[a-z])$/i.test(w.expr) ? ' (' + w.value + ')' : '') }), h('td', { html: spark }), h('td', {}, h('button.icon', { type: 'button', text: '×', 'data-i': i, title: T('убрать') }))));
    });
    this.setFoot(T("<span>{0} выражений</span>", (S.watches.length)));
  }
}

// ---------- брейкпоинты / вотчи / порты ----------
export class BpsView extends View {
  static TYPE = 'bps'; static get TITLE() { return T('Брейкпоинты'); } static ICON = 'circle-dot'; static INK = 'var(--red)'; static SINGLE = true;
  static SIZE = { w: 640, h: 300 };
  init() {
    this.bar = h('div.view-toolbar');
    this.tbl = h('table.list');
    this.body.append(this.bar, this.tbl);
    this.bar.append(
      h('button', { type: 'button', text: T('+ брейкпоинт'), on: { click: () => this.addBp() } }),
      h('button', { type: 'button', text: T('+ по адресу (текущий банк)'), on: { click: () => prompt2(T('Брейкпоинт: адрес'), '$' + S.pc.toString(16), v => this.addBp(v), T('$8000, 2:$9500, имя метки')) } }),
      h('button', { type: 'button', text: T('+ порт'), on: { click: () => prompt2(T('Портовый брейкпоинт: порт (и через пробел r|w)'), '$fe r', v => { const [p, rw] = v.trim().split(/\s+/); send('portbp', { op: 'add', port: resolveNum(p), rw: rw || 'rw' }).catch(e => toast(e.message, 'err')); }, T('$fe r — чтение клавиатуры; $fffd w — запись AY')) } }),
      h('button', { type: 'button', text: T('+ вотчпоинт'), on: { click: () => prompt2(T('Вотчпоинт: адрес [len] [r|w|rw]'), '$5c78 3 w', v => { const [a, len, rw] = v.trim().split(/\s+/); const r = resolveAddr(a); if (r) send('wp', { op: 'add', page: r.page, addr: r.addr, len: +len || 1, rw: rw || 'rw' }); else toast(T('не понял адрес'), 'err'); }, T('$5c78 3 w — запись в FRAMES')) } }),
      h('span.grow'),
      h('button', { type: 'button', text: T('Очистить всё'), on: { click: () => { send('bp', { op: 'clear' }); send('wp', { op: 'clear' }); send('portbp', { op: 'clear' }); } } }),
    );
    this.tbl.addEventListener('click', e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const { act, kind, id } = b.dataset;
      if (act === 'del') send(kind === 'port' ? 'portbp' : kind === 'wp' ? 'wp' : 'bp', { op: 'del', id: +id });
      else if (act === 'goto') gotoPhys(+b.dataset.phys);
    });
    this.tbl.addEventListener('change', e => {
      const inp = e.target.closest('[data-patch]'); if (!inp) return;
      const [kind, id, field] = inp.dataset.patch.split(':');
      const patch = {}; patch[field] = field === 'ignore' ? +inp.value || 0 : field === 'enabled' ? inp.checked : inp.value.trim() || null;
      if (field === 'cond' && patch.cond) { try { checkSyntax(patch.cond); } catch (err) { toast(T("ошибка в условии «{0}»: {1}", (patch.cond), (err.message)), 'err'); inp.value = ''; return; } }
      send(kind === 'port' ? 'portbp' : kind === 'wp' ? 'wp' : 'bp', { op: 'update', id: +id, patch }).catch(e => toast(e.message, 'err'));
    });
    this._offs = [on('state', () => this.update())];
    this.update();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.update(); }
  addBp(v) {
    const r = v ? resolveAddr(v) : { page: S.map[S.pc >> PAGE_SHIFT], addr: S.pc };
    if (!r) return toast(T('не понял адрес'), 'err');
    send('bp', { op: 'add', page: r.page, addr: r.addr });
  }
  update() {
    if (!this.visible) return;
    if (this.tbl.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type === 'text') return;   // не сбивать ввод условия
    this.tbl.innerHTML = T('<thead><tr><th></th><th>тип</th><th>где</th><th>условие</th><th>срабатываний</th><th>пропустить</th><th></th></tr></thead>');
    const tb = this.tbl.createTBody();
    const row = (kind, on, where, cond, hits, ignore, id, phys, extra) => tb.append(h('tr', {},
      h('td', {}, h('input', { type: 'checkbox', checked: on, 'data-patch': `${kind}:${id}:enabled`, title: T('вкл/выкл') })),
      h('td', { text: kind === 'port' ? T('порт') : kind === 'wp' ? T('вотч') : 'bp' }),
      h('td', {}, where, extra ? h('span.dim', { text: ' ' + extra }) : null),
      h('td', {}, h('input', { type: 'text', value: cond || '', placeholder: T('условие (a == 3)'), 'data-patch': `${kind}:${id}:cond` })),
      h('td', { text: String(hits || 0) }),
      h('td', {}, h('input', { type: 'text', value: String(ignore || 0), style: { width: '44px' }, 'data-patch': `${kind}:${id}:ignore` })),
      h('td', {}, phys !== null ? h('button', { type: 'button', html: icon('locate-fixed', 12), 'data-act': 'goto', 'data-phys': phys, title: T('показать в дизасемблере') }) : null, h('button.icon', { type: 'button', html: icon('x', 12), 'data-act': 'del', 'data-kind': kind, 'data-id': id, title: T('удалить') }))));
    const real = S.bps.filter(b => !b.temp);
    const physOf = (page, addr) => (page << PAGE_SHIFT) | (addr & (PAGE - 1));    // addr — логический адрес: в банк берём только смещение
    for (const b of real) { const ph = physOf(b.page, b.addr); row('bp', b.enabled !== false, physName(ph), b.cond, b.hits, b.ignore, b.id, ph, b.log ? 'log: ' + b.log : ''); }
    for (const w of S.wps) { const ph = physOf(w.page, w.addr); row('wp', w.enabled !== false, `${physName(ph)} len ${w.len} ${w.rw}`, w.cond, null, null, w.id, ph); }
    for (const p of S.portBps) { const wide = p.port > 255, dm = wide ? 0xFFFF : 0xFF; row('port', p.enabled !== false, T("порт {0}{1} {2}", (hex(p.port, wide ? 4 : 2)), (p.mask !== dm ? T(' маска ') + hex(p.mask, p.mask > 255 ? 4 : 2) : ''), (p.rw)), p.cond, p.hits, p.ignore, p.id, null, p.log ? 'log: ' + p.log : ''); }
    if (!tb.rows.length) tb.append(h('tr', {}, h('td.dim', { colspan: '7', text: T('ничего не установлено — F9 в дизасемблере или кнопки выше') })));
    this.setFoot(T("<span>bp <b>{0}</b> · вотчи <b>{1}</b> · порты <b>{2}</b></span><span>последняя остановка: <b>{3}</b></span>", (real.length), (S.wps.length), (S.portBps.length), (escH(S.detail || S.reason))));
  }
}
const resolveNum = p => { const r = resolveAddr(p); return r ? r.addr : parseInt(String(p).replace(/^\$/, ''), 16) || 0; };

// ---------- горячие точки ----------
export class HotView extends View {
  static TYPE = 'hot'; static get TITLE() { return T('Горячие точки'); } static ICON = 'flame'; static INK = 'var(--red)';
  static SIZE = { w: 620, h: 340 };
  static DEFAULTS = { n: 60, scope: 'all' };
  constructor(params) { super(params); this.rows = []; }
  init() {
    this.bar = h('div.view-toolbar');
    this.tbl = h('table.list');
    this.body.append(this.bar, this.tbl);
    this.tbl.addEventListener('click', e => { const tr = e.target.closest('tr[data-phys]'); if (tr) gotoPhys(+tr.dataset.phys); });
    this._offs = [on('state', () => { if (!S.running) this.load(); })];
    this.buildBar(); this.load();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.load(); }
  buildBar() {
    this.bar.innerHTML = '';
    const sel = h('select', { onchange: e => { this.params.scope = e.target.value; this.load(); } }, h('option', { value: 'all', text: T('все банки') }), ...[...Array(S.ramPages).keys()].map(p => h('option', { value: p, text: pageName(p) })));
    sel.value = this.params.scope;
    this.bar.append(sel, h('button', { type: 'button', text: T('Обновить'), on: { click: () => this.load() } }), h('button', { type: 'button', text: T('Сбросить счётчики'), on: { click: () => send('cmd', { text: 'profile reset' }).then(() => this.load()) } }),
      h('button', { type: 'button', text: T('Экспорт .map'), title: T('карта исполнения: адреса, где побывал PC (формат rzxplay.py, для sna2ctl.py --map)'), on: { click: () => emit('export-codemap') } }),
      h('span.hint', { text: T('инструкции, съевшие больше всего тактов (профайлер)') }));
  }
  async load() {
    if (!this.visible) return;
    try {
      const page = this.params.scope === 'all' ? undefined : +this.params.scope;
      const r = await send('hot', { n: this.params.n, page });
      this.rows = r.hot; this.total = r.totalTs;
      this.render();
    } catch (e) { toast(e.message, 'err'); }
  }
  render() {
    const total = this.total || S.totalTs || 1;
    let html = T('<thead><tr><th>место</th><th>такты</th><th>%</th><th>выполнений</th><th>где</th><th>инструкция</th></tr></thead>');
    this.rows.forEach((x, i) => {
      const pct = 100 * x.ts / total;
      html += `<tr data-phys="${x.phys}"><td class="dim">${i + 1}</td><td>${Math.round(x.ts)}</td><td><span style="display:inline-block;width:${Math.min(100, Math.sqrt(pct) * 10)}%;min-width:2px;height:6px;background:linear-gradient(90deg,var(--yellow),var(--red));vertical-align:middle;border-radius:3px"></span> ${pct.toFixed(2)}%</td><td>${x.hits}</td><td>${escH(physName(x.phys))}${labelPhys(x.phys) ? ' <span class="t-lbl">' + escH(labelPhys(x.phys)) + '</span>' : ''}</td><td class="mono">${escH(x.text)}</td></tr>`;
    });
    if (!this.rows.length) html += T('<tr><td colspan="6" class="dim">пока пусто — запустите программу</td></tr>');
    this.tbl.innerHTML = html;
    this.setFoot(T("<span>всего <b>{0}</b> тактов</span><span class=\"dim\">щелчок — в дизасемблер</span>", (Math.round(total))));
  }
}

// ---------- трасса ----------
export class TraceView extends View {
  static TYPE = 'trace'; static get TITLE() { return T('Трасса'); } static ICON = 'route'; static INK = 'var(--cyan)'; static SINGLE = true;
  static SIZE = { w: 760, h: 320 };
  static DEFAULTS = { page: '', from: '', to: '' };
  constructor(params) { super(params); this.lines = []; this.have = 0; }
  init() {
    this.bar = h('div.view-toolbar');
    this.out = h('div.console.ai-log');
    this.body.append(this.bar, this.out);
    this.pg = h('input', { type: 'text', placeholder: T('банк (пусто — все)'), style: { width: '110px' } });
    this.from = h('input', { type: 'text', placeholder: T('от $8000'), style: { width: '90px' } });
    this.to = h('input', { type: 'text', placeholder: T('до $bfff'), style: { width: '90px' } });
    this.btn = h('button', { type: 'button', text: T('● Запись трассы'), class: 'on', on: { click: () => this.toggle() } });
    this.bar.append(this.btn, h('span.hint', { text: T('фильтр:') }), this.pg, this.from, this.to,
      h('span.grow'), h('button', { type: 'button', text: T('Экспорт .txt'), on: { click: () => download('trace.txt', this.lines.join('\n'), 'text/plain') } }), h('button', { type: 'button', text: T('Очистить'), on: { click: async () => { await send('trace', { on: S.trace.on, filter: this.filter() }); this.lines = []; this.have = 0; this.render(); } } }));
    this.out.addEventListener('scroll', () => { this.stick = this.out.scrollHeight - this.out.scrollTop - this.out.clientHeight < 8; });
    this._offs = [on('state', () => this.pull()), on('frame', () => this.pull())];
    this.stick = true;
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.pull(); }
  filter() {
    const f = {};
    if (/^\d+$/.test(this.pg.value.trim())) f.page = +this.pg.value.trim();
    const a = resolveAddr(this.from.value.trim()), b = resolveAddr(this.to.value.trim());
    if (a) f.from = a.addr; if (b) f.to = b.addr;
    return f.from === undefined && f.page === undefined ? null : f;
  }
  async toggle() {
    const on = !S.trace.on;
    await send('trace', { on, filter: on ? this.filter() : null });
    this.lines = []; this.have = 0;
    this.btn.classList.toggle('on', on); this.btn.textContent = on ? T('● Запись трассы') : T('○ Запись трассы');
    this.render();
  }
  busy = false;
  async pull() {
    if (!this.visible || this.busy) return;
    const t = S.trace;
    if (!t || t.on !== (this.btn.classList.contains('on'))) { this.btn.classList.toggle('on', !!(t && t.on)); this.btn.textContent = t && t.on ? T('● Запись трассы') : T('○ Запись трассы'); }
    if (!t || !t.on) return;
    const end = t.first + (t.count || 0);
    if (end <= this.have) return;
    this.busy = true;
    try {
      const r = await send('traceGet', { from: this.have, max: 4000 });
      if (r.from !== this.have) { this.lines = []; }
      this.lines.push(...r.lines);
      this.have = r.from + r.lines.length;
      if (this.lines.length > 20000) this.lines.splice(0, this.lines.length - 15000);
      this.render();
    } catch (e) { /* трасса выключилась */ } finally { this.busy = false; }
  }
  render() {
    const o = this.out;
    o.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const l of this.lines.slice(-3000)) frag.append(h('div.l', { text: l }));
    o.append(frag);
    if (this.stick) o.scrollTop = o.scrollHeight;
    this.setFoot(T("<span>строк: <b>{0}</b>{1}</span><span class=\"dim\">колонки: кадр, T, #инструкции, банк:PC, регистры, инструкция</span>", (S.trace ? S.trace.count : 0), (S.trace && S.trace.on ? T(' · запись') : '')));
  }
}

// ---------- поиск / дифф памяти ----------
export class SearchView extends View {
  static TYPE = 'search'; static get TITLE() { return T('Поиск в памяти'); } static ICON = 'search'; static INK = 'var(--green)'; static SINGLE = true;
  static SIZE = { w: 640, h: 360 };
  constructor(params) { super(params); this.prev = []; }
  init() {
    this.bar = h('div.view-toolbar'), this.bar2 = h('div.view-toolbar');
    this.tbl = h('table.list');
    this.body.append(this.bar, this.bar2, this.tbl);
    this.typeSel = h('select', {}, ...[['u8', T('байт 0..255')], ['i8', T('байт −128..127')], ['u16', T('слово LE')], ['i16', T('слово со знаком')], ['hex', T('байты hex')], ['text', T('текст ASCII')]].map(([v, t]) => h('option', { value: v, text: t })));
    this.cmp = h('select', {}, ...[['eq', '='], ['ne', '≠'], ['gt', '>'], ['lt', '<'], ['ge', '≥'], ['le', '≤']].map(([v, t]) => h('option', { value: v, text: t })));
    this.val = h('input', { type: 'text', placeholder: T('значение: 42, $1f, DE AD, текст'), style: { width: '220px' } });
    this.scope = h('select', {}, h('option', { value: 'ram', text: T('вся память') }), ...[...Array(S.ramPages).keys()].map(p => h('option', { value: p, text: pageName(p) })));
    this.cmp2 = h('select', {}, ...[['changed', T('изменилось')], ['same', T('не изменилось')], ['gt', T('стало >')], ['lt', T('стало <')], ['ge', T('стало ≥')], ['le', T('стало ≤')], ['incby', T('выросло на N')], ['decby', T('упало на N')]].map(([v, t]) => h('option', { value: v, text: t })));
    this.delta = h('input', { type: 'text', placeholder: 'N', style: { width: '40px' } });
    this.next = h('button', { type: 'button', text: T('Сравнить с прошлым'), on: { click: () => this.run(true) } });
    this.next.disabled = true;
    this.bar.append(h('span.hint', { text: T('искать') }), this.typeSel, this.cmp, this.val, this.scope, h('button', { type: 'button', text: T('Найти'), class: 'pri', on: { click: () => this.run(false) } }));
    this.bar2.append(h('span.hint', { text: T('повторный поиск (чит-поиск)') }), this.cmp2, this.delta, this.next, h('span.grow'),
      h('button', { type: 'button', text: T('Снимок памяти'), on: { click: () => send('mark').then(r => { this.marked = true; toast(T("снимок: {0} байт", (r.bytes))); }) } }),
      h('button', { type: 'button', text: T('Что изменилось'), on: { click: () => this.diff() } }));
    this.tbl.addEventListener('click', e => { const tr = e.target.closest('tr[data-phys]'); if (tr) { const ph = +tr.dataset.phys; emit('dump-goto', { page: ph >> PAGE_SHIFT, addr: ph & (PAGE - 1) }); } });
    this.run(false);
  }
  show() { this.visible = true; }
  spec() {
    const t = this.typeSel.value, v = this.val.value.trim();
    if (!v) return null;
    let value;
    if (t === 'text') value = v;
    else if (t === 'hex') { const parts = v.replace(/[\s,:]+/g, '').match(/.{1,2}/g); if (!parts) return null; value = parts.map(x => parseInt(x, 16)); if (value.some(isNaN)) return null; }
    else { const n = v.startsWith('$') ? parseInt(v.slice(1), 16) : v.startsWith('0x') ? parseInt(v.slice(2), 16) : v.startsWith('-') ? parseInt(v, 10) : parseInt(v, v.match(/[a-f]/i) ? 16 : 10); if (isNaN(n)) return null; value = n; }
    return { type: t === 'hex' ? 'bytes' : t, value, compare: this.cmp.value, pages: this.scope.value === 'ram' ? 'ram' : [+this.scope.value], limit: 5000 };
  }
  async run(again) {
    let spec;
    if (again) { if (!this.prev.length) return toast(T('сначала выполните поиск'), 'err'); spec = { prev: this.prev, compare: this.cmp2.value, delta: +this.delta.value || 0, limit: 5000 }; }
    else { spec = this.spec(); if (!spec) return; }
    try {
      const r = await send('search', { spec });
      this.prev = r.results;
      this.next.disabled = !this.prev.length;
      this.render(r.results, again ? T("повторно: {0}", (r.total)) : T("найдено: {0}", (r.total)));
    } catch (e) { toast(e.message, 'err'); }
  }
  async diff() {
    let r;
    try { r = await send('diff'); } catch (e) { return toast(e.message, 'err'); }
    if (r.missing) return toast(T('сначала сделайте снимок памяти'), 'err');
    let html = T('<thead><tr><th>банк</th><th>диапазон</th><th>байт</th></tr></thead>');
    for (const g of r.ranges.slice(0, 500)) html += `<tr data-phys="${(g.page << PAGE_SHIFT) | g.from}"><td>${pageName(g.page)}</td><td>$${g.from.toString(16).padStart(4, '0')}–$${(g.to - 1).toString(16).padStart(4, '0')}</td><td>${g.to - g.from}</td></tr>`;
    if (!r.ranges.length) html += T('<tr><td colspan="3" class="dim">ничего не изменилось</td></tr>');
    this.tbl.innerHTML = html;
    this.setFoot(T("<span>изменилось <b>{0}</b> байт в <b>{1}</b> диапазонах{2}</span>", (r.total), (r.ranges.length), (r.truncated ? T(' (список обрезан)') : '')));
  }
  render(results, msg) {
    let html = T("<thead><tr><th>где</th><th>значение</th><th>метка</th></tr></thead>");
    for (const e of results.slice(0, 500)) {
      const v = Array.isArray(e.val) ? e.val.map(x => hex(x, 2)).join(' ') : e.type === 'text' ? JSON.stringify(e.val) : hex(e.val, e.type === 'u8' || e.type === 'i8' ? 2 : 4) + (e.val < 0 ? ` (${e.val})` : '');
      html += `<tr data-phys="${e.phys}"><td>${escH(physName(e.phys))}</td><td class="mono">${escH(v)}</td><td class="t-lbl">${escH(labelPhys(e.phys) || '')}</td></tr>`;
    }
    if (!results.length) html += T('<tr><td colspan="3" class="dim">нет совпадений</td></tr>');
    this.tbl.innerHTML = html;
    this.setFoot(T("<span>{0}{1}</span><span class=\"dim\">показаны первые {2}; щелчок — открыть в дампе</span>", (escH(msg || '')), (results.length >= 5000 ? '+' : ''), (Math.min(500, results.length))));
  }
}
