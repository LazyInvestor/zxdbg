import { T } from '../../i18n.js';
// Вид кода блоками: граф базовых блоков функции, как в IDA. Блоки — карточки с инструкциями, рёбра: безусловный переход
// и просто переход к следующему блоку — синие, выполненное условие — зелёное, невыполненное — красное. Раскладка по уровням
// сверху вниз (вход наверху), рёбра циклов возвращаются назад по левому полю. Блоки даёт worker (funcs.js), инструкции
// оформляются теми же подсветками, что и листинг; PC, брейкпоинты, выбор строки, меню и правки — общие с листингом.
import { S, P, h, send, labelPhys, physName, clamp, PAGE, PAGE_SHIFT, logicalAddr, decodeAt, hideTip, icon } from '../core.js';
const escH = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const PM = PAGE - 1, SVGNS = 'http://www.w3.org/2000/svg';
const GX = 46, GY = 38, MARGIN = 28;                     // промежутки между блоками и отступы поля
const condEval = { nz: f => !(f & 0x40), z: f => !!(f & 0x40), nc: f => !(f & 1), c: f => !!(f & 1), po: f => !(f & 4), pe: f => !!(f & 4), p: f => !(f & 0x80), m: f => !!(f & 0x80) };

// раскладка: уровни по самому длинному пути от входа (рёбра циклов не считаются), порядок в уровне — бароцентрами
// (вниз по предкам, вверх по потомкам), координаты — блок центрируется под предками, затем подтягивается к потомкам
export function layoutGraph(nd, root = 0) {
  const n = nd.length, succ = nd.map(x => x.out.map(o => o.to));
  const st = new Uint8Array(n), pre = new Int32Array(n), it = new Uint32Array(n), back = new Set(), order = [];
  const roots = [...Array(n).keys()];                           // первым обходим блок входа: рёбра циклов определяются относительно него
  if (root > 0 && root < n) { roots.splice(root, 1); roots.unshift(root); }
  let pc = 0;
  for (const s of roots) {
    if (st[s]) continue;
    st[s] = 1; pre[s] = pc++; order.push(s);
    for (const stk = [s]; stk.length;) {
      const u = stk[stk.length - 1];
      if (it[u] >= succ[u].length) { st[u] = 2; stk.pop(); continue; }
      const v = succ[u][it[u]++];
      if (st[v] === 1) back.add(u * n + v);
      else if (!st[v]) { st[v] = 1; pre[v] = pc++; order.push(v); stk.push(v); }
    }
  }
  const rank = new Int32Array(n), preds = nd.map(() => []), fwd = nd.map(() => []), deg = new Int32Array(n);
  nd.forEach((x, u) => x.out.forEach(o => { if (!back.has(u * n + o.to) && !fwd[u].includes(o.to)) { preds[o.to].push(u); fwd[u].push(o.to); deg[o.to]++; } }));
  for (const q = [...Array(n).keys()].filter(v => !deg[v]); q.length;) {          // самый длинный путь по ациклическому остову
    const u = q.shift();
    for (const v of fwd[u]) { if (rank[v] < rank[u] + 1) rank[v] = rank[u] + 1; if (!--deg[v]) q.push(v); }
  }
  const layers = [];
  for (let i = 0; i < n; i++) (layers[rank[i]] || (layers[rank[i]] = [])).push(i);
  for (const L of layers) L.sort((a, b) => pre[a] - pre[b]);
  const pos = new Int32Array(n), upd = () => layers.forEach(L => L.forEach((v, i) => { pos[v] = i; }));
  const mean = (arr, of) => arr.reduce((s, x) => s + of(x), 0) / arr.length;
  upd();
  for (let pass = 0; pass < 8; pass++) {
    const down = !(pass & 1);
    for (const L of down ? layers : layers.slice().reverse()) {
      L.sort((a, b) => { const ka = (down ? preds[a] : fwd[a]).length ? mean(down ? preds[a] : fwd[a], x => pos[x]) : pos[a];
        const kb = (down ? preds[b] : fwd[b]).length ? mean(down ? preds[b] : fwd[b], x => pos[x]) : pos[b];
        return ka - kb || pos[a] - pos[b]; });
      upd();
    }
  }
  const cx = new Float64Array(n), top = new Float64Array(n);
  let y = 0;
  for (const L of layers) { let hm = 0; for (const v of L) { top[v] = y; hm = Math.max(hm, nd[v].h); } y += hm + GY; }
  for (let k = 0; k < 3; k++) {
    for (const L of layers) {                                        // вниз: под предками, слева направо без наложений
      let left = -1e9;
      L.forEach((v, i) => { const c = preds[v].length ? mean(preds[v], x => cx[x]) : i ? cx[L[i - 1]] + (nd[L[i - 1]].w + nd[v].w) / 2 + GX : 0;
        cx[v] = Math.max(c, left + GX + nd[v].w / 2); left = cx[v] + nd[v].w / 2; });
    }
    for (const L of layers.slice().reverse()) {                      // вверх: над потомками, справа налево
      let right = 1e9;
      for (let i = L.length - 1; i >= 0; i--) { const v = L[i], c = fwd[v].length ? mean(fwd[v], x => cx[x]) : i < L.length - 1 ? cx[L[i + 1]] - (nd[L[i + 1]].w + nd[v].w) / 2 - GX : cx[v];
        cx[v] = Math.min(c, right - GX - nd[v].w / 2); right = cx[v] - nd[v].w / 2; }
    }
  }
  return { rank, back, preds, fwd, layers, cx, top };
}
// ортогональная ломаная со скруглёнными углами
function ortho(pts, r = 7) {
  pts = pts.filter((p, i) => !i || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-6);   // совпавшие точки дали бы деление на ноль (NaN в пути)
  if (pts.length < 2) return '';
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
    const l0 = Math.hypot(x1 - x0, y1 - y0), l1 = Math.hypot(x2 - x1, y2 - y1), rr = Math.min(r, l0 / 2, l1 / 2);
    d += `L${x1 + (x0 - x1) / l0 * rr} ${y1 + (y0 - y1) / l0 * rr}Q${x1} ${y1} ${x1 + (x2 - x1) / l1 * rr} ${y1 + (y2 - y1) / l1 * rr}`;
  }
  const e = pts[pts.length - 1];
  return d + `L${e[0]} ${e[1]}`;
}
const f1 = v => Math.round(v * 2) / 2 + 0.5;                    // на полпикселя — тонкие линии не расплываются

export class BlocksGraph {
  constructor(view) {
    this.v = view;
    this.z = 1; this.autoFit = true; this.fitWanted = false; this.userZ = 0; this.W = 0; this.H = 0; this.vw = 0; this.vh = 0;
    this.st = { data: null, req: 0, rows: new Map(), lines: [], nodes: [], edges: [], phys: -1, dirty: false, bpSig: '' };
    this.svg = document.createElementNS(SVGNS, 'svg'); this.svg.setAttribute('class', 'gedges');
    this.canvas = h('div.gcanvas', {}, this.svg);
    this.sizer = h('div.gsizer', {}, this.canvas);
    this.scroll = h('div.gscroll', {}, this.sizer);
    this.over = h('canvas.gover', { width: 184, height: 128, style: { width: '184px', height: '128px' }, title: T('обзор графа: щелчок или перетаскивание — перемещение по графу') });
    this.note = h('div.gnote.hidden');
    this.el = h('div.gwrap.hidden', { tabindex: '0' }, this.scroll, this.over, this.note);
    this.wire();
  }
  wire() {
    const V = this.v, el = this.el;
    el.addEventListener('mousedown', e => {
      if (e.button === 1) { this.startPan(e); return; }
      if (e.button !== 0) return;
      const line = e.target.closest('.gl');
      if (line) { V.select(this.rowOf(+line.dataset.phys)); el.focus({ preventScroll: true }); return; }
      if (!e.target.closest('.gblock')) this.startPan(e);
    });
    el.addEventListener('dblclick', e => {
      const line = e.target.closest('.gl');
      if (line) {
        const row = this.rowOf(+line.dataset.phys), tg = e.target.closest('[data-target]');
        if (row) { if (tg) V.gotoAddr(V.targetPage(row, +tg.dataset.target), +tg.dataset.target); else V.followJump(row); }
        return;
      }
      const stub = e.target.closest('.gexit');                     // бирка выхода: перейти к цели
      if (stub) { if (stub.dataset.page !== undefined) V.gotoAddr(+stub.dataset.page, +stub.dataset.addr); return; }
      const head = e.target.closest('.ghead');                   // шапка блока: открыть адрес в листинге
      if (head) { const nd = this.st.nodes[+head.parentElement.dataset.b]; if (nd) { V.setMode('disasm'); V.gotoAddr(nd.b.start >> PAGE_SHIFT, nd.b.start & PM); } }
    });
    el.addEventListener('contextmenu', e => { e.preventDefault(); const line = e.target.closest('.gl'); if (line) { const row = this.rowOf(+line.dataset.phys); if (row) V.ctxMenu(row, e); } });
    el.addEventListener('mousemove', e => V.handleHover(e));
    el.addEventListener('mouseleave', () => hideTip());
    el.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); this.zoomAt(this.z * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX, e.clientY); } }, { passive: false });
    el.addEventListener('keydown', e => { if (!this.onKey(e)) V.onKey(e); });
    const seek = e => { const r = this.over.getBoundingClientRect(), g = this.ov; if (!g) return; this.scrollToPoint((e.clientX - r.left - g.ox) / g.s, (e.clientY - r.top - g.oy) / g.s); };
    this.over.addEventListener('pointerdown', e => { e.preventDefault(); seek(e); this.over.onpointermove = ev => ev.buttons && seek(ev); });
    this.over.addEventListener('pointerup', () => { this.over.onpointermove = null; });
    this.over.addEventListener('pointercancel', () => { this.over.onpointermove = null; });
  }
  startPan(e) {
    e.preventDefault();
    const sc = this.scroll, x0 = e.clientX, y0 = e.clientY, l0 = sc.scrollLeft, t0 = sc.scrollTop;
    this.el.classList.add('panning');
    const mv = ev => { sc.scrollLeft = l0 - (ev.clientX - x0); sc.scrollTop = t0 - (ev.clientY - y0); };
    const up = () => { this.el.classList.remove('panning'); removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  }
  visible() { return !this.el.classList.contains('hidden'); }
  show() { this.el.classList.remove('hidden'); this.v.head.classList.add('hidden'); this.v.mm.style.display = 'none'; this.st.phys = -1; }
  hide() { clearTimeout(this.tmr); this.tmr = null; this.pend = null; this.st.req++; this.el.classList.add('hidden'); this.v.head.classList.remove('hidden'); this.v.mm.style.display = ''; }
  reset() { clearTimeout(this.tmr); this.tmr = null; this.pend = null; Object.assign(this.st, { data: null, phys: -1, dirty: false }); this.st.req++; }
  invalidate() { this.st.dirty = true; if (this.v.mode === 'graph') this.refresh(); }
  rowOf(phys) { return this.st.rows.get(phys) || null; }

  // ---------- загрузка ----------
  has(phys) { const d = this.st.data; return !!d && d.page === (phys >> PAGE_SHIFT) && d.blocks.some(b => phys >= b.start && phys < b.end); }
  go(phys, opts = {}) {
    if (!(phys >= 0)) { const sel = this.v.d.sel; phys = sel ? (sel.page << PAGE_SHIFT) | (sel.addr & PM) : S.pcPhys; }
    if (!(phys >= 0)) return;
    if (this.has(phys)) { this.selectPhys(phys, opts); return; }
    if (opts.follow) {                                   // при выполнении PC скачет по функциям — не перестраиваем чаще, чем раз в 70 мс
      this.pend = [phys, opts];                          // (отложенная загрузка не отменяется следующим кадром — иначе она не случилась бы никогда)
      if (!this.tmr) this.tmr = setTimeout(() => { this.tmr = null; const q = this.pend; this.pend = null; if (q) this.load(q[0], q[1]); }, 70);
    } else this.load(phys, opts);
  }
  async load(phys, opts) {
    const st = this.st, rid = ++st.req, map = [...this.v.d.map], prev = st.data;
    const anchor = this.anchor();
    let r;
    try { r = await send('funcs', { op: 'graph', phys, map }); } catch (e) { r = { error: e.message }; }
    if (rid !== st.req || this.v.mode !== 'graph') return;
    const again = prev && !opts.follow && !opts.scroll && (r.error ? prev.fragment && prev.entry === phys : !prev.fragment && prev.entry === r.entry && prev.page === r.page);   // тот же граф заново
    if (!again) this.fitWanted = false;                          // другая функция — обычный исходный вид, а не «вписать» прежнего графа
    st.phys = phys; st.data = r.error ? this.fragment(phys) : r; st.map = map;
    this.rebuild(again ? anchor : null);
    if (again) return;
    this.selectPhys(phys, { ...opts, scroll: true, force: true });
  }
  // положение прокрутки относительно выбранного блока — чтобы после перестройки граф не «уезжал»
  anchor() {
    const st = this.st, row = this.v.d.sel ? st.rows.get(this.v.d.sel.phys) : null;
    return row && st.rect ? { phys: row.phys, ax: this.scroll.scrollLeft - st.rect[row.bi].l * this.z, ay: this.scroll.scrollTop - st.rect[row.bi].t * this.z } : null;
  }
  rebuild(anchor) {
    const st = this.st, V = this.v;
    this.keepView = !!anchor; this.build(); this.keepView = false;
    if (anchor && st.rect && st.rows.has(anchor.phys)) {
      const row = st.rows.get(anchor.phys), rc = st.rect[row.bi];
      this.scroll.scrollLeft = rc.l * this.z + anchor.ax; this.scroll.scrollTop = rc.t * this.z + anchor.ay;
      V.select(row); this.refresh(true);
    }
  }
  // сменились настройки колонок/оформления: строки те же, содержимое другое
  restyle() { if (this.visible() && this.st.data && !this.st.dirty) this.rebuild(this.anchor()); }
  // адрес не считается кодом (функция не найдена): линейный фрагмент до ret/jp/halt, чтобы было с чем работать
  fragment(phys) {
    const page = phys >> PAGE_SHIFT, off = phys & PM, map = [...this.v.d.map];
    const w = map.indexOf(page) < 0 ? (page >= S.romBase ? 0 : page === 5 ? 1 : page === 2 ? 2 : 3) : map.indexOf(page);
    map[w] = page;
    let a = (w << PAGE_SHIFT) | off, n = 0, term = null, tgt = null;
    while (n++ < 60 && (a & PM) < PM) { const dd = decodeAt(a, map); a += dd.len; if (dd.flow === 'ret' || dd.flow === 'retcc' || dd.flow === 'jmp' || dd.flow === 'halt') { term = dd.flow; tgt = dd.target; break; } }
    return { entry: phys, page, win: w, name: labelPhys(phys), kind: 'fragment', indirect: false, fragment: true, blocks: [{ start: phys, end: (page << PAGE_SHIFT) | (a & PM), term, tgt }] };
  }
  // ---------- построение ----------
  build() {
    const st = this.st, V = this.v, d = V.d, data = st.data, page = data.page;
    const map = st.map = [...d.map];
    const w = map.indexOf(page) < 0 ? (page >= S.romBase ? 0 : page === 5 ? 1 : page === 2 ? 2 : 3) : map.indexOf(page);
    map[w] = page;
    const sameMap = d.map[w] === page, base = w << PAGE_SHIFT;
    st.rows.clear(); st.lines = []; st.edges = [];
    const byStart = new Map(data.blocks.map((b, i) => [b.start, i])), self = page << PAGE_SHIFT;
    st.nodes = data.blocks.map((b, i) => {
      const rows = [];
      for (let off = b.start & PM, end = Math.min(b.end & PM, PM + 1); off < end;) {        // блок не выходит за страницу
        const addr = base | off, dd = decodeAt(addr, map), phys = self | off, row = { kind: 'ins', addr, page, len: Math.max(1, Math.min(dd.len, end - off)), d: dd, phys, bi: i };
        rows.push(row); st.rows.set(phys, row); st.lines.push(row); off += row.len;
      }
      return { b, rows, out: [], exit: null };
    });
    for (const [i, nd] of st.nodes.entries()) {                   // рёбра: цель перехода и/или следующий по адресу блок
      const last = nd.rows[nd.rows.length - 1]; if (!last) continue;
      const dd = last.d, next = byStart.get(nd.b.end);
      const ti = dd.target !== null && !dd.indirect && (dd.target < 0x8000 ? map[dd.target >> PAGE_SHIFT] : page) === page ? byStart.get(self | (dd.target & PM)) : undefined;
      if (dd.flow === 'jmp') { if (ti !== undefined) nd.out.push({ to: ti, kind: 'jmp' }); else nd.exit = 'jmp'; }
      else if (dd.flow === 'jcc') { if (ti !== undefined) nd.out.push({ to: ti, kind: next === ti ? 'jmp' : 'taken' }); if (next !== undefined) { if (next !== ti) nd.out.push({ to: next, kind: 'fall' }); } else nd.exit = 'fall'; }
      else if (dd.flow === 'retcc') { if (next !== undefined) nd.out.push({ to: next, kind: 'fall' }); else nd.exit = 'ret'; }
      else if (dd.flow === 'ret' || dd.flow === 'halt') nd.exit = dd.flow;
      else if (next !== undefined) nd.out.push({ to: next, kind: 'jmp' }); else nd.exit = 'fall';
    }
    const frag = [];
    for (const [i, nd] of st.nodes.entries()) {
      const lab = i === 0 && data.name ? data.name : labelPhys(nd.b.start), la = logicalAddr(page, nd.b.start, map);
      const head = h('div.ghead' + (lab && !P.ann.labels.get(nd.b.start) ? ' auto' : ''), { title: T("{0} · {1} instr · двойной щелчок — открыть в листинге", (physName(nd.b.start)), (nd.rows.length)) },
        h('span.gh-lbl', { text: lab || (la & 0xFFFF).toString(16).padStart(4, '0') }), h('span.gh-addr', { text: lab ? ':' + (la & 0xFFFF).toString(16).padStart(4, '0') : physName(nd.b.start) }));
      nd.el = h('div.gblock', { 'data-b': i, style: { visibility: 'hidden', left: '0px', top: '0px' } }, head);
      for (const row of nd.rows) {
        row.el = h('div.gl', { 'data-phys': row.phys }, h('span.gl-gut'), h('span.gl-addr', { text: (row.addr & 0xFFFF).toString(16).padStart(4, '0') }),
          h('span.gl-code', { html: V.codeHtml(row, map, sameMap) }), h('span.gl-cmt', { html: V.cmtHtml(row) }));
        nd.el.append(row.el);
      }
      frag.push(nd.el);
    }
    // выход из функции переходом: под блоком бирка с адресом цели (двойной щелчок — перейти)
    for (const [i, nd] of st.nodes.entries()) {
      const last = nd.rows[nd.rows.length - 1]; if (!last) { nd.exit = null; continue; }
      if (nd.exit === 'jmp') {
        const tg = last.d.target, addr = tg === null ? 0 : tg & 0xFFFF;
        const tp = tg === null ? 0 : map[tg >> PAGE_SHIFT];    // цель — логический адрес: банк берём из карты, по которой построен граф
        nd.stub = h('div.gexit', { 'data-b': i, style: { display: 'none' }, title: T("{0}: переход вне функции · двойной щелчок — перейти", (physName(last.phys))) },
          h('span', { html: icon('corner-down-right', 12) }),
          h('span', { text: tg === null || last.d.indirect ? T('косвенный переход') : (labelPhys((tp << PAGE_SHIFT) | (addr & PM)) || physName((tp << PAGE_SHIFT) | (addr & PM))) }));
        if (tg !== null && !last.d.indirect && tp !== undefined) { nd.stub.dataset.page = tp; nd.stub.dataset.addr = addr; }
        frag.push(nd.stub);
      } else nd.stub = null;
    }
    this.canvas.replaceChildren(this.svg, ...frag);
    this.measure();
    this.note.classList.add('hidden');
    this.st.bpSig = '';
    if (data.fragment) this.note.textContent = T("код не распознан: {0} не отмечен как код — показан фрагмент с этого адреса. Поставьте курсор на вход и нажмите C («Считать кодом»), чтобы здесь был граф функции", (physName(data.entry)));
    else if (data.local) this.note.textContent = T("анализ не выделил здесь функцию — граф построен обходом потока от {0}", (data.name || physName(data.entry)));
    this.note.classList.toggle('hidden', !data.fragment && !data.local);
  }
  // размеры блоков и раскладка. Окно ещё не размещено (вид загружен скрытым или в неактивной вкладке) — мерить нечего,
  // откладываем до первого показа (refresh): иначе блоки получат размер 0 и наложатся друг на друга
  measure() {
    if (!this.scroll.clientWidth && !this.scroll.clientHeight) { this.needLayout = true; this.W = this.H = 0; this.st.rect = null; return; }
    this.needLayout = false;
    for (const nd of this.st.nodes) { nd.w = nd.el.offsetWidth; nd.h = nd.el.offsetHeight; }
    this.layout();
    this.cssSig = this.cssKey();
  }
  // высота строк/шрифт/тема изменились (масштаб браузера, тема без события) — блоки надо мерить и раскладывать заново
  cssKey() {
    const cs = getComputedStyle(document.documentElement);
    return cs.getPropertyValue('--row') + '|' + cs.getPropertyValue('--font-list') + '|' + cs.fontSize + '|' + (document.documentElement.getAttribute('data-theme') || '') + '|' + visualViewport.scale;
  }
  layout() {
    const st = this.st, nd = st.nodes;
    if (!nd.length) { this.W = this.H = 0; return; }
    const root = nd.findIndex(x => x.b.start <= st.data.entry && st.data.entry < x.b.end), L = layoutGraph(nd, root), n = nd.length, R = nd.map((x, i) => ({ l: L.cx[i] - x.w / 2, r: L.cx[i] + x.w / 2, t: L.top[i], b: L.top[i] + x.h, cx: L.cx[i], cy: L.top[i] + x.h / 2 }));
    // рёбра циклов — по левому полю; считаем их и сдвигаем всё поле вправо
    const backs = [];
    nd.forEach((x, u) => x.out.forEach(o => { if (u !== o.to && L.back.has(u * n + o.to)) backs.push({ u, v: o.to, kind: o.kind }); }));
    backs.sort((a, b) => L.rank[a.v] - L.rank[b.v] || a.u - b.u);
    const minL = Math.min(...R.map(r => r.l)), shift = MARGIN + 22 + backs.length * 9 - minL;
    for (const r of R) { r.l += shift; r.r += shift; r.cx += shift; }
    st.rect = R; st.lay = L;
    this.W = Math.max(...R.map(r => r.r)) + MARGIN; this.H = Math.max(...R.map(r => r.b)) + MARGIN;
    const layerY = L.layers.map(l => ({ top: Math.min(...l.map(v => R[v].t)), bot: Math.max(...l.map(v => R[v].b)) }));
    const free = r => { const xs = L.layers[r].map(v => R[v]).sort((a, b) => a.l - b.l), out = []; let last = -1e9; for (const q of xs) { out.push([last, q.l]); last = q.r; } out.push([last, 1e9]); return out; };
    const clampX = (x, a, b) => Math.max(a, Math.min(b, x));
    let html = '';
    const arrow = (x, y, dir, kind) => `<path class="gh ${kind}" d="${dir === 'down' ? `M${f1(x)} ${f1(y)}L${f1(x - 4.2)} ${f1(y - 8.5)}L${f1(x + 4.2)} ${f1(y - 8.5)}Z` : dir === 'left' ? `M${f1(x)} ${f1(y)}L${f1(x + 8.5)} ${f1(y - 4.2)}L${f1(x + 8.5)} ${f1(y + 4.2)}Z` : `M${f1(x)} ${f1(y)}L${f1(x - 8.5)} ${f1(y - 4.2)}L${f1(x - 8.5)} ${f1(y + 4.2)}Z`}"/>`;
    st.edges = [];
    nd.forEach((x, u) => {
      const outs = x.out.filter(o => !L.back.has(u * n + o.to)).sort((a, b) => R[a.to].cx - R[b.to].cx);
      x.out.forEach(o => {
        const v = o.to, isBack = L.back.has(u * n + v), kind = o.kind, key = `${u}>${v}`;
        let d, head;
        if (u === v) {                                                 // цикл на самом блоке (jr nz, $): петля справа
          const ru = R[u], xr = f1(ru.r + 18), yb = f1(ru.b - 14), yt = f1(Math.max(ru.t + 24, (ru.t + ru.b) / 2 - 4));
          d = ortho([[f1(ru.r), yb], [xr, yb], [xr, yt], [f1(ru.r), yt]]); head = arrow(ru.r, yt, 'left', kind);
        } else if (isBack) {
          const lane = backs.findIndex(b => b.u === u && b.v === v), xb = f1(MARGIN + 4 + lane * 9), uy = f1(R[u].cy + (u === v ? 5 : 0)), vy = f1(R[v].cy - (u === v ? 5 : 0));
          d = ortho([[f1(R[u].l), uy], [xb, uy], [xb, vy], [f1(R[v].l), vy]]); head = arrow(R[v].l, vy, 'right', kind);
        } else {
          const k = outs.indexOf(o), ru = R[u], rv = R[v];
          const sx = f1(k < 0 ? clampX(rv.cx, ru.l + 12, ru.r - 12) : outs.length > 1 ? clampX(rv.cx, k ? ru.cx + 7 : ru.l + 12, k ? ru.r - 12 : ru.cx - 7) : clampX(rv.cx, ru.l + 12, ru.r - 12));
          const ins = L.preds[v].sort((a, b) => R[a].cx - R[b].cx), j = ins.indexOf(u), zone = ins.length > 1 ? (rv.r - rv.l - 24) / ins.length : 0;
          const tx = f1(ins.length > 1 ? clampX(sx, rv.l + 12 + j * zone + 6, rv.l + 12 + (j + 1) * zone - 6) : clampX(sx, rv.l + 12, rv.r - 12));
          const r0 = L.rank[u], r1 = L.rank[v];
          if (r1 === r0 + 1) { if (Math.abs(sx - tx) < 1) d = `M${sx} ${f1(ru.b)}L${sx} ${f1(rv.t)}`; else d = ortho([[sx, f1(ru.b)], [sx, f1((ru.b + rv.t) / 2)], [tx, f1((ru.b + rv.t) / 2)], [tx, f1(rv.t)]]); }
          else {
            // через промежуточные уровни — по свободному коридору (между блоками), ближайшему к прямой
            let iv = [[-1e9, 1e9]];
            for (let r = r0 + 1; r < r1; r++) { const f = free(r), nx = []; for (const a of iv) for (const b of f) { const lo = Math.max(a[0], b[0]), hi = Math.min(a[1], b[1]); if (hi - lo >= 4) nx.push([lo, hi]); } iv = nx; }
            const want = (sx + tx) / 2; let X = want, bestD = 1e18;
            for (const [lo, hi] of iv) { const c = clampX(want, lo + 9, hi - 9), dd = Math.abs(c - want); if (dd < bestD) { bestD = dd; X = c; } }
            const y1 = f1(layerY[r0].bot + Math.min(GY, layerY[r0 + 1].top - layerY[r0].bot) / 2), y2 = f1(layerY[r1].top - Math.min(GY, layerY[r1].top - layerY[r1 - 1].bot) / 2);
            X = f1(X);
            d = ortho([[sx, f1(ru.b)], [sx, y1], [X, y1], [X, y2], [tx, y2], [tx, f1(rv.t)]]);
          }
          head = arrow(tx, rv.t, 'down', kind);
        }
        html += `<g class="ge ${kind}" data-e="${key}"><path class="gl-ln" d="${d}"/>${head}</g>`;
        st.edges.push({ u, v, key });
      });
      if (x.exit === 'jmp') {                                          // бирка выхода — под блоком, куда ведёт переход
        const ru = R[u], ys = f1(ru.b + 12);
        x.stub.style.display = '';                                    // ширина бирки нужна показанной
        x.stub.style.left = clampX(ru.cx - x.stub.offsetWidth / 2, ru.l - 60, ru.r + 60 - x.stub.offsetWidth) + 'px'; x.stub.style.top = (ru.b + 17) + 'px';
        html += `<g class="ge jmp"><path class="gl-ln" d="M${f1(ru.cx)} ${f1(ru.b)}L${f1(ru.cx)} ${ys}"/>${arrow(ru.cx, ys, 'down', 'jmp')}</g>`;
      }
    });
    st.nodes.forEach((x, i) => { x.el.style.left = R[i].l + 'px'; x.el.style.top = R[i].t + 'px'; x.el.style.visibility = ''; });
    st.order = st.nodes.map((x, i) => [i, R[i].t, R[i].l]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).flatMap(([i]) => st.nodes[i].rows);   // порядок строк на экране (вверх/вниз)
    this.svg.setAttribute('viewBox', `0 0 ${this.W} ${this.H}`);
    this.svg.setAttribute('width', this.W); this.svg.setAttribute('height', this.H);
    this.svg.innerHTML = html;
    this.sizeSizer();
    if (this.fitWanted) this.fit(); else if (!this.keepView) this.autoView();
    this.drawOver();
  }
  // исходный вид: небольшой граф — целиком, высокий/широкий — во всю ширину окна (не мельче 60 %) от входа
  autoView() {
    const fz = Math.min((this.vw - 24) / this.W, (this.vh - 24) / this.H);
    this.autoFit = !this.userZ && fz >= 0.8;                    // небольшой граф — целиком; иначе во всю ширину окна
    this.z = this.userZ || clamp(this.autoFit ? fz : (this.vw - 24) / this.W, this.autoFit ? 0.2 : 0.6, 1);
    this.sizeSizer();
    this.scroll.scrollTo(0, 0); this.v.updateChips();
  }
  // ---------- масштаб и обзор ----------
  sizeSizer() {
    const sc = this.scroll, z = this.z;
    this.vw = sc.clientWidth; this.vh = sc.clientHeight;
    const W = this.W * z, H = this.H * z;
    this.sizer.style.width = Math.max(W, this.vw) + 'px'; this.sizer.style.height = Math.max(H, this.vh) + 'px';
    this.canvas.style.transform = `scale(${z})`;
    this.canvas.style.left = Math.max(0, (this.vw - W) / 2) + 'px'; this.canvas.style.top = Math.max(0, (this.vh - H) / 2) + 'px';
  }
  setZoom(z) {
    const sc = this.scroll, k = z / this.z, ox = sc.scrollLeft + this.vw / 2, oy = sc.scrollTop + this.vh / 2;
    this.z = clamp(z, 0.2, 2.5); this.autoFit = false; this.fitWanted = false; this.userZ = this.z;
    this.sizeSizer();
    sc.scrollLeft = ox * k - this.vw / 2; sc.scrollTop = oy * k - this.vh / 2;
    this.v.updateChips(); this.drawOver();
  }
  zoomAt(z, cx, cy) {
    const sc = this.scroll, r = sc.getBoundingClientRect(), ox = sc.scrollLeft + (cx - r.left), oy = sc.scrollTop + (cy - r.top), k = clamp(z, 0.2, 2.5) / this.z;
    this.z = clamp(z, 0.2, 2.5); this.autoFit = false; this.fitWanted = false; this.userZ = this.z;
    this.sizeSizer();
    sc.scrollLeft = ox * k - (cx - r.left); sc.scrollTop = oy * k - (cy - r.top);
    this.v.updateChips(); this.drawOver();
  }
  fit() {
    if (!this.W) return;
    this.fitWanted = true;
    this.z = clamp(Math.min((this.vw - 24) / this.W, (this.vh - 24) / this.H), 0.2, 1.1); this.autoFit = true;
    this.sizeSizer();
    this.scroll.scrollTo(0, 0);
    this.v.updateChips(); this.drawOver();
  }
  scrollToPoint(x, y) { this.scroll.scrollLeft = x * this.z - this.vw / 2; this.scroll.scrollTop = y * this.z - this.vh / 2; this.drawOver(); }
  drawOver() {
    const cv = this.over, g = cv.getContext('2d'), st = this.st, dpr = Math.min(2, devicePixelRatio || 1);
    if (!st.rect || !st.rect.length || !this.W) { this.ov = null; cv.classList.add('hidden'); return; }
    const os = Math.min(184 / this.W, 128 / this.H), cw = Math.max(56, Math.ceil(this.W * os)), chh = Math.max(56, Math.ceil(this.H * os));   // размер — по пропорциям графа
    if (this.W * this.z <= this.vw + 2 && this.H * this.z <= this.vh + 2) { this.ov = null; cv.classList.add('hidden'); return; }              // весь граф виден — обзор не нужен
    cv.classList.remove('hidden');
    cv.style.width = cw + 'px'; cv.style.height = chh + 'px';
    cv.width = Math.round(cw * dpr); cv.height = Math.round(chh * dpr); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, chh);
    const s = Math.min(cw / this.W, chh / this.H, 0.5), ox = (cw - this.W * s) / 2, oy = (chh - this.H * s) / 2;
    this.ov = { s, ox, oy };
    const pc = S.pcPhys, sel = this.v.d.sel ? this.v.d.sel.phys : -1;
    g.strokeStyle = 'rgba(128,128,128,.55)'; g.lineWidth = 1; g.fillStyle = 'rgba(120,140,170,.28)';
    st.nodes.forEach((nd, i) => {
      const r = st.rect[i]; g.fillStyle = nd.rows.some(x => x.phys === pc) ? 'rgba(80,160,255,.5)' : nd.rows.some(x => x.phys === sel) ? 'rgba(255,255,255,.35)' : 'rgba(120,140,170,.28)';
      g.fillRect(ox + r.l * s, oy + r.t * s, Math.max(2, (r.r - r.l) * s), Math.max(2, (r.b - r.t) * s));
    });
    const sc = this.scroll, cl = this.canvas.offsetLeft;
    g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--text').trim() || '#ccc'; g.lineWidth = 1;
    g.strokeRect(ox + ((sc.scrollLeft - cl) / this.z) * s, oy + ((sc.scrollTop - this.canvas.offsetTop) / this.z) * s, this.vw / this.z * s, this.vh / this.z * s);
  }
  controls() {
    const pct = h('button', { type: 'button', text: Math.round(this.z * 100) + ' %', title: T('Масштаб (Ctrl+колесо)'), on: { click: () => this.setZoom(1) } });
    return [
      h('button', { type: 'button', html: icon('zoom-out', 13), title: T('Меньше'), on: { click: () => this.setZoom(this.z / 1.25) } }), pct,
      h('button', { type: 'button', html: icon('zoom-in', 13), title: T('Больше'), on: { click: () => this.setZoom(this.z * 1.25) } }),
      h('button', { type: 'button', html: icon('maximize', 13) + T('<span>вписать</span>'), class: this.autoFit ? 'on' : '', title: T('Вписать граф в окно'), on: { click: () => this.fit() } }),
    ];
  }
  // ---------- состояние: PC, выбор, брейкпоинты, живое ребро ----------
  selectPhys(phys, opts = {}) {
    const st = this.st;
    let row = st.rows.get(phys);
    if (!row) for (const r of st.lines) if (r.phys <= phys && phys < r.phys + r.len) { row = r; break; }      // адрес внутри инструкции
    if (!row) for (const r of st.lines) if (r.phys >= phys) { row = r; break; }      // между блоками: ближайшая следующая
    if (!row) return;
    if (opts.force || this.v.d.sel !== row) this.v.select(row); else this.refresh();
    if (opts.scroll || opts.follow) this.reveal(row, !!opts.follow);
  }
  reveal(row, onlyIfHidden) {
    const r = row.el.getBoundingClientRect(), sc = this.scroll.getBoundingClientRect(), m = 20 * this.z;
    if (onlyIfHidden && r.left >= sc.left + m && r.right <= sc.right - m && r.top >= sc.top + m && r.bottom <= sc.bottom - m) return;
    this.scroll.scrollLeft += r.left - sc.left - Math.max(m, (sc.width - r.width) / 3);
    this.scroll.scrollTop += r.top - sc.top - Math.max(m, (sc.height - 50 * this.z) / 3);
  }
  refresh(force) {
    const st = this.st, V = this.v;
    if (st.dirty) { const phys = st.phys; st.dirty = false; if (phys >= 0) this.load(phys, { scroll: false }); return; }
    if (!st.data) { if (this.visible()) this.go(-1); return; }
    if (this.needLayout) { this.measure(); if (this.needLayout) return; }
    if (this.cssKey() !== this.cssSig && !st.dirty) { this.restyle(); return; }
    if (this.vw !== this.scroll.clientWidth || this.vh !== this.scroll.clientHeight) { this.sizeSizer(); if (this.autoFit) this.fit(); }
    const pc = S.pcPhys, sel = V.d.sel ? V.d.sel.phys : -1;
    const sig = S.bps.length + '|' + S.bps.map(b => b.id + (b.enabled === false ? 'd' : '') + (b.temp ? 't' : '')).join(',') + '|' + S.wps.length;
    const bps = sig !== st.bpSig; st.bpSig = sig;
    let pcBi = -1, selBi = -1, live = new Set();
    for (const row of st.lines) {
      const el = row.el; if (!el) continue;
      const isPc = row.phys === pc, isSel = row.phys === sel;
      if (isPc) pcBi = row.bi;
      if (isSel) selBi = row.bi;
      const pcChg = isPc !== row.pc, jccAtPc = isPc && row.d.flow === 'jcc';
      if (bps || force || pcChg) el.firstChild.innerHTML = V.gutHtml(row);
      if (force || bps || pcChg || jccAtPc) {                    // отметка ✓/✗ у условия на PC зависит от флагов — обновляем и при смене флагов на месте
        if (row.d.flow === 'jcc' || row.wasPc) el.children[2].innerHTML = V.codeHtml(row, st.map, V.d.map[row.addr >> PAGE_SHIFT] === row.page);
        row.wasPc = jccAtPc;
      }
      row.pc = isPc;
      if (force || isSel !== row.sel) { el.classList.toggle('sel', isSel); row.sel = isSel; }
    }
    st.nodes.forEach((nd, i) => { if (!nd.el) return; nd.el.classList.toggle('pc', i === pcBi); nd.el.classList.toggle('sel', i === selBi); });
    if (pcBi >= 0) {                                                  // ребро, по которому пойдёт выполнение из блока с PC
      const nd = st.nodes[pcBi], last = nd.rows[nd.rows.length - 1];
      if (last && last.phys === pc) {
        if (last.d.flow === 'jmp') for (const o of nd.out) live.add(`${pcBi}>${o.to}`);
        else if (last.d.flow === 'jcc') { const t = condEval[last.d.cond] ? condEval[last.d.cond](S.regs ? S.regs.f : 0) : false; for (const o of nd.out) if (o.kind === 'jmp' || (o.kind === 'taken') === t) live.add(`${pcBi}>${o.to}`); }
        else if (last.d.flow === 'retcc') { if (!(condEval[last.d.cond] ? condEval[last.d.cond](S.regs ? S.regs.f : 0) : false) && nd.out.length === 1) live.add(`${pcBi}>${nd.out[0].to}`); }   // ret c: уход — только если условие ложно
        else if (nd.out.length === 1) live.add(`${pcBi}>${nd.out[0].to}`);
      }
    }
    for (const g of this.svg.children) if (g.classList.contains('ge')) g.classList.toggle('live', live.has(g.dataset.e));
    V.setFoot(T("<span class=\"dim\">{0}</span><span>{1}</span><span class=\"dim\">·</span><span>{2} блоков · {3} инструкций</span><span class=\"dim\">зелёный — условие выполнено, красный — нет, синий — безусловный переход · перетаскивание фона — прокрутка, Ctrl+колесо — масштаб</span>", (st.data.fragment ? T('фрагмент') : st.data.local ? T('локальный граф') : T('граф')), (escH(st.data.name || physName(st.data.entry))), (st.nodes.length), (st.lines.length)));
    this.drawOver();
  }
  move(dd) {
    const st = this.st, lines = st.order || st.lines; if (!lines.length) return;
    let i = lines.indexOf(this.v.d.sel); if (i < 0) i = 0; else i = clamp(i + dd, 0, lines.length - 1);   // выделение может быть чужим (строка листинга, устаревшая строка)
    const row = lines[i]; if (!row) return;
    this.v.select(row); this.reveal(row, true);
  }
  onKey(e) {
    const code = e.code;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const rows = Math.max(1, Math.floor(this.vh / (this.z * 22)) - 1);
    if (code === 'ArrowDown') this.move(1); else if (code === 'ArrowUp') this.move(-1);
    else if (code === 'PageDown') this.move(rows); else if (code === 'PageUp') this.move(-rows);
    else if (code === 'Home') this.move(-1e9); else if (code === 'End') this.move(1e9);
    else return false;
    e.preventDefault(); e.stopPropagation(); return true;
  }
}
