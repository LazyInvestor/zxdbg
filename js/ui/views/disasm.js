import { T } from '../../i18n.js';
// Вид «Дизасемблер»: виртуализованный список инструкций/данных/исходника по 4 окнам 64K, стрелки переходов,
// миникарта, тултипы, контекстное меню, редактирование (метка, комментарий, байты, ассемблер), режим декомпиляции.
import { S, P, settings, saveSettings, h, on, emit, send, label, labelPhys, decodeAt, pageName, pageShort, physName, hex, clamp, PAGE, PAGE_SHIFT,
  showTip, hideTip, cancelTip, showMenu, prompt2, toast, requestAnalysis, scheduleAnalysis, annChanged, resolveAddr, romFxHint, icon } from '../core.js';
import { makeGoto } from '../goto.js';
import { decode, format, isCall, assemble, MNEMONICS, DIRECTIVES, REGS, text as disText, layoutRows } from '../../disasm.js';
import { View } from '../view.js';
import { WM } from '../wm.js';
import { BlocksGraph } from './graph.js';
let labelCtx = null;                                         // 2d-контекст для замера ширины колонки меток

const WIN_ADDR = [0x0000, 0x4000, 0x8000, 0xC000];
const ARROW_W = 40;                                                 // ширина поля стрелок переходов (= --w-arr в theme.css)
const condEval = { nz: f => !(f & 0x40), z: f => !!(f & 0x40), nc: f => !(f & 1), c: f => !!(f & 1), po: f => !(f & 4), pe: f => !!(f & 4), p: f => !(f & 0x80), m: f => !!(f & 0x80) };
const AYREG = ['Тон A: период мл.', 'Тон A: период ст.', 'Тон B: период мл.', 'Тон B: период ст.', 'Тон C: период мл.', 'Тон C: период ст.', 'Шум: период', 'Микшер', 'Громкость A', 'Громкость B', 'Громкость C', 'Огибающая: период мл.', 'Огибающая: период ст.', 'Огибающая: форма', 'Порт A', 'Порт B'];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const TOK = /('[^']*'|"[^"]*"|\$[0-9a-fA-F]+|0x[0-9a-fA-F]+|#[0-9a-fA-F]+|%[01]+|\b\d[\dA-Fa-f]*h\b|\b\d+\b|[A-Za-z_.@][\w.$@]*|\s+|.)/gs;

export class DisasmView extends View {
  static TYPE = 'disasm'; static get TITLE() { return T('Дизасемблер'); } static ICON = 'binary'; static INK = 'var(--blue)'; static SINGLE = false;
  static SIZE = { w: 760, h: 520 };
  static DEFAULTS = { mode: 'disasm', followPc: true };

  constructor(params) {
    super(params);
    this.d = { map: [...S.map], rows: [], winStart: [0, 0, 0, 0], winKey: ['', '', '', ''], sel: null, selPhys: 0, nav: [], navIdx: -1, pool: [], selTargets: null,
      expand: new Map(), pin: [false, false, false, false], lastPcPhys: -1, freeRun: false, ana: null, mmKey: '', decLines: null, decEntry: 0, landRev: S.landRev };
    this.arrHl = -1;
    this.aiCmt = new Map();
  }
  get subtitle() { const s = this.d.sel; return s ? pageShort(s.page) + ':' + hex(s.addr).slice(1) : ''; }
  get mode() { return this.params.mode; }
  ROW() { return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row')) || 21; }

  init() {
    const d = this.d, self = this;
    // строка над списком, пока в памяти ничего нет: после перезагрузки страницы список стоит на $0000 ПЗУ, и не понять, что машина пустая
    this.emptyNote = h('div.empty-note.hidden', {}, h('span', { text: T('Память машины пуста — ничего не загружено. Откройте файл: Ctrl+O или перетащите его в окно.') }),
      h('button', { type: 'button', text: T('Открыть файл…'), on: { click: () => emit('pick-files') } }));
    this.body.append(this.emptyNote);
    this.chips = h('div.view-toolbar');
    this.body.append(this.chips);
    // поле адреса в панели: пока в него не смотрят — показывает адрес выделенной строки; набрал адрес или имя — переход в этом окне
    this.goto = makeGoto({ map: () => this.d.map, attrs: { placeholder: T('адрес / метка'), title: T('Переход по адресу: $8000, 2:$9500, R0:$0D6B, T:3D2F или имя метки — Ctrl+G') },
      go: it => { if (it.text !== undefined) this.gotoQuery(it.text); else this.gotoAddr(it.page, it.addr); },
      blur: () => { this.chipsStale = false; this.updateChips(); } });
    const head = h('div.disasm-head');
    for (const [cls, t] of [['c-gut', ''], ['c-addr', 'address'], ['c-src', 'src'], ['c-bytes', 'bytes'], ['c-label', T('метка')], ['c-code', 'disassembly'], ['c-xref', 'xrefs'], ['c-prof', 'heat']]) head.append(h('div.cell.' + cls, { text: t }));
    this.head = head;
    this.list = h('div.disasm', { tabindex: '0' });
    this.list.append(h('div.spacer.top'), h('div.spacer.bot'));
    this.arrows = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.arrows.setAttribute('class', 'arrows');
    this.list.append(this.arrows);
    this.mm = h('canvas.minimap', { width: 10, height: 10 });
    this.wrap = h('div', { style: { position: 'relative', flex: '1', minHeight: '0', display: 'flex', flexDirection: 'column' } }, head, this.list);
    this.list.style.position = 'relative';
    this.wrap.append(this.mm);
    this.body.append(this.wrap);
    this.graph = new BlocksGraph(this); this.wrap.append(this.graph.el);   // вид кода блоками (режим «Граф»)
    if (this.mode === 'graph') this.graph.show();                         // раскладка восстановлена с графом: листинг скрыт сразу
    this.buildChips();
    // события
    this.list.addEventListener('scroll', () => this.render());
    this.list.addEventListener('mousedown', e => {
      if (e.button !== 0) return;                      // правая кнопка — в contextmenu (см. ниже)
      const row = this.rowFromEvent(e);
      if (!row) return;
      if (e.target.classList.contains('bpdot')) { this.toggleBp(row.phys); return; }
      this.select(row);
      this.list.focus({ preventScroll: true });
    });
    this.list.addEventListener('dblclick', e => {
      const row = this.rowFromEvent(e);
      if (!row) return;
      if (row.kind === 'fill') { this.toggleFill(row); return; }
      if (e.target.closest('.c-bytes')) { this.editBytes(row); return; }
      const tg = e.target.closest('[data-target]');
      if (tg) { this.gotoAddr(this.targetPage(row, +tg.dataset.target), +tg.dataset.target); return; }
      if (e.target.classList.contains('lbl')) { this.editLabel(row); return; }
      if (e.target.closest('.c-cmt')) { this.editComment(row); return; }
      this.followJump(row);
    });
    this.list.addEventListener('mousemove', e => this.handleHover(e));
    this.list.addEventListener('mouseleave', () => { hideTip(); this.hlArrows(-1); });
    // меню — именно по contextmenu, а не по mousedown правой кнопкой: открытое по mousedown меню оказывается
    // под курсором, событие contextmenu попадает уже в него, и поверх нашего меню всплывает системное
    this.list.addEventListener('contextmenu', e => {
      e.preventDefault();
      const row = this.rowFromEvent(e);
      if (row) this.ctxMenu(row, e);
    });
    this.list.addEventListener('keydown', e => this.onKey(e));
    this.list.addEventListener('wheel', () => cancelTip(), { passive: true });
    // миникарта
    const mmSeek = e => { const r = this.mm.getBoundingClientRect(); const idx = clamp(((e.clientY - r.top) / Math.max(1, r.height) * d.rows.length) | 0, 0, d.rows.length - 1); if (!d.rows.length) return; this.list.scrollTop = idx * this.ROW(); this.select(d.rows[idx], { center: false }); };
    this.mm.addEventListener('pointerdown', e => { e.preventDefault(); mmSeek(e); this.mm.onpointermove = ev => ev.buttons && mmSeek(ev); });
    this.mm.addEventListener('pointerup', () => { this.mm.onpointermove = null; }); this.mm.addEventListener('pointercancel', () => { this.mm.onpointermove = null; });
    this._offs = [
      on('state', () => { this.syncMap(); this.followPc(); this.updateChips(); this.render(); this.landOnEntry(); this.syncEmpty(); }),
      on('frame', () => { if (S.running) { d.freeRun = true; this.followPc(); this.render(); } else { this.syncMap(); this.updateChips(); } }),   // freeRun — машина шла свободно: останов «дальним»
      on('analysis', res => { if (res.key === d.map.join(',')) { d.ana = res; d.winKey = ['', '', '', '']; this.graph.invalidate(); this.rebuild(true); this.render(); } }),
      on('load', () => {
        d.map = [...S.map]; d.pin.fill(false); d.expand.clear(); d.nav = []; d.navIdx = -1; d.sel = null; d.selTargets = null; d.lastPcPhys = -1; d.freeRun = false; d.ana = null; d.decLines = null;
        this.winKeyReset(); this.applyCols(); this.graph.reset(); this.requestAna(); this.syncEmpty();
        setTimeout(() => { if (S.entry) { d.landRev = S.landRev; this.gotoAddr(S.entry.page, S.entry.addr, { nav: false }); } else this.followPc(true); this.render(); }, 60);   // точка старта известна — на неё, иначе на PC
      }),
      on('ann', () => this.onAnn()),
      on('settings', () => { this.applyCols(); this.graph.restyle(); }),
      on('goto', ({ page, addr }) => this.gotoAddr(page, addr, { show: true })),
      on('run-to-cursor', () => { if (d.sel) send('runto', { page: d.sel.page, addr: d.sel.addr & 0xFFFF }); }),
      on('disasm-goto', ({ page, addr }) => this.gotoAddr(page, addr, { show: true })),   // щелчок в другом окне (BASIC, функции, горячие точки…)
    ];
    // окно могло быть открыто позже загрузки: берём готовый анализ текущей карты или запрашиваем
    d.ana = S.analysis && S.analysis.key === d.map.join(',') ? S.analysis : null;
    this.applyCols();
    this.rebuild(true);
    if (!d.ana) this.requestAna();
    // восстановленная позиция (раскладка сохранена со строкой `sel` — переключение языка пересоздаёт окна): применять, когда список размечен
    this.pendingSel = Array.isArray(this.params.sel) ? this.params.sel : null;
    this._empty = null; this.syncEmpty();
  }
  // подсказка «память пуста» — пока ядро не сообщило, что в машину что-то загружено
  syncEmpty() {
    const empty = !S.loadedInfo;
    if (empty === this._empty) return;
    this._empty = empty;
    this.emptyNote.classList.toggle('hidden', !empty);
  }
  // новая точка старта (загрузка с ленты пошла, восстановлен сеанс): показать её один раз, каким бы ни был курсор.
  // Окно спрятано за вкладкой — отложенно: список размечается только у видимого окна
  landOnEntry() {
    const d = this.d, e = S.entry;
    if (S.landRev === d.landRev) return;
    d.landRev = S.landRev;
    if (!e || !S.regs) return;
    if (!this.visible) { this.pendingSel = [e.page, e.addr]; return; }
    this.gotoAddr(e.page, e.addr, { nav: false });
  }
  destroy() { for (const f of this._offs || []) f(); clearTimeout(this.flashT); }
  show() { this.visible = true; if (this.mode === 'graph' && !this.graph.visible()) this.graph.show(); this.applyCols(); if (!this.d.ana && S.analysis && S.analysis.key === this.d.map.join(',')) { this.d.ana = S.analysis; this.winKeyReset(); this.rebuild(true); } this.rebuild(true); this.render();
    if (this.pendingSel) {                         // после restore — на сохранённую строку (иначе окно открывается на начале ПЗУ)
      const sel = this.pendingSel; this.pendingSel = null;
      const idx = this.rowOfAddr(sel[0], sel[1]);
      if (idx >= 0) this.select(this.d.rows[idx], { center: true });
      else if (Number.isInteger(sel[0]) && sel[0] >= 0) this.gotoAddr(sel[0], sel[1], { center: true, nav: false });   // страницы нет в окнах дизасемблера (после перезагрузки машина другая) — подключить её, иначе окно остаётся на $0000
    } else if (!this.shown && this.params.followPc && S.regs) this.followPc(true, true);   // новое окно — на PC, а не на начале ПЗУ
    this.shown = true;
    this.syncEmpty();
  }
  hide() { this.visible = false; }
  resized() { if (!this.rebuild(false) && this.mode !== 'decompile') this.sizeSpacers(); this.render(); }
  winKeyReset() { this.d.winKey = ['', '', '', '']; }
  applyCols() {
    const L = this.list; if (!L) return;
    const hidden = {                                                      // одинаково для строк и для шапки — подписи колонок стоят над своими колонками
      'no-src': !S.symbols.haveLst || !settings.showSrcLine || this.mode === 'decompile',
      'no-xref': !settings.showXrefs || this.mode === 'decompile',
      'no-prof': !settings.showProfile || this.mode === 'decompile',
      'no-bytes': !settings.showBytes || this.mode === 'decompile',
      'no-label': !settings.showLabels || this.mode === 'decompile',
    };
    for (const el of [L, this.head]) for (const k in hidden) el.classList.toggle(k, hidden[k]);
    this.sizeLabelCol();
    this.head.querySelector('.c-code').textContent = this.mode === 'decompile' ? T('псевдокод') : this.mode === 'source' ? T('исходник') : T('дизасемблирование');
    this.buildChips();
  }
  onAnn() {
    // комментарии ИИ → плоская карта; сброс кэша строк
    this.aiCmt = new Map();
    for (const [, f] of P.ann.functions) if (f.comments) for (const [ph, t] of f.comments) if (t) this.aiCmt.set(ph, t);
    this.winKeyReset(); this.graph.invalidate(); this.rebuild(true); this.render();
  }

  // ---------- кэш строк по окнам ----------
  winHash(page) { let s = 0; const b = S.memPage(page); for (let i = 0; i < PAGE; i += 7) s = (s * 31 + b[i]) >>> 0; return s; }
  anaCode(a) { return this.d.ana && (this.d.ana.code[a >> 3] >> (a & 7) & 1); }
  anaData(a) { return this.d.ana && (this.d.ana.data[a >> 3] >> (a & 7) & 1); }
  buildWindow(w) {
    const d = this.d, page = d.map[w], base = WIN_ADDR[w], end = base + PAGE;
    const rows = [];
    if (this.mode === 'source' && S.symbols.haveLst) {
      const lst = S.symbols.lst;
      let pend = [];
      const flush = pg => { if (pg === page) for (const l of pend) rows.push(this.srcRow(l, page, base)); pend = []; };
      for (const l of lst) {
        if (l.addr < base || l.addr >= end || l.addr < 0x4000 && page >= S.romBase) continue;
        if (l.bytes.length) { flush(l.page); if (l.page === page) rows.push(this.srcRow(l, page, base)); } else pend.push(l);
      }
      return rows;
    }
    const pbase = page << PAGE_SHIFT, physOf = a => pbase | (a & (PAGE - 1));
    return layoutRows({ page, base, bytes: S.memPage(page), decodeAt: a => decodeAt(a, d.map), expand: d.expand,
      codeAt: a => P.ann.code.has(physOf(a)) || (!P.ann.data.has(physOf(a)) && this.anaCode(a)),
      dataAt: a => this.anaData(a) || P.ann.data.has(physOf(a)) });
  }
  srcRow(l, page, base) {
    const addr = l.bytes.length ? l.addr : (l.addr >= base && l.addr < base + PAGE ? l.addr : base);
    const phys = (page << PAGE_SHIFT) | (addr & (PAGE - 1));
    const r = { kind: 'src', addr, page, len: l.bytes.length, bytes: l.bytes, text: l.text, file: l.file, line: l.line, macro: l.macro, phys };
    if (l.bytes.length) { r.d = decodeAt(addr, this.d.map); r.len = r.d.len; }
    return r;
  }
  rebuild(force) {
    const d = this.d, L = this.list;
    if (!L || !this.visible) return false;
    if (this.mode === 'decompile') return this.buildDecompile(force);
    this.sizeLabelCol();
    const keys = d.map.map((p, w) => `${p}:${this.winHash(p)}:${d.ana ? d.ana.key + ':' + d.ana.version : ''}:${P.ann.rev}:${this.mode}`);
    let changed = force;
    for (let w = 0; w < 4; w++) if (keys[w] !== d.winKey[w]) { changed = true; break; }
    if (!changed) return false;
    d.winKey = keys;
    // якорь прокрутки — первая видимая строка: после перекладки (пришёл анализ, изменились пометки) окно остаётся на том же
    // адресе, иначе вставленные выше строки уводят вид (Ctrl+G на ещё не проанализированную страницу — на сотню байт)
    const r0 = this.ROW(), topIdx = Math.max(0, Math.floor(L.scrollTop / r0)), anchor = d.rows[topIdx], dTop = L.scrollTop - topIdx * r0;
    const anchorWin = anchor ? [0, 1, 2, 3].find(w => topIdx >= d.winStart[w] && topIdx < (w < 3 ? d.winStart[w + 1] : d.rows.length)) : -1;
    const rows = [];
    for (let w = 0; w < 4; w++) { d.winStart[w] = rows.length; rows.push(...this.buildWindow(w)); }
    d.rows = rows;
    this.sizeSpacers();
    if (anchorWin >= 0 && d.map[anchorWin] === anchor.page) {              // страница окна сменилась — старого адреса здесь нет
      const i = this.rowOfAddr(anchor.page, anchor.addr & (PAGE - 1));
      if (i >= d.winStart[anchorWin] && i < (anchorWin < 3 ? d.winStart[anchorWin + 1] : rows.length) && i !== topIdx) L.scrollTop = Math.max(0, i * r0 + dTop);   // та же страница в двух окнах — ищем в своём
    }
    if (d.sel) { const i = this.rowOfAddr(d.sel.page, d.sel.addr & (PAGE - 1)); d.sel = i >= 0 ? rows[i] : null; }
    if (!d.sel) d.selTargets = null;                    // выбранной строки больше нет — пунктирные цели выбора тоже
    return true;
  }
  // высота прокрутки: строки пула позиционируются абсолютно и не занимают места в потоке — высоту списка задаёт нижний распорщик,
  // равный высоте всех строк (минус строки в потоке). Вычитать высоту окна нельзя: тогда последние ~20 строк всего списка
  // (конец окна $C000) не домотать — регресс: хвост программы в начале банка, за которым только заполнение.
  // При resize пересчитывается всегда
  sizeSpacers() {
    const L = this.list;
    if (!L) return;
    let flow = 0;
    for (const e of L.querySelectorAll('.row')) if (e.style.position !== 'absolute') flow += e.offsetHeight;
    L.querySelector('.spacer.top').style.height = '0px';
    L.querySelector('.spacer.bot').style.height = Math.max(0, this.d.rows.length * this.ROW() - flow) + 'px';
  }
  rowOfAddr(page, addr) {
    const d = this.d, w = d.map.indexOf(page);
    if (w < 0) return -1;
    addr = (w << PAGE_SHIFT) | (addr & (PAGE - 1));
    const start = d.winStart[w], end = w < 3 ? d.winStart[w + 1] : d.rows.length;
    let lo = start, hi = end - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (d.rows[mid].addr <= addr) lo = mid; else hi = mid - 1; }
    if (lo >= 0 && lo < d.rows.length && d.rows[lo].addr <= addr && addr < d.rows[lo].addr + Math.max(1, d.rows[lo].len)) return lo;
    return -1;
  }

  // ---------- отрисовка ----------
  visibleRange() {
    const L = this.list, r = this.ROW();
    const first = Math.max(0, Math.floor(L.scrollTop / r) - 2), count = Math.ceil(L.clientHeight / r) + 4;
    return [first, Math.min(this.d.rows.length - 1, first + count)];
  }
  ensurePool(n) {
    while (this.d.pool.length < n) {
      const e = h('div.row', {}, h('div.cell.c-gut'), h('div.cell.c-addr'), h('div.cell.c-src'), h('div.cell.c-bytes'), h('div.cell.c-label'), h('div.cell.c-code'), h('div.cell.c-xref'), h('div.cell.c-prof'));
      e.style.position = 'absolute'; e.style.width = '100%';
      this.list.insertBefore(e, this.list.querySelector('.spacer.bot'));
      this.d.pool.push(e);
    }
  }
  render() {
    const d = this.d, L = this.list;
    if (!L || !this.visible) return;
    if (this.mode === 'decompile') return this.renderDecompile();
    if (this.mode === 'graph') return this.graph.refresh();
    if (d.decDom) { for (const e of L.querySelectorAll('.row.dec')) e.remove(); d.decDom = 0; d.decKey = ''; this.setFoot(''); }   // строки псевдокода не должны оставаться поверх листинга
    if (!d.rows.length) { for (const e of d.pool) e.style.display = 'none'; return; }
    const [first, last] = this.visibleRange();
    this.ensurePool(last - first + 1);
    const r = this.ROW();
    for (let i = 0; i < d.pool.length; i++) {
      const e = d.pool[i], idx = first + i;
      if (idx > last) { e.style.display = 'none'; continue; }
      e.style.display = ''; e.style.top = idx * r + 'px'; e.dataset.idx = idx;
      this.fillRow(e, d.rows[idx]);
    }
    this.drawArrows(first, last);
    this.drawMinimap();
  }
  drawMinimap() {
    const cv = this.mm, L = this.list, d = this.d;
    const Hh = L.clientHeight, dpr = Math.min(2, devicePixelRatio || 1), Wp = 10 * dpr;
    cv.style.height = Hh + 'px';
    if (!Hh || !d.rows.length) return;
    const Hp = Math.max(1, Math.round(Hh * dpr));
    if (cv.height !== Hp || cv.width !== Wp) { cv.height = Hp; cv.width = Wp; }
    const N = d.rows.length, key = d.winKey.join('|') + '/' + Hp;
    if (d.mmKey !== key) {
      d.mmKey = key;
      const cd = new Uint8Array(Hp), dd = new Uint8Array(Hp), sd = new Uint8Array(Hp), fd = new Uint8Array(Hp);
      for (let i = 0; i < N; i++) { const y = Math.min(Hp - 1, (i * Hp / N) | 0), k = d.rows[i].kind; if (k === 'ins' || k === 'src') cd[y] = 1; else if (k === 'str') sd[y] = 1; else if (k === 'fill') fd[y] = 1; else dd[y] = 1; }
      d.mmCode = cd; d.mmData = dd; d.mmStr = sd; d.mmFill = fd;
    }
    const g = cv.getContext('2d'), img = g.createImageData(Wp, Hp), px = img.data, ana = d.ana;
    const css = n => { const v = getComputedStyle(document.documentElement).getPropertyValue(n).trim(); const m = /#([0-9a-f]{6})/.exec(v); return m ? [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)] : [128, 128, 128]; };
    const C = { code: css('--blue'), str: css('--str'), data: css('--dim'), bp: css('--bp'), pc: css('--pc-edge') };
    for (let y = 0; y < Hp; y++) {
      let [r, gg, b] = C.data, a = 0;
      if (d.mmCode[y]) { [r, gg, b] = C.code; a = 170; } else if (d.mmStr[y]) { [r, gg, b] = C.str; a = 170; } else if (d.mmData[y]) a = 64; else if (d.mmFill[y]) a = 22;
      const row = d.rows[(y * N / Hp) | 0];
      if (a && ana && row && row.kind === 'ins' && ana.heat[row.addr]) { const t = ana.heat[row.addr] / 255; r = r + (255 - r) * t; gg = gg + (110 - gg) * t; b = b * (1 - t); a = Math.min(255, a + 60 * t); }
      for (let x = 0; x < Wp; x++) { const o = (y * Wp + x) * 4; px[o] = r; px[o + 1] = gg; px[o + 2] = b; px[o + 3] = a; }
    }
    g.putImageData(img, 0, 0);
    const yOf = idx => idx * Hp / N;
    const v0 = yOf(Math.max(0, Math.floor(L.scrollTop / this.ROW()))), v1 = yOf(Math.min(N, Math.ceil((L.scrollTop + L.clientHeight) / this.ROW())));
    g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(0, v0, Wp, Math.max(1, v1 - v0));
    g.fillStyle = `rgb(${C.bp})`;
    for (const b of S.bps) { const i = this.rowOfAddr(b.page, b.addr); if (i >= 0) g.fillRect(0, yOf(i) - dpr, Wp, 2 * dpr); }
    const ip = this.rowOfAddr(S.map[S.pc >> PAGE_SHIFT], S.pc);
    if (ip >= 0) { g.fillStyle = `rgb(${C.pc})`; g.fillRect(0, yOf(ip) - 1.5 * dpr, Wp, 3 * dpr); }
    if (d.sel) { const i = d.rows.indexOf(d.sel); if (i >= 0) { g.fillStyle = '#fff'; g.fillRect(0, yOf(i) - dpr / 2, Wp, dpr); } }
  }
  toggleFill(row) {
    const d = this.d;
    // точка разворота — логический адрес строки (окно $C000: смещение страницы 0x0123 дало бы разворот в начале банка, а не у курсора)
    if (d.expand.has(row.phys)) d.expand.delete(row.phys); else d.expand.set(row.phys, d.sel && d.sel.addr >= row.addr && d.sel.addr < row.addr + row.len ? d.sel.addr : row.addr);
    this.rebuild(true); this.render();
  }
  autoComment(row) {
    const d = row.d, c = S.regs;
    if (!d || !c) return null;
    const map = this.d.map, rd = (pg, a) => S.memAt(pg, a);
    const lbl = a => label(map[a >> PAGE_SHIFT], a, map);
    const memNote = addr => { const pg = map[addr >> PAGE_SHIFT]; const l = lbl(addr); return `= ${hex(rd(pg, addr), 2)}${l ? ' → ' + l : ''}`; };
    const parts = [];
    for (const op of d.ops) {
      if (op.k === 'mnn') parts.push(`[${hex(op.val)}] ${memNote(op.val)}`);
      else if (op.k === 'mreg' && op.text === '(hl)') { const a = c.h << 8 | c.l; parts.push(`[HL=${hex(a)}] = ${hex(rd(map[a >> PAGE_SHIFT], a), 2)}`); }
      else if (op.k === 'mreg' && op.text === '(de)') { const a = c.d << 8 | c.e; parts.push(`[DE=${hex(a)}] = ${hex(rd(map[a >> PAGE_SHIFT], a), 2)}`); }
      else if (op.k === 'mreg' && op.text === '(bc)' && d.mnem === 'ld' && op.rw) parts.push(`[BC=${hex(c.b << 8 | c.c)}]`);
      else if (op.k === 'mix') { const a = ((d.idx === 2 ? c.iy : c.ix) + op.disp) & 0xFFFF; const l = lbl(a); parts.push(`[${hex(a)}] = ${hex(rd(map[a >> PAGE_SHIFT], a), 2)}${l ? ' → ' + l : ''}`); }
    }
    if (d.mnem === 'out' && d.ops[0] && d.ops[0].text === '(c)') {
      const port = c.b << 8 | c.c, P = S.profile || {};
      if ((port & 1) === 0) parts.push(T("#{0}: рамка {1}{2}{3}", (hex(port)), (c.a & 7), (c.a & 0x10 ? ', EAR' : ''), (c.a & 8 ? ', MIC' : '')));
      else if (P.hasAy && (port & 0xC002) === 0xC000) parts.push(T("AY: выбор регистра {0}", (c.a & 15)));
      else if (P.hasAy && (port & 0xC002) === 0x8000) parts.push(`AY: ${T(AYREG[S.aySel]) || T('рег ') + S.aySel} = ${c.a}`);
      else if (S.port7ffd !== undefined && P.paging && P.paging !== 'none' && (port & 0x8002) === 0) parts.push(T("7FFD: банк {0}{1}{2}{3}", (c.a & 7), (c.a & 8 ? T(', экран 7') : ''), (c.a & 0x10 ? ', ROM1' : ''), (P.paging === 'plus3' || P.paging === '7ffd-ext1m' ? T(' (младшие биты)') : '')));
      else if (P.paging === 'plus3' && (port & 0xC002) === 0x4000) parts.push(T("7FFD (+2A/+3): банк {0}{1}{2}", (c.a & 7), (c.a & 8 ? T(', экран 7') : ''), (c.a & 0x10 ? ', ROM' : '')));
      else if (P.paging === 'scorpion' && (port & 0xC002) === 0x4000) parts.push(T("7FFD (Scorpion): банк {0}{1}{2}", (c.a & 7), (c.a & 8 ? T(', экран 7') : ''), (c.a & 0x10 ? ', ROM1' : '')));
      else if (P.has1ffd && (port & 0xF002) === 0x1000) parts.push(`1FFD: ${hex(c.a, 2)}`);
    }
    if (d.mnem === 'in' && d.ops[1] && d.ops[1].text === '(c)') { const port = c.b << 8 | c.c; if ((port & 1) === 0) parts.push(T('ULA: клавиатура/EAR')); else if ((port & 0xC002) === 0x8000) parts.push(T('AY: чтение регистра')); }
    // цель call/rst — подсказкой только если операнд показан числом (метки нет в операнде); иначе это повтор
    if (d.flow === 'call' || d.flow === 'callcc' || d.flow === 'rst' || d.flow === 'jmp') { const l = lbl(d.target); if (l && !format(d, { label: lbl }).ops.some(o => o.k === 'lbl')) parts.push(`→ ${l}`); }
    // эффекты рутины ПЗУ (js/romfx.js): что испортит вызов
    if ((d.flow === 'call' || d.flow === 'callcc' || d.flow === 'rst' || d.flow === 'jmp') && d.target !== null && d.target < 0x4000 && S.romFx) {
      const t = S.romFx.get(map[0]), fx = t && t[d.target];
      if (fx) parts.push(romFxHint(fx));
    }
    if (d.flow === 'ret') { const a = S.memAt(map[c.sp >> PAGE_SHIFT], c.sp) | S.memAt(map[(c.sp + 1) >> PAGE_SHIFT], c.sp + 1) << 8; const pg = map[a >> PAGE_SHIFT]; if (pg === row.page) { const l = lbl(a); parts.push(`→ ${hex(a)}${l ? ' ' + l : ''}`); } }
    if (d.flow === 'halt') parts.push(T('ожидание прерывания'));
    if (d.mnem === 'im') parts.push([T('вектор $38'), T('вектор $38'), T("вектор [I·256+FF] → {0}", (hex(S.memAt(map[(c.i << 8 | 0xFF) >> PAGE_SHIFT], 0xFF) | S.memAt(map[c.i << 8], 0) << 8)))][d.ops[0].val]);
    if (d.mnem === 'ei') parts.push('IFF1=1'); if (d.mnem === 'di') parts.push('IFF1=0');
    return parts.join('  ') || null;
  }
  srcComment(row) {
    if (!S.symbols.haveLst) return null;
    const l = S.symbols.srcAt.get(row.phys);
    const t = l ? l.text : (row.text || '');
    const i = t.indexOf(';');
    return i >= 0 ? t.slice(i) : null;
  }
  xrefInfo(phys) { const a = this.d.ana; if (!a) return null; return a.xrToMap.get(phys) || null; }   // карта перекрёстных ссылок — в физических адресах
  bpAt(phys) { for (const b of S.bps) if (((b.page << PAGE_SHIFT) | (b.addr & (PAGE - 1))) === phys) return b; return null; }
  wpAt(phys) { for (const w of S.wps) { const p = (w.page << PAGE_SHIFT) | (w.addr & (PAGE - 1)); if (phys >= p && phys < p + w.len) return w; } return null; }
  // содержимое строки инструкции — общее для листинга и вида «Граф»: метки слева, код с подсветкой, комментарий
  gutHtml(row) {
    const phys = row.phys, bp = this.bpAt(phys), wp = this.wpAt(phys);
    return (bp ? `<span class="bpdot ${bp.enabled === false ? 'dis' : 'on'} ${bp.temp ? 'tmp' : ''}" title="bp #${bp.id}"></span>` : '') + (wp && !bp ? `<span class="wpmark" title="watchpoint ${wp.rw} len ${wp.len}"></span>` : '') + (phys === S.pcPhys ? '<span class="pcmark">▶</span>' : '');
  }
  codeHtml(row, map = this.d.map, useAna = true) {
    const d = this.d, cd = useAna && d.ana && d.ana.cd ? d.ana.cd[row.addr] : 0;
    let code = '';
    const f = format(row.d, { label: a => label(map[a >> PAGE_SHIFT], a, map), hexStyle: settings.hexStyle });
    if (row.phys === S.pcPhys && row.d.flow === 'jcc' && row.d.cond !== 'djnz') code += condEval[row.d.cond](S.regs.f) ? '<span class="taken">✓</span>' : '<span class="nottaken">✗</span>';
    code += `<span class="${f.mnem.k}">${esc(f.mnem.s)}</span>`;
    f.ops.forEach((t, i) => {
      code += i ? '<span class="t-p">,</span> ' : ' ';
      const k = t.k === 'num' ? 't-num' : t.k === 'lbl' ? 't-lbl' : t.k === 'mem' ? 't-mem' : t.k === 'cc' ? 't-cc' : t.k === 'rel' ? 't-rel' : 't-reg';
      const target = t.addr !== undefined ? t.addr : t.to;
      const jump = row.d.flow !== 'none' && row.d.flow !== 'block' && target !== undefined && (row.d.target === target || t.addr === row.d.target);
      code += `<span class="${k}${jump ? ' jump' : ''}" ${target !== undefined ? `data-target="${target}"` : ''}${t.disp !== undefined ? `data-disp="${t.disp}"` : ''}${t.port !== undefined ? `data-port="${t.port}"` : ''}>${esc(t.s)}</span>`;
    });
    if (cd & 6 && !(cd & 1)) code += T(' <span class="badge" title="журнал код/данные: читалось/писалось как данные">данные</span>');
    return code;
  }
  cmtHtml(row, fnEntry) {
    const phys = row.phys;
    let cmt = '';
    const uc = P.ann.comments.get(phys);
    if (uc) cmt = `<span class="cmt-u">${esc('; ' + uc)}</span>`;
    else if (this.aiCmt.has(phys)) cmt = T("<span class=\"cmt-ai\"><span class=\"tag\">ИИ</span>{0}</span>", (esc('; ' + this.aiCmt.get(phys))));
    else { const sc = this.srcComment(row); if (sc) cmt = `<span class="cmt-s">${esc(sc)}</span>`; }
    if (!cmt && settings.showAuto && row.kind === 'ins') { const a = this.autoComment(row); if (a) cmt = `<span class="cmt-a">${esc('; ' + a)}</span>`; }
    if (row.kind === 'fill' && !cmt) cmt = T("<span class=\"cmt-a\">; заполнение {0} байт — двойной щелчок разворачивает</span>", (row.len));
    if (fnEntry && row.kind === 'ins' && fnEntry.title && !uc) cmt += ` <span class="cmt-ai">— ${esc(fnEntry.title)}</span>`;
    return cmt;
  }
  fillRow(e, row) {
    const d = this.d, phys = row.phys, pc = phys === S.pcPhys;
    let hl = false;
    if (d.selTargets && d.sel !== row && row.kind === 'ins') {
      if (row.d.target !== null && d.selTargets.has(row.d.target)) hl = true;
      else for (const o of row.d.ops) if (o.k === 'mnn' && d.selTargets.has(o.val)) { hl = true; break; }
    }
    const fnEntry = P.ann.fnInfo(phys);
    e.className = 'row ' + row.kind + (row.unk ? ' unk' : '') + (d.sel === row ? ' sel' : '') + (pc ? ' pc' : '') + (this.bpAt(phys) ? ' bp' : '') + (hl ? ' hl' : '') + (fnEntry && row.kind === 'ins' ? ' fn-hdr' : '');
    const cells = e.children, bp = this.bpAt(phys), wp = this.wpAt(phys), cd = d.ana && d.ana.cd ? d.ana.cd[row.addr] : 0;
    cells[0].innerHTML = this.gutHtml(row);
    const curMap = S.map[row.addr >> PAGE_SHIFT];
    cells[1].innerHTML = `<span class="pg">${pageShort(row.page)}:</span>${(row.addr & 0xFFFF).toString(16).padStart(4, '0')}${curMap !== row.page ? T('<span class="pg" title="банк не отображён в машине">°</span>') : ''}`;
    const src = settings.showSrcLine && S.symbols.srcAt.get(phys);
    cells[2].textContent = src ? (src.macro ? '+' : '') + src.line : '';
    let bytes = '';
    const base = row.page * PAGE;
    if (settings.showBytes) {
      if (row.kind === 'fill') bytes = `<span>${hex(row.val, 2).slice(1)}</span>`;
      else if (row.kind === 'data' || row.kind === 'str') { for (let i = 0; i < row.len; i++) bytes += this.bhex(S.memAt(row.page, row.addr + i), phys + i, row.addr + i); }
      else if (row.d) { const il = immLen(row.d); for (let i = 0; i < row.d.len; i++) { const isOp = i < row.d.len - il; bytes += `<span class="${row.d.waste && i === 0 ? 'waste' : isOp ? 'op' : ''} ${S.wr && (S.wr[(phys + i) >> 3] >> ((phys + i) & 7) & 1) ? 'smc' : ''}">${hex(S.memAt(row.page, row.addr + i), 2).slice(1)}</span>`; } }
    }
    cells[3].innerHTML = bytes;
    let code = '';
    if (row.kind === 'src') code = `<span class="src">${highlightAsm(row.text)}</span>`;
    else if (row.kind === 'str') code = `<span class="t-mnu">db</span> <span class="t-str">'${esc(row.text)}'</span>`;
    else if (row.kind === 'fill') code = `<span class="t-mnu">db</span> <span class="t-num">${hex(row.val, 2)}</span><span class="t-p"> × </span><span class="t-num">${row.len}</span>`;
    else if (row.kind === 'data') {
      let asc = '', bs = [];
      for (let i = 0; i < row.len; i++) { const v = S.memAt(row.page, row.addr + i); bs.push(`<span class="t-num">${hex(v, 2)}</span>`); asc += v >= 32 && v < 127 ? String.fromCharCode(v) : '.'; }
      code = `<span class="t-mnu">db</span> ` + bs.join('<span class="t-p">,</span> ') + `   <span class="t-str">'${esc(asc)}'</span>`;
    } else {
      code = this.codeHtml(row);
    }
    const cmt = this.cmtHtml(row, fnEntry);
    // метка — отдельная колонка: инструкция всегда начинается на одном и том же месте; если колонка выключена — перед инструкцией
    const lbl = row.kind !== 'src' ? label(row.page, row.addr, d.map) : '';
    if (lbl && !settings.showLabels) code = `<span class="lbl" data-phys="${phys}">${esc(lbl)}:</span> ` + code;
    cells[4].innerHTML = lbl && settings.showLabels ? `<span class="lbl" data-phys="${phys}" title="${esc(lbl)}">${esc(lbl)}</span>` : '';
    cells[5].innerHTML = `<span class="code-part" style="white-space:pre">${code}</span><span class="c-cmt">${cmt}</span>`;
    cells[5].style.display = 'flex';
    let xr = '';
    if (settings.showXrefs && row.kind !== 'src') {
      const x = this.xrefInfo(phys);
      if (x) { let calls = 0, jmps = 0, refs = 0; for (let i = 1; i < x.length; i += 2) { if (x[i] === 1) calls++; else if (x[i] === 2 || x[i] === 3) jmps++; else refs++; }
        if (calls) xr += `<span class="call" data-xr="${phys}">↤${calls}</span>`; if (jmps) xr += `<span class="jmp" data-xr="${phys}">↗${jmps}</span>`; if (refs) xr += `<span class="ref" data-xr="${phys}">•${refs}</span>`; }
    }
    cells[6].innerHTML = xr;
    let prof = '';
    const heat = d.ana ? d.ana.heat[row.addr] : 0, hits = d.ana ? d.ana.hits[row.addr] : 0;
    if (settings.showProfile && hits) { prof = `${hits >= 65535 ? '64k+' : hits}<span class="bar"><i style="width:${Math.min(100, heat / 2.55)}%"></i></span>`; e.style.setProperty('--heat', Math.min(100, heat / 2.55) + '%'); e.classList.add('heat'); }
    else { e.style.removeProperty('--heat'); e.classList.remove('heat'); }
    cells[7].innerHTML = prof;
    // пустые ячейки XREFS/HEAT строка отдаёт под комментарий: данные остаются в своих колонках, а текст не обрезается раньше времени
    const cls = this.list.classList;
    cells[5].style.marginRight = -((settings.showXrefs && !cls.contains('no-xref') && !xr ? d.wXref : 0) + (settings.showProfile && !cls.contains('no-prof') && !prof ? d.wProf : 0)) + 'px';
  }
  // ширина колонки меток — по самой длинной известной метке (в узком окне ограничена сильнее), чтобы не тратить место впустую
  // ширина — по самому длинному имени, которое может встать в колонку: метки пользователя, имена функций (в том числе
  // предложенные ИИ — показываются и до принятия), символы .sym, метки ПЗУ, автометки. Ширину текста меряем, а не считаем
  // по 0,6em на символ; раньше предложенные ИИ имена не учитывались и обрезались («INIT_GAME_LOOP…»)
  sizeLabelCol() {
    const L = this.list; if (!L) return;
    const cap = L.clientWidth >= 900 ? 24 : 14;                     // 24 — наибольшая длина имени от ИИ
    let name = '';
    const take = n => { if (typeof n === 'string' && n.length > name.length) name = n; };
    for (const [, n] of P.ann.labels) take(n);
    for (const f of P.ann.functions.values()) take(f.name);
    for (const s of S.symbols.list) take(s.name);
    for (const labels of S.symbols.rom.values()) for (const n of Object.values(labels || {})) take(n);
    for (const n of S.autoLabels.values()) take(n);
    name = (name || 'sub_0000').slice(0, cap);
    const cs = getComputedStyle(L);
    const cx = labelCtx || (labelCtx = document.createElement('canvas').getContext('2d'));   // меряем ширину имени настоящим шрифтом списка
    cx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const w = Math.max(56, Math.ceil(cx.measureText(name).width + 16)) + 'px';
    L.style.setProperty('--w-label', w); this.head.style.setProperty('--w-label', w);
    this.d.wXref = parseFloat(cs.getPropertyValue('--w-xref')) || 56; this.d.wProf = parseFloat(cs.getPropertyValue('--w-prof')) || 92;
  }
  bhex(v, phys, addr) { return `<span class="${(S.wr && (S.wr[phys >> 3] >> (phys & 7) & 1)) ? 'smc' : ''}">${hex(v, 2).slice(1)}</span>`; }
  // стрелки переходов в поле слева от адресов — как в IDA: безусловный переход — сплошная линия, условный — пунктир,
  // наконечник стоит у строки-цели; короткие переходы идут ближе к коду, длинные — дальше (вложенные полосы не пересекаются),
  // цель за экраном — линия уходит за край с наконечником вверх или вниз
  drawArrows(first, last) {
    const d = this.d, svg = this.arrows, r = this.ROW(), W = ARROW_W, items = [], L = this.list;
    const vTop = Math.ceil(L.scrollTop / r), vBot = Math.floor((L.scrollTop + L.clientHeight) / r) - 1;      // видимые строки; first/last — с запасом в две строки
    for (let i = first; i <= last && i < d.rows.length; i++) {
      const row = d.rows[i];
      if (row.kind !== 'ins' || !row.d || row.d.target === null || row.d.indirect) continue;
      if (row.d.flow !== 'jmp' && row.d.flow !== 'jcc') continue;
      const j = this.rowOfAddr(d.map[row.d.target >> PAGE_SHIFT], row.d.target);
      if (j < 0 || j === i) continue;
      const cond = row.d.flow === 'jcc', taken = row.phys === S.pcPhys && cond && row.d.cond !== 'djnz' && S.regs ? condEval[row.d.cond](S.regs.f) : null;   // djnz в таблице условий нет (как в строке листинга)
      const on = j >= vTop && j <= vBot;                           // цель за краем окна — линия уходит до края экрана
      items.push({ from: i, j, cond, taken, ...(on ? { to: j } : { to: j < i ? vTop : vBot + 1, edge: j < i ? -1 : 1 }) });
    }
    items.sort((a, b) => Math.abs(a.to - a.from) - Math.abs(b.to - b.from));
    const lanes = [];
    for (const it of items) {                                     // первая свободная полоса: короче — ближе к коду
      const lo = Math.min(it.from, it.to), hi = Math.max(it.from, it.to);
      let lane = 0;
      while (lanes.some(l => l.lane === lane && !(hi < l.lo || lo > l.hi))) lane++;
      lanes.push({ lane, lo, hi });
      it.lane = lane;
    }
    const nl = items.length ? Math.max(...items.map(it => it.lane)) + 1 : 0, pitch = nl > 1 ? Math.min(6, (ARROW_W - 9) / (nl - 1)) : 6;
    const x0 = W - 0.5, cr = 4, ah = 7, hh = 3.4, H = (last - first + 1) * r, cy = idx => (idx - first) * r + r / 2;
    let html = '';
    for (const it of items) {
      const xl = Math.round(x0 - 5 - it.lane * pitch) + 0.5, y1 = cy(it.from);
      let ln, hd;
      if (!it.edge) {
        const y2 = cy(it.to), s = y2 > y1 ? 1 : -1, c = Math.min(cr, Math.abs(y2 - y1) / 2);
        ln = `M${x0} ${y1}L${xl + c} ${y1}Q${xl} ${y1} ${xl} ${y1 + s * c}L${xl} ${y2 - s * c}Q${xl} ${y2} ${xl + c} ${y2}L${x0 - ah + 1} ${y2}`;
        hd = `M${x0} ${y2}L${x0 - ah} ${y2 - hh}L${x0 - ah} ${y2 + hh}Z`;
      } else {
        const s = it.edge, ye = s < 0 ? (vTop - first) * r + 0.5 : (vBot + 1 - first) * r - 0.5;      // наконечник на краю окна, а не невидимого запаса

        ln = `M${x0} ${y1}L${xl + cr} ${y1}Q${xl} ${y1} ${xl} ${y1 + s * cr}L${xl} ${ye - s * (ah - 1)}`;
        hd = `M${xl} ${ye}L${xl - hh} ${ye - s * ah}L${xl + hh} ${ye - s * ah}Z`;
      }
      html += `<g class="${it.cond ? 'jcc' : 'jmp'}${it.taken === null ? '' : it.taken ? ' taken' : ' nottaken'}" data-from="${it.from}" data-to="${it.j}"><path class="ln" d="${ln}"/><path class="hd" d="${hd}"/></g>`;
    }
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.style.display = '';                                      // скрыт в режиме псевдокода
    svg.style.width = W + 'px';
    svg.style.height = H + 'px'; svg.style.top = first * r + 'px';
    svg.innerHTML = html;
    const keep = this.arrHl; this.arrHl = -1; this.hlArrows(keep);
  }
  // подсветка стрелок строки под курсором — уходящих из неё и приходящих в неё
  hlArrows(idx) {
    if (idx === this.arrHl) return;
    this.arrHl = idx;
    for (const g of this.arrows.children) g.classList.toggle('hl', +g.dataset.from === idx || +g.dataset.to === idx);
  }

  // ---------- навигация ----------
  gotoAddr(page, addr, opts = {}) {
    const d = this.d;
    // явный переход из другого окна: спрятанное вкладкой докера окно показываем, только если ни один дизасемблер не виден
    // (иначе выбор не виден, а строк в нём ещё нет), плавающее — поднимаем; слежение за PC (без show) вкладки не перехватывает
    if (opts.show) {
      const shown = [...WM.views.values()].some(v => v !== this && v.alive && v.type === this.type && v.visible);
      if (!this.visible && this.pane && !shown) WM.activate(this); else if (this.fwin) WM.focus(this);
    }
    if (this.mode === 'decompile') this.setMode('disasm');
    if (this.mode === 'graph') {                                 // страница может и не быть в окнах — граф показывает её сам
      const phys = (page << PAGE_SHIFT) | (addr & (PAGE - 1));
      this.graph.go(phys, { scroll: true });
      if (opts.nav !== false) { d.nav = d.nav.slice(0, d.navIdx + 1); d.nav.push({ page, addr }); d.navIdx = d.nav.length - 1; }
      return true;
    }
    if (!this.visible) { this.pendingSel = [page, addr]; return false; }   // окно спрятано за вкладкой — список не размечается, строки устарели: перейдём при показе
    let w = d.map.indexOf(page);
    if (w < 0) { if (page >= S.romBase) { d.map[0] = page; w = 0; } else { d.map[3] = page; w = 3; } d.pin[w] = true; this.winKeyReset(); this.updateChips(); this.requestAna(); }
    this.rebuild(true);
    let idx = this.rowOfAddr(page, addr);
    const hitRow = idx >= 0 ? d.rows[idx] : null;
    if (hitRow && hitRow.kind === 'fill' && (addr & (PAGE - 1)) !== (hitRow.addr & (PAGE - 1))) {   // адрес внутри свёрнутого заполнения (пустой банк после перезагрузки страницы):
      d.expand.set(hitRow.phys, addr);                                                              // развернуть вокруг него — иначе строка та же и переход незаметен
      this.rebuild(true);
      idx = this.rowOfAddr(page, addr);
    }
    if (idx < 0) { if (!this.visible) this.pendingSel = [page, addr]; return false; }   // спрятанное окно без строк: выберем при показе
    this.select(d.rows[idx], { center: opts.center !== false });
    if (opts.nav !== false) { d.nav = d.nav.slice(0, d.navIdx + 1); d.nav.push({ page, addr }); d.navIdx = d.nav.length - 1; }
    return true;
  }
  gotoLogical(addr, opts) { return this.gotoAddr(this.d.map[addr >> PAGE_SHIFT], addr, opts); }
  // переход из глобальной строки: «$8000», «2:$9500», «имя», «R0:$0d6b»
  gotoQuery(q) {
    const r = resolveAddr(q, this.d.map);
    if (!r) { toast(T('не найдено: ') + q, 'err'); return false; }
    return this.gotoAddr(r.page, r.addr);
  }
  navGo(dir) { const d = this.d; if (!d.nav.length) return; const i = clamp(d.navIdx + dir, 0, d.nav.length - 1); if (i === d.navIdx) return; d.navIdx = i; this.gotoAddr(d.nav[i].page, d.nav[i].addr, { nav: false }); }
  // выделенная строка и адреса её целей — для подсветки строк с тем же переходом/обращением (изменяется везде, где меняется выделение)
  setSel(row) {
    const d = this.d, t = new Set();
    d.sel = row; d.selPhys = row ? row.phys : 0;
    if (row && row.page !== undefined && row.addr !== undefined) this.params.sel = [row.page, row.addr];   // позиция окна — в params (WM.spec/save)
    if (row && row.kind === 'ins' && row.d) {
      if (row.d.target !== null) t.add(row.d.target);
      for (const o of row.d.ops) if (o.k === 'mnn') t.add(o.val);
    }
    d.selTargets = t.size ? t : null;
  }
  select(row, opts = {}) {
    const d = this.d;
    this.setSel(row);
    if (opts.center && row) { const idx = d.rows.indexOf(row); this.list.scrollTop = Math.max(0, (idx - Math.floor(this.list.clientHeight / this.ROW() / 3)) * this.ROW()); }
    this.render();
    if (this.mode === 'graph') WM.tickTitles();                 // в графе строки листинга не перерисовываются — подпись вкладки обновим сами
    if (this.goto && document.activeElement !== this.goto.input) this.goto.input.value = this.subtitle;
  }
  syncMap() {
    const d = this.d; let changed = false;
    for (let w = 0; w < 4; w++) if (!d.pin[w] && d.map[w] !== S.map[w]) { d.map[w] = S.map[w]; changed = true; }
    if (changed) { this.winKeyReset(); this.updateChips(); this.requestAna(); }
    return changed;
  }
  followPc(force, quiet = false) {                    // quiet — без вспышки (открытие окна)
    const d = this.d, moved = S.pcPhys !== d.lastPcPhys;
    d.lastPcPhys = S.pcPhys;
    if (!force && (!this.params.followPc || !moved)) { this.syncMap(); return; }
    if (!S.regs) return;
    this.syncMap();
    if (this.mode === 'graph') { this.graph.go(S.pcPhys, { follow: true }); return; }
    if (this.mode !== 'disasm' && this.mode !== 'source') return;
    const page = S.map[S.pc >> PAGE_SHIFT];
    let w = d.map.indexOf(page);
    if (w < 0) { w = S.pc >> PAGE_SHIFT; d.map[w] = page; d.pin[w] = false; this.winKeyReset(); this.updateChips(); this.requestAna(); }
    this.rebuild();
    const idx = this.rowOfAddr(page, S.pc);
    if (idx < 0) return;
    const L = this.list, r = this.ROW(), top = L.scrollTop / r, cnt = L.clientHeight / r;
    // машина шла свободно и остановилась (брейкпоинт, пауза, вотчпоинт) или про PC попросили (кнопка PC): строка PC всегда
    // встаёт на одну и ту же строку — на трети сверху — и вспыхивает, её не ищут глазами. Пошаговое исполнение листинг
    // не дёргает: он стоит, пока PC не подойдёт к краю (две строки сверху, три снизу)
    const settle = !S.running && (force || d.freeRun);
    if (!S.running) d.freeRun = false;
    if (settle || idx < top + 2 || idx > top + cnt - 3) L.scrollTop = Math.max(0, (idx - Math.floor(cnt / 3)) * r);
    if (!S.running || !d.sel) { this.setSel(d.rows[idx]); d.selPhys = S.pcPhys; }
    if (settle && !quiet) this.flashPc();
    WM.tickTitles();
  }
  flashPc() {
    const L = this.list;
    if (!L) return;
    L.classList.remove('pc-flash');
    void L.offsetWidth;                                     // перезапуск анимации, если вспышка ещё шла
    L.classList.add('pc-flash');
    clearTimeout(this.flashT);
    this.flashT = setTimeout(() => L.classList.remove('pc-flash'), 900);
  }

  // ---------- брейкпоинты, метки, комментарии ----------
  toggleBp(phys) {
    const b = S.bps.find(b => ((b.page << PAGE_SHIFT) | (b.addr & (PAGE - 1))) === phys && !b.temp);
    if (b) send('bp', { op: 'del', id: b.id }); else send('bp', { op: 'add', page: phys >> PAGE_SHIFT, addr: phys & (PAGE - 1) });
  }
  rowEl(row) { const idx = this.d.rows.indexOf(row); return this.d.pool.find(e => +e.dataset.idx === idx && e.style.display !== 'none') || null; }
  editComment(row) {
    const phys = row.phys, d = this.d;
    if (this.mode === 'graph') return prompt2(T('Комментарий для ') + physName(phys), P.ann.comments.get(phys) || '', v => { try { P.ann.setComment(phys, v); annChanged(); } catch (e) { toast(e.message, 'err'); } }, T('текст комментария'));
    const inp = h('input.edit', { value: P.ann.comments.get(phys) || '', placeholder: T('комментарий') });
    const anchor = this.rowEl(row)?.querySelector('.c-cmt');
    const left = anchor ? anchor.offsetLeft + 8 : 200;
    inp.style.cssText = `left:${left}px;top:${d.rows.indexOf(row) * this.ROW() + 1}px;width:${Math.max(160, Math.min(420, this.list.clientWidth - left - 20))}px`;
    this.list.append(inp); inp.focus({ preventScroll: true });
    let done = false;
    const fin = save => { if (done) return; done = true; if (save) { try { P.ann.setComment(phys, inp.value); annChanged(); } catch (e) { toast(e.message, 'err'); } } inp.remove(); this.render(); };
    inp.onkeydown = e => { if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); e.stopPropagation(); };
    inp.onblur = () => fin(true);
  }
  editLabel(row) {
    const phys = row.phys;
    prompt2(T("Метка для {0}", (physName(phys))), labelPhys(phys) || '', v => {
      try { if (v.trim()) P.ann.setLabel(phys, v.trim()); else P.ann.removeLabel(phys); annChanged(); this.winKeyReset(); this.rebuild(true); this.render(); } catch (e) { toast(e.message, 'err'); }
    }, T('имя (A-Z, 0-9, _, ., @, $)'));
  }
  editBytes(row) {
    if (this.mode === 'graph') return prompt2(T('Байты для ') + physName(row.phys), '', v => {
      const bytes = v.trim().split(/[\s,]+/).filter(Boolean).map(x => parseInt(x, 16));
      if (bytes.length && bytes.every(b => b >= 0 && b <= 255)) send('poke', { page: row.page, addr: row.addr & (PAGE - 1), bytes }); else toast(T('нужны байты hex'), 'err');
    }, T('байты hex'));
    const init = Array.from({ length: row.len }, (_, i) => hex(S.memAt(row.page, row.addr + i), 2).slice(1)).join(' ');
    const inp = h('input.edit', { value: init, placeholder: T('байты hex') });
    const anchor = this.rowEl(row)?.querySelector('.c-bytes');
    inp.style.cssText = `left:${anchor ? anchor.offsetLeft : 140}px;top:${this.d.rows.indexOf(row) * this.ROW() + 1}px;width:120px`;
    this.list.append(inp); inp.focus({ preventScroll: true }); inp.select();
    let done = false;
    const fin = save => { if (done) return; done = true; if (save) { const bytes = inp.value.trim().split(/[\s,]+/).filter(Boolean).map(x => parseInt(x, 16)); if (bytes.length && bytes.every(b => b >= 0 && b <= 255)) send('poke', { page: row.page, addr: row.addr & (PAGE - 1), bytes }); else if (bytes.length) toast(T('нужны байты hex'), 'err'); } inp.remove(); this.render(); };
    inp.onkeydown = e => { if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); e.stopPropagation(); };
    inp.onblur = () => fin(false);
  }
  assembleHere(row) {
    prompt2(T("Ассемблировать в {0}", (physName(row.phys))), '', v => {
      try {
        const resolve = name => { const s = S.symbols.resolve(name); if (s) return s.value; const r = resolveAddr(name, this.d.map); return r ? r.addr : undefined; };
        const bytes = assemble(v, row.addr, resolve);
        if (!bytes.length) return;
        const old = decodeAt(row.addr, this.d.map).len;
        if (bytes.length > old && !confirm(T("Инструкция длиннее ({0} байт вместо {1}) — перезаписать следующие байты?", (bytes.length), (old)))) return;
        send('poke', { page: row.page, addr: row.addr & (PAGE - 1), bytes: Array.from(bytes) });
        toast(T("ассемблировано: {0}", (Array.from(bytes).map(b => hex(b, 2)).join(' '))));
      } catch (e) { toast(T('ошибка ассемблера: ') + e.message, 'err'); }
    }, 'ld a,(hl)   jp nz,$8000   db 1,2   dw label');
  }
  mark(row, kind) {
    const phys = row.phys;
    if (kind === 'code') P.ann.markCode(phys); else if (kind === 'data') P.ann.markData(phys); else P.ann.unmark(phys);
    annChanged(); this.winKeyReset(); this.rebuild(true); this.render();
  }
  reanalyze() { scheduleAnalysis(); this.requestAna(); }
  requestAna() {
    if (this._anaBusy) { this._anaAgain = true; return; }
    this._anaBusy = true;
    requestAnalysis(this.d.map).then(r => { if (r && r.key === this.d.map.join(',')) { this.d.ana = r; this.winKeyReset(); this.rebuild(true); this.render(); } }).catch(() => {}).finally(() => { this._anaBusy = false; if (this._anaAgain) { this._anaAgain = false; this.requestAna(); } });
  }

  // ---------- тултипы ----------
  targetPage(row, target) { return this.d.map[target >> PAGE_SHIFT]; }
  previewDisasm(page, addr, n = 6) {
    let out = '', a = addr, cnt = 0;
    while (cnt < n && a < 0x10000) { const d = decodeAt(a, this.d.map); const f = format(d, { label: x => label(page, x, this.d.map), hexStyle: settings.hexStyle }); out += `${(a & 0xFFFF).toString(16).padStart(4, '0')}  <span class="${f.mnem.k}">${esc(f.mnem.s)}</span> ${f.ops.map(t => `<span class="${t.k === 'lbl' ? 't-lbl' : t.k === 'num' || t.k === 'rel' ? 't-num' : t.k === 'reg' ? 't-reg' : 'dim'}">${esc(t.s)}</span>`).join('<span class="dim">,</span> ')}\n`; a += d.len; cnt++; }
    return out;
  }
  rowFromEvent(e) { const gl = e.target.closest('.gl'); if (gl) return this.graph.rowOf(+gl.dataset.phys); const el = e.target.closest('.row'); if (!el) return null; return this.d.rows[+el.dataset.idx] || null; }
  handleHover(e) {
    const row = this.rowFromEvent(e), el = e.target.closest('.row');
    if (!row) { hideTip(); this.hlArrows(-1); return; }
    if (el) this.hlArrows(+el.dataset.idx);
    const t = e.target, d = this.d;
    const cm = t.closest('.c-cmt');                                       // комментарий, не влезший в колонку кода, — целиком в подсказке
    if (cm && cm.scrollWidth > cm.clientWidth + 1) {               // целиком; ярлык «ИИ» из текста убираем — в подсказке не нужен
      const c2 = cm.cloneNode(true); c2.querySelectorAll('.tag').forEach(x => x.remove());
      showTip(T("<div class=\"h\">комментарий</div>{0}", (esc(c2.textContent.replace(/^;\s*/, '')))), e.clientX, e.clientY); return;
    }
    const addrEl = t.closest('[data-target]');
    if (addrEl) {
      const target = +addrEl.dataset.target, page = this.targetPage(row, target), lbl = label(page, target, d.map);
      showTip(`<div class="h">${pageName(page)}:${hex(target)}${lbl ? ' · ' + esc(lbl) : ''}</div>${this.previewDisasm(page, target)}`, e.clientX, e.clientY);
      return;
    }
    if (t.classList.contains('bpdot')) { const b = this.bpAt(row.phys); if (b) showTip(T("<div class=\"h\">breakpoint #{0}{1}</div>{2}срабатываний: {3}{4}", (b.id), (b.temp ? T(' (временный)') : ''), (b.cond ? T('условие: ') + esc(b.cond) + '\n' : ''), (b.hits || 0), (b.ignore ? T(', пропущено: ') + b.ignore : '')), e.clientX, e.clientY); return; }
    if (t.dataset.xr) { this.showXrefTip(+t.dataset.xr, e); return; }
    if (t.classList.contains('lbl') || t.classList.contains('t-lbl')) {
      const phys = row.phys, src = S.symbols.srcAt.get(phys), fi = P.ann.fnInfo(phys);
      const syms = S.symbols.list.filter(s => s.value === (d.map[row.addr >> PAGE_SHIFT] === row.page ? row.addr & 0xFFFF : (row.addr & 0xFFFF) | 0x8000) && s.name === t.textContent.replace(/:$/, '')).map(s => `\n${esc(s.name)} = ${hex(s.value)}${s.pages ? T(' банк ') + s.pages.join(',') : ''}`).join('');
      showTip(`<div class="h">${esc(t.textContent.replace(/:$/, ''))}</div>${physName(phys)}${src ? `\n${esc(src.file)}:${src.line}` : ''}${syms}${fi ? `\n${fi.source === 'ai' ? T('имя предложено ИИ') + (fi.accepted ? T(' (принято)') : T(' (не принято)')) : T('функция')}${fi.title ? ': ' + esc(fi.title) : ''}` : ''}`, e.clientX, e.clientY);
      return;
    }
    if (t.closest('.c-prof') && d.ana && d.ana.hits[row.addr]) { showTip(T("<div class=\"h\">профайлер</div>выполнений: {0}{1}\nтепло: {2}", (d.ana.hits[row.addr]), (d.ana.hits[row.addr] >= 65535 ? '+' : ''), (d.ana.heat[row.addr])), e.clientX, e.clientY); return; }
    hideTip();
  }
  showXrefTip(phys, e) {
    const x = this.xrefInfo(phys);
    if (!x) return;
    const map = this.d.map;
    let out = `<div class="h">xrefs → ${physName(phys)}</div>`;
    const froms = [];
    for (let i = 0; i < x.length; i += 2) froms.push({ from: x[i], kind: x[i + 1] });
    froms.sort((a, b) => a.from - b.from);
    for (const f of froms.slice(0, 40)) {
      // источник — физический адрес; банка может не быть в окнах — тогда строку не показать
      const pg = f.from >> PAGE_SHIFT, w = map.indexOf(pg);
      if (w < 0) continue;
      const a = (w << PAGE_SHIFT) | (f.from & (PAGE - 1));
      const dd = decodeAt(a, map), f2 = format(dd, { label: xx => label(map[xx >> PAGE_SHIFT], xx, map), hexStyle: settings.hexStyle });
      out += `${['', 'call', 'jmp', 'jcc', '→', 'read', 'write'][f.kind] || '→'}  ${pageShort(pg)}:${hex(f.from & (PAGE - 1))}  ${esc(f2.mnem.s)} ${esc(f2.ops.map(t => t.s).join(', '))}\n`;
    }
    if (froms.length > 40) out += T("… ещё {0}", (froms.length - 40));
    showTip(out, e.clientX, e.clientY);
  }

  // ---------- контекстное меню ----------
  menu() {
    const d = this.d;
    return [
      { label: T('Следовать за PC'), check: this.params.followPc, on: () => this.setFollow(!this.params.followPc) },
      { label: T('Банки как в машине'), on: () => this.syncToMachine() },
      { label: T('Пересчитать анализ'), on: () => this.reanalyze() },
      { label: T('Экспорт банка (.asm)…'), on: () => this.exportBank() },
    ];
  }
  syncToMachine() { const d = this.d; d.pin.fill(false); d.map = [...S.map]; this.winKeyReset(); this.updateChips(); this.requestAna(); this.rebuild(true); this.render(); if (this.params.followPc) this.followPc(true); }
  exportBank() {
    const p = this.d.sel ? this.d.sel.page : S.page;
    emit('export-asm', { pages: [p] });
  }
  ctxMenu(row, e) {
    this.select(row);
    const phys = row.phys, page = row.page, addr = row.addr & 0xFFFF;
    const bp = this.bpAt(phys) && !this.bpAt(phys).temp;
    const tgt = row.d && row.d.target !== null && !row.d.indirect ? { page: this.targetPage(row, row.d.target), addr: row.d.target } : null;
    const f = P.ann.fnInfo(phys);
    showMenu([
      { label: bp ? T('Убрать брейкпоинт') : T('Брейкпоинт'), key: 'F9', on: () => this.toggleBp(phys) },
      { label: T('Условный брейкпоинт…'), on: () => emit('bp-edit', phys) },
      { label: T('Запуск до сюда'), key: '⇧F10', on: () => send('runto', { page, addr }) },
      { label: T('Остановиться на строке развертки…'), on: () => emit('raster-bp') },
      { label: T('Установить PC = $') + addr.toString(16), on: () => send('setreg', { name: 'pc', value: addr }) },
      { label: T('Шаг назад'), key: 'Ctrl+B', on: () => send('step', { kind: 'back' }) },
      { sep: true },
      row.kind === 'fill' && { label: this.d.expand.has(phys) ? T('Свёрнуть заполнение') : T('Развернуть заполнение'), key: 'Enter', on: () => this.toggleFill(row) },
      tgt && { label: T('Перейти к $') + tgt.addr.toString(16), key: 'Enter', on: () => this.gotoAddr(tgt.page, tgt.addr) },
      { label: T('Следовать за переходом (открыть)'), on: () => this.followJump(row) },
      { label: T('Назад'), key: 'Alt+←', on: () => this.navGo(-1) },
      { sep: true },
      { label: T('Метка…'), key: ':', on: () => this.editLabel(row) },
      { label: T('Комментарий…'), key: ';', on: () => this.editComment(row) },
      { label: T('Правка байтов…'), key: 'Ctrl+E', on: () => this.editBytes(row) },
      { label: T('Ассемблировать здесь…'), key: 'A', on: () => this.assembleHere(row) },
      { sep: true },
      { label: T('Считать кодом'), key: 'C', on: () => this.mark(row, 'code') },
      { label: T('Считать данными'), key: 'D', on: () => this.mark(row, 'data') },
      { label: T('Сбросить тип'), key: 'U', on: () => this.mark(row, 'undef') },
      { sep: true },
      { label: T('ИИ: что делает эта функция'), key: 'Ctrl+I', on: () => emit('ai-analyze', phys) },
      { label: T('Функция: открыть в окне «Функции»'), on: () => emit('functions-show', phys) },
      { label: T('Декомпилировать (псевдокод)'), on: () => this.decompileAt(phys) },
      { sep: true },
      { label: T('Копировать адрес'), on: () => navigator.clipboard.writeText(`$${addr.toString(16)}`) },
      { label: T('Копировать «банк:адрес»'), on: () => navigator.clipboard.writeText(physName(phys)) },
      { label: T('Копировать байты'), on: () => navigator.clipboard.writeText(Array.from({ length: row.len }, (_, i) => hex(S.memAt(page, addr + i), 2)).join(' ')) },
      { label: T('Копировать инструкцию'), on: () => navigator.clipboard.writeText(row.kind === 'ins' ? disText(row.d, { label: x => label(page, x, this.d.map), hexStyle: settings.hexStyle }) : '') },
      { label: T('Вотчпоинт: запись'), on: () => send('wp', { op: 'add', page, addr, len: row.len, rw: 'w' }) },
      { label: T('Вотчпоинт: чтение'), on: () => send('wp', { op: 'add', page, addr, len: row.len, rw: 'r' }) },
    ], e.clientX, e.clientY);
  }
  followJump(row) {
    const d = row.d;
    if (!d) return;
    if (d.flow === 'jmp' || d.flow === 'jcc' || d.flow === 'call' || d.flow === 'callcc' || d.flow === 'rst') { if (d.target !== null && !d.indirect) return this.gotoAddr(this.targetPage(row, d.target), d.target); }
    const c = S.regs;
    if (c && d.indirect) { const v = d.ops[0].text === '(hl)' ? c.h << 8 | c.l : d.ops[0].text === '(ix)' ? c.ix : c.iy; return this.gotoAddr(this.d.map[v >> PAGE_SHIFT], v); }
    for (const op of d.ops) if (op.k === 'mnn') return this.gotoAddr(this.d.map[op.val >> PAGE_SHIFT], op.val);
    if (c) for (const op of d.ops) if (op.k === 'mix') { const v = ((d.idx === 2 ? c.iy : c.ix) + op.disp) & 0xFFFF; return this.gotoAddr(this.d.map[v >> PAGE_SHIFT], v); }
  }

  // ---------- режимы / панели ----------
  buildChips() {
    if (!this.chips) return;
    if (this.goto && document.activeElement === this.goto.input) { this.chipsStale = true; return; }   // в поле адреса идёт набор: панель соберётся заново, когда оно потеряет фокус
    const d = this.d, bar = this.chips;
    bar.innerHTML = '';
    const modes = [['disasm', T('Асм')], ['source', T('Исходник')], ['graph', T('Граф')], ['decompile', T('Псевдокод')]];
    if (!S.symbols.haveLst) modes.splice(1, 1);
    for (const [m, t] of modes) { const b = h('button', { type: 'button', html: (m === 'graph' ? icon('waypoints', 13) : '') + `<span>${t}</span>`, class: m === this.mode ? 'on' : '', title: m === 'graph' ? T('Код блоками: граф базовых блоков функции (⇧G)') : '', on: { click: () => this.setMode(m) } }); bar.append(b); }
    bar.append(h('span.sep', { style: { width: '1px', height: '16px', background: 'var(--border)', margin: '0 2px' } }));
    const fb = h('button', { type: 'button', html: icon('locate-fixed', 13) + '<span>PC</span>', class: this.params.followPc ? 'on' : '',
      title: T('Перейти к PC · во время выполнения — следовать за PC (⇧+щелчок — переключить следование)'), on: { click: e => this.pcButton(e.shiftKey) } });
    bar.append(fb);
    const wins = ['$0000', '$4000', '$8000', '$C000'];
    const graph = this.mode === 'graph';                           // в графе банки не переключают: место — масштабу
    bar.classList.toggle('wrap', graph);                          // в узком окне масштаб переносится на вторую строку
    for (let w = 0; w < 4 && !graph; w++) {
      const opts = this.windowOptions(w);
      let body;
      if (opts.length === 1) body = h('b', { text: pageShort(opts[0]) });
      else { body = h('select', { 'data-w': w, onchange: ev => { d.pin[w] = true; d.map[w] = +ev.target.value; this.setSel(null); this.winKeyReset(); this.updateChips(); this.requestAna(); this.rebuild(true); this.render(); } }, ...opts.map(p => h('option', { value: p, text: pageName(p) }))); if (!opts.includes(d.map[w])) d.map[w] = opts[0]; body.value = d.map[w]; }
      const chip = h('span.chip' + (d.map[w] !== S.map[w] ? ' diff' : ''), { title: d.map[w] !== S.map[w] ? T("показан {0}, в машине {1}", (pageName(d.map[w])), (pageName(S.map[w]))) : pageName(d.map[w]) + (d.pin[w] ? T(' · закреплено') : T(' · следует за машиной')) }, h('span', { text: wins[w] }), body);
      bar.append(chip);
    }
    if (d.pin.some(Boolean) && !graph) bar.append(h('button', { type: 'button', html: icon('refresh-cw', 13) + T('<span>машина</span>'), title: T('Показывать банки как в машине'), on: { click: () => this.syncToMachine() } }));
    bar.append(this.goto.input);                               // за селекторами окон: адрес или имя — Enter — переход
    if (document.activeElement !== this.goto.input) this.goto.input.value = this.subtitle;
    bar.append(h('span.grow'));
    if (this.mode === 'graph') bar.append(...this.graph.controls());
    bar.append(h('button', { type: 'button', html: icon('settings', 13), title: T('Колонки и опции'), on: { click: e => showMenu([
      { label: T('Байты'), check: settings.showBytes, on: () => { settings.showBytes = !settings.showBytes; saveSettings(); } },
      { label: T('Колонка меток'), check: settings.showLabels, on: () => { settings.showLabels = !settings.showLabels; saveSettings(); } },
      { label: T('Номер строки исходника'), check: settings.showSrcLine, on: () => { settings.showSrcLine = !settings.showSrcLine; saveSettings(); } },
      { label: 'Xrefs', check: settings.showXrefs, on: () => { settings.showXrefs = !settings.showXrefs; saveSettings(); } },
      { label: T('Авто-комментарии'), check: settings.showAuto, on: () => { settings.showAuto = !settings.showAuto; saveSettings(); } },
      { label: T('Профиль (выполнения/тепло)'), check: settings.showProfile, on: () => { settings.showProfile = !settings.showProfile; saveSettings(); } },
    ], e.clientX, e.clientY) } }));
  }
  windowOptions(w) {
    const P_ = S.profile || {};
    const ram = [...Array(S.ramPages).keys()];
    if (w === 0) { const o = []; for (let i = 0; i < (P_.romCount || 2); i++) o.push(S.romBase + i); if (P_.hasTrdos) o.push(S.romBase + (P_.romCount || 2)); if (P_.paging !== 'none') o.push(...ram); return o; }
    if (w === 1) return P_.paging === 'none' ? [5] : [5, ...ram];
    return ram;
  }
  updateChips() { if (this.chips && this.chips.isConnected) this.buildChips(); }
  setFollow(v) { this.params.followPc = v; this.updateChips(); if (v) this.followPc(true); }
  // кнопка PC: идёт выполнение — включает/выключает следование (листинг скачет по коду, его останавливают); машина
  // остановлена — ведёт листинг к PC (следование включается). ⇧+щелчок — переключить следование и при останове.
  // Регресс: при останове щелчок молча выключал следование и ничего не показывал
  pcButton(toggleOnly) {
    if (toggleOnly || S.running) { this.setFollow(!this.params.followPc); return; }
    this.setFollow(true);
  }
  setMode(m) {
    const keep = this.d.sel ? { page: this.d.sel.page, addr: this.d.sel.addr } : null, was = this.mode;
    this.params.mode = m;
    this.list.classList.toggle('hidden', false);
    if (m === 'graph') { this.graph.show(); this.buildChips(); this.graph.go(keep ? (keep.page << PAGE_SHIFT) | (keep.addr & (PAGE - 1)) : -1, { scroll: true }); return; }
    if (was === 'graph') this.graph.hide();
    this.applyCols(); this.winKeyReset();
    if (m === 'decompile') { this.buildDecompile(true); this.renderDecompile(); if (keep) this.decompileAt(((keep.page << PAGE_SHIFT) | (keep.addr & (PAGE - 1)))); return; }
    this.rebuild(true);
    if (keep) this.gotoAddr(keep.page, keep.addr, { nav: false });
    else this.followPc(true);
    this.render();
  }
  // ---------- декомпиляция (псевдокод функции) ----------
  async decompileAt(phys) {
    if (this.mode !== 'decompile') this.setMode('decompile');
    this.d.decPhys = phys;
    this.d.decLines = null;
    this.list.scrollTop = 0;                        // псевдокод начинаем с шапки функции, а не со старой прокрутки листинга
    this.renderDecompile();
    try {
      const r = await send('funcs', { op: 'liftLines', phys });
      if (this.d.decPhys === phys) { this.d.decLines = r.lines; this.d.decEntry = r.entry; this.renderDecompile(); }
    } catch (e) { toast(T('декомпиляция: ') + e.message, 'err'); }
  }
  buildDecompile() { return true; }
  renderDecompile() {
    const L = this.list, d = this.d;
    if (!L) return;
    // псевдокод не зависит от состояния машины: во время выполнения render() вызывается каждый кадр — перестраиваем только при изменении
    const key = (d.decPhys || 0) + '|' + (d.decLines ? d.decLines.length : -1) + '|' + this.ROW();
    if (d.decDom && d.decKey === key) return;
    d.decKey = key;
    for (const e of d.pool) e.style.display = 'none';
    // слой стрелок — абсолютный внутри прокручиваемого списка: со старой позицией он держал диапазон прокрутки
    // листинга, и короткий псевдокод оказывался за пределами видимой области
    this.arrows.innerHTML = ''; this.arrows.style.display = 'none';
    L.querySelectorAll('.row.dec').forEach(x => x.remove());
    d.decDom = 0;
    const bot = L.querySelector('.spacer.bot'), r = this.ROW();
    if (!d.decLines) { bot.style.height = '0px'; this.setFoot(d.decPhys ? T('функция не найдена статически — отметьте вход как код и повторите') : T('выберите строку в режиме «Асм» и нажмите «Псевдокод» (Ctrl+P)')); return; }
    const frag = document.createDocumentFragment();
    let y = 0;
    for (const l of d.decLines) {
      for (const p of l.pre) { frag.append(h('div.row.src.dec', { style: { top: y * r + 'px', paddingLeft: 8 + Math.max(0, l.depth - 1) * 14 + 'px' } }, h('span.c-code', { style: { color: 'var(--cmt)' }, text: p }))); y++; }
      const e = h('div.row.src.dec', { style: { top: y * r + 'px', paddingLeft: 8 + Math.max(0, l.depth) * 14 + 'px' }, 'data-phys': l.phys },
        h('span.cell.c-addr.dim', { text: (l.phys & (PAGE - 1)).toString(16).padStart(4, '0') }),
        h('span.c-code', { html: hlPseudo(l.text) + (l.note ? ` <span class="cmt-a">// ${esc(l.note)}</span>` : '') }));
      e.addEventListener('click', () => emit('disasm-goto', { page: l.phys >> PAGE_SHIFT, addr: l.phys & (PAGE - 1) }));
      frag.append(e); y++;
    }
    bot.style.height = Math.max(0, y * r - L.clientHeight + 40) + 'px';
    L.insertBefore(frag, bot);
    d.decDom = y;
    this.setFoot(T("псевдокод · {0} строк · {1}", (d.decLines.length), (physName(d.decEntry))));
  }

  // ---------- клавиатура ----------
  onKey(e) {
    const d = this.d;
    if (this.mode === 'decompile') { if (e.key === 'Escape' || e.code === 'KeyP' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.setMode('disasm'); } return; }
    if (!d.sel && d.rows.length) this.setSel(d.rows[clamp(Math.floor(this.list.scrollTop / this.ROW()), 0, d.rows.length - 1)]);
    if (!d.sel) return;
    const sel = () => d.sel;
    const move = dd => {
      if (this.mode === 'graph') return this.graph.move(dd);
      let cur = d.rows.indexOf(d.sel);
      if (cur < 0) cur = clamp(Math.floor(this.list.scrollTop / this.ROW()), 0, d.rows.length - 1);
      const j = clamp(cur + dd, 0, d.rows.length - 1);
      this.setSel(d.rows[j]);
      const L = this.list, r = this.ROW(), top = L.scrollTop / r, cnt = L.clientHeight / r;
      if (j <= top) L.scrollTop = (j - 1) * r; else if (j >= top + cnt - 1) L.scrollTop = (j - cnt + 2) * r;
      this.render(); WM.tickTitles();
    };
    const c = e.ctrlKey || e.metaKey, code = e.code, k = e.key;
    if (code === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (code === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (code === 'PageDown') { e.preventDefault(); move(Math.max(1, Math.floor(this.list.clientHeight / this.ROW()) - 2)); }
    else if (code === 'PageUp') { e.preventDefault(); move(-Math.max(1, Math.floor(this.list.clientHeight / this.ROW()) - 2)); }
    else if (code === 'Home') { e.preventDefault(); move(-1e9); }
    else if (code === 'End') { e.preventDefault(); move(1e9); }
    else if (code === 'F9' || (!c && code === 'KeyB')) { e.preventDefault(); this.toggleBp(sel().phys); }
    else if (!c && e.shiftKey && code === 'KeyG') { e.preventDefault(); this.setMode(this.mode === 'graph' ? 'disasm' : 'graph'); }
    else if (code === 'KeyG' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); this.goto.focus(); }   // G и Ctrl+G — поле адреса этого окна, а не общая строка на главной панели
    else if (c && code === 'KeyI') { e.preventDefault(); emit('ai-analyze', sel().phys); }
    else if (c && code === 'KeyP') { e.preventDefault(); this.setMode(this.mode === 'decompile' ? 'disasm' : 'decompile'); }
    else if (code === 'Enter') { e.preventDefault(); if (sel().kind === 'fill') this.toggleFill(sel()); else this.followJump(sel()); }
    else if (code === 'Backspace' || (e.altKey && code === 'ArrowLeft')) { e.preventDefault(); this.navGo(-1); }
    else if (e.altKey && code === 'ArrowRight') { e.preventDefault(); this.navGo(1); }
    else if (k === ':' || k === 'Ж') { e.preventDefault(); this.editLabel(sel()); }
    else if (!c && (code === 'Semicolon' || k === 'ж')) { e.preventDefault(); this.editComment(sel()); }
    else if (c && code === 'KeyE') { e.preventDefault(); this.editBytes(sel()); }
    else if (!c && code === 'KeyA') { e.preventDefault(); this.assembleHere(sel()); }
    else if (!c && code === 'KeyC') { e.preventDefault(); this.mark(sel(), 'code'); }
    else if (!c && code === 'KeyD') { e.preventDefault(); this.mark(sel(), 'data'); }
    else if (!c && code === 'KeyU') { e.preventDefault(); this.mark(sel(), 'undef'); }
    else if (e.shiftKey && code === 'F10') { e.preventDefault(); send('runto', { page: sel().page, addr: sel().addr & 0xFFFF }); }
    else if (code === 'Space') { e.preventDefault(); send('step', { kind: 'into' }); }
    if (e.defaultPrevented) e.stopPropagation();
  }
}

// подсветка исходника/ассемблера
export function highlightAsm(text) {
  const ci = text.indexOf(';');
  const code = ci >= 0 ? text.slice(0, ci) : text, cmt = ci >= 0 ? text.slice(ci) : '';
  let out = '', first = true;
  for (const m of code.matchAll(TOK)) {
    const t = m[0];
    if (/^\s+$/.test(t)) { out += esc(t); continue; }
    if (/^['"]/.test(t)) { out += `<span class="t-str">${esc(t)}</span>`; continue; }
    if (/^[$#%0-9]/.test(t)) { out += `<span class="t-num">${esc(t)}</span>`; continue; }
    const low = t.toLowerCase();
    let cls = null;
    if (first && !MNEMONICS.has(low) && !DIRECTIVES.has(low) && /^[.\w@$]+$/.test(t)) cls = 't-lbl';
    else if (MNEMONICS.has(low)) cls = 't-mn';
    else if (t[0] === '.' || DIRECTIVES.has(low)) cls = 't-cc';
    else if (REGS.has(low)) cls = 't-reg';
    first = false;
    out += cls ? `<span class="${cls}">${esc(t)}</span>` : esc(t);
  }
  return out + (cmt ? `<span class="cmt-s">${esc(cmt)}</span>` : '');
}
function hlPseudo(t) { return esc(t).replace(/\b(if|else|while|do|for|return|goto|break|continue|swap|exx|uint8|int8|uint16)\b/g, '<span class="t-cc">$1</span>').replace(/(=&gt;|:=|\+=|-=|\^=|&amp;=|\|=)/g, m2 => `<span class="t-mn">${m2}</span>`); }
const immLen = d => { const last = d.ops[d.ops.length - 1]; return last && (last.k === 'n' || last.k === 'nn' || last.k === 'mnn' || last.k === 'port') ? (last.k === 'n' || last.k === 'port' ? 1 : 2) + (last.disp !== undefined ? 1 : 0) : 0; };
