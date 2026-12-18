import { T } from '../../i18n.js';
// Регистры (с правкой; карточки A и F — hex/dec/знак/двоичное/символ с настоящим глифом и флаги с расшифровкой),
// стек (возвраты с метками, анимация push/pop при пошаговом исполнении) и дамп памяти (банк, правка байтов).
import { S, P, settings, h, on, emit, send, label, labelPhys, decodeAt, pageName, pageShort, physName, hex, clamp, PAGE, PAGE_SHIFT, showMenu, toast, padN , icon } from '../core.js';
import { View } from '../view.js';
import { WM } from '../wm.js';

const PAIRS = [['af', 'AF'], ['bc', 'BC'], ['de', 'DE'], ['hl', 'HL'], ['ix', 'IX'], ['iy', 'IY'], ['sp', 'SP'], ['pc', 'PC']];
const ALT = [['af_', "AF'"], ['bc_', "BC'"], ['de_', "DE'"], ['hl_', "HL'"]];
const val16 = c => ({ af: c.a << 8 | c.f, bc: c.b << 8 | c.c, de: c.d << 8 | c.e, hl: c.h << 8 | c.l, ix: c.ix, iy: c.iy, sp: c.sp, pc: c.pc,
  af_: c.a2 << 8 | c.f2, bc_: c.b2 << 8 | c.c2, de_: c.d2 << 8 | c.e2, hl_: c.h2 << 8 | c.l2, i: c.i, r: c.r });
const normNum = v => /^\$?([0-9a-f]{1,8})$/i.test(v) ? '$' + v.replace(/^\$/, '') : /^0x[0-9a-f]+$/i.test(v) ? v : v;
// числа в сводке дополнены неразрывными пробелами до фиксированной ширины: пока программа выполняется, соседний
// текст (номер кадра, такт, строка) не должен ездить туда-сюда при смене числа знаков
const pad = padN, padEnd = (v, n) => String(v).padEnd(n, '\u00a0');

// ---------- карточки A и F ----------
// [буква, название, что значит] — как в ПЗУ: S Z 5 H 3 P/V N C, биты 5 и 3 — копии результата, флагами не являются
const FLAGS = [['S', 'знак', 'старший бит результата: результат отрицательный'], ['Z', 'ноль', 'результат равен нулю'], ['5', 'бит 5', 'не используется: копия бита 5 результата'],
  ['H', 'полуперенос', 'перенос из бита 3 в бит 4 — нужен команде DAA'], ['3', 'бит 3', 'не используется: копия бита 3 результата'],
  ['P/V', 'P/V', 'в логике — чётное число единиц (паритет), в арифметике — переполнение знака'], ['N', 'вычитание', 'последняя операция была вычитанием — нужно команде DAA'],
  ['C', 'перенос', 'перенос из старшего разряда']];
const CTRL = { 6: 'запятая PRINT', 7: '< EDIT', 8: '← влево', 9: '→ вправо', 10: '↓ вниз', 11: '↑ вверх', 12: 'DELETE', 13: 'ENTER', 16: 'INK', 17: 'PAPER', 18: 'BRIGHT', 19: 'FLASH', 20: 'INVERSE', 21: 'OVER', 22: 'AT', 23: 'TAB' };
const BLOCKS = '·▝▘▀▗▐▚▜▖▞▌▛▄▟▙█';                      // 128–143: 2×2 блока (первый — пустой)
const TOKENS = 'RND|INKEY$|PI|FN|POINT|SCREEN$|ATTR|AT|TAB|VAL$|CODE|VAL|LEN|SIN|COS|TAN|ASN|ACS|ATN|LN|EXP|INT|SQR|SGN|ABS|PEEK|IN|USR|STR$|CHR$|NOT|BIN|OR|AND|<=|>=|<>|LINE|THEN|TO|STEP|DEF FN|CAT|FORMAT|MOVE|ERASE|OPEN #|CLOSE #|MERGE|VERIFY|BEEP|CIRCLE|INK|PAPER|FLASH|BRIGHT|INVERSE|OVER|OUT|LPRINT|LLIST|STOP|READ|DATA|RESTORE|NEW|BORDER|CONTINUE|DIM|REM|FOR|GO TO|GO SUB|INPUT|LOAD|LIST|LET|PAUSE|NEXT|POKE|PRINT|PLOT|RUN|SAVE|RANDOMIZE|IF|CLS|DRAW|CLEAR|RETURN|COPY'.split('|');      // 165–255, таблица ПЗУ $0096
const bits8 = v => v.toString(2).padStart(8, '0').replace(/^(.{4})/, '$1 ');
function charDesc(a) {
  if (a < 32) return { ch: T(CTRL[a]) || '—', cap: T('управляющий') };
  if (a === 32) return { ch: "' '", cap: T('пробел') };
  if (a < 127) return { ch: `'${String.fromCharCode(a)}'`, cap: T('символ ASCII') };
  if (a === 127) return { ch: '©', cap: T('знак ©') };
  if (a < 144) return { ch: BLOCKS[a - 128], cap: T('блоки 2×2') };
  if (a < 165) return { ch: 'UDG ' + String.fromCharCode(65 + a - 144), cap: T('свой знак') };
  return { ch: TOKENS[a - 165], cap: T('токен BASIC') };
}
let romFontCache = null;
// стандартный шрифт ZX в ПЗУ машины: код 32 — в $3D00 (48K BASIC, вторая половина 128K); нет — пустой объект
function romFont() {
  if (romFontCache) return romFontCache;
  romFontCache = {};
  for (const pg of S.pages.keys()) {
    if (pg < S.romBase) continue;
    const p = S.pages.get(pg), m = (off, bytes) => bytes.every((b, i) => p[off + i] === b);
    if (m(0x3D00, [0, 0, 0, 0, 0, 0, 0, 0]) && m(0x3E08, [0, 0x3C, 0x42, 0x42, 0x7E, 0x42, 0x42, 0])) { romFontCache = { page: pg, addr: 0x3D00 }; break; }      // пробел и «A»
  }
  return romFontCache;
}
// 8 байтов знака для кода A. Шрифт и UDG — из памяти машины (CHARS $5C06, UDG $5C7B: программа могла их сменить);
// адрес знака = CHARS + код×8, как в ПЗУ (PRINT-OUT-2, $0B65), т.е. код 32 лежит на CHARS+256.
// Блоки 128–143 — по формуле ПЗУ ($0B38): бит 0 — верх справа, 1 — верх слева, 2 — низ справа, 3 — низ слева
export const zxGlyph = function (a) {
  const rd = (page, off, n) => { const p = S.pages.get(page), out = []; if (!p) return null; for (let i = 0; i < n; i++) out.push(p[(off + i) & 0x3FFF]); return out; };
  if (a >= 128 && a < 144) {
    const out = [];
    for (let y = 0; y < 8; y++) out.push(((a >> (y < 4 ? 1 : 3)) & 1 ? 0xF0 : 0) | ((a >> (y < 4 ? 0 : 2)) & 1 ? 0x0F : 0));
    return out;
  }
  if (a < 32 || a > 164) return null;                                   // управляющие коды и токены — текст, глифа нет
  const pg5 = S.pages.get(5); if (!pg5) return null;
  const chars = pg5[0x1C06] | pg5[0x1C07] << 8, udg = a >= 144, cPage = S.map[chars >> 14];
  // системные переменные годны, только если под CHARS+256 пустой пробел, а за ним есть рисунок (в демо их часто затирают);
  // иначе — стандартный шрифт из ПЗУ машины, а UDG показать нечем
  const probe = rd(cPage, chars + 256, 8 + 256), sane = !!probe && probe.slice(0, 8).every(b => !b) && probe.slice(8).some(b => b);
  if (udg) { const u = pg5[0x1C7B] | pg5[0x1C7C] << 8; return sane ? rd(S.map[u >> 14], u + (a - 144) * 8, 8) : null; }
  const src = sane ? { page: cPage, addr: chars + 256 } : romFont();
  return src.addr === undefined ? null : rd(src.page, src.addr + (a - 32) * 8, 8);
};
export const resetGlyphCache = () => { romFontCache = null; };

export class RegsView extends View {
  static TYPE = 'regs'; static get TITLE() { return T('Регистры'); } static ICON = 'cpu'; static INK = 'var(--magenta)'; static SINGLE = true;
  static SIZE = { w: 380, h: 400 };
  init() {
    const grid = h('div.regs');
    this.tbar = h('div.tbar', {}, h('i'), h('b'));
    grid.append(this.tbar);
    this.inputs = {};
    this.last = {};
    grid.append(this.buildCards());
    const mk = (key, name) => h('div.r', {}, h('label', { text: name }), this.mkInput(key), h('span.alt', { 'data-alt': key }));
    for (const [k, n] of PAIRS) grid.append(mk(k, n));
    grid.append(mk('i', 'I'), mk('r', 'R'));
    for (const [k, n] of ALT) grid.append(mk(k, n));
    this.meta = h('div.meta');
    grid.append(this.meta);
    this.body.append(grid);
    this._offs = [on('state', () => this.update()), on('frame', () => { if (S.running) this.update(); }), on('settings', () => { this.ink = null; this.update(true); }),
      on('load', () => { resetGlyphCache(); this.aPrev = this.gbPrev = null; })];
    this.update(true);
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.update(true); }
  // поле значения регистра: клик — выделить, Enter — записать, Esc — отменить
  mkInput(key) {
    const inp = h('input', { type: 'text', value: '', spellcheck: 'false', title: T('двойной щелчок / Enter — изменить') });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { this.set(key, inp); inp.blur(); } if (e.key === 'Escape') { inp.value = this.last[key] || ''; inp.blur(); } e.stopPropagation(); });
    inp.addEventListener('blur', () => this.set(key, inp));
    inp.addEventListener('click', () => { if (!inp.dataset.edit) { inp.dataset.edit = '1'; inp.select(); } });
    inp.addEventListener('dblclick', () => inp.select());
    if (key !== 'a' && key !== 'f') this.inputs[key] = inp;                // поля карточек A/F — отдельные, не пары
    this.last[key] = '';
    return inp;
  }
  buildCards() {
    const cap = t => h('div.cap', { text: t }), fld = (...kids) => h('div.fld', {}, ...kids);
    this.aDec = h('div.v'); this.aSgn = h('div.v'); this.aBin = h('div.v'); this.aCh = h('div.v.ch'); this.aCap = cap('');
    this.glyph = h('canvas.glyph', { width: 8, height: 8 });
    this.acard = h('div.rcard.acard', {}, h('label', { text: 'A' }),
      h('div.fields', {},                                   // поля переносятся, когда окно узкое
        fld(h('div.v.hex', {}, this.mkInput('a')), cap('hex')), fld(this.aDec, cap('dec')), h('div.fld.sgn', {}, this.aSgn, cap(T('знак'))),
        fld(this.aBin, cap('bin')), h('div.fld.ch', {}, this.aCh, this.aCap)),
      this.glyph);
    this.fBin = h('div.v'); this.fCap = cap('');
    this.flags = h('div.flags');
    FLAGS.forEach(([n, name, about], i) => {
      const b = h('i', { text: n, title: T("{0} — {1}: {2}. Щелчок — переключить", n, T(name), T(about)) });
      b.addEventListener('click', () => this.toggleFlag(i));
      this.flags.append(b);
    });
    this.fcard = h('div.rcard.fcard', {}, h('label', { text: 'F' }),
      h('div.fields', {}, fld(h('div.v.hex', {}, this.mkInput('f')), cap('hex')), h('div.fld.bin', {}, this.fBin, cap('bin')), h('div.fld.flags-fld', {}, this.flags, this.fCap)));
    return h('div.cards', {}, this.acard, this.fcard);
  }
  toggleFlag(i) {
    if (!S.regs) return;
    send('setreg', { name: 'f', value: hex(S.regs.f ^ (0x80 >> i), 2) }).then(() => this.update(true)).catch(e => toast(e.message, 'err'));
  }
  drawGlyph(bytes) {
    const g = this.glyph.getContext('2d');
    g.clearRect(0, 0, 8, 8);
    this.glyph.classList.toggle('none', !bytes);
    if (!bytes) return;
    if (!this.ink) this.ink = getComputedStyle(this.glyph).color;        // цвет темы; сбрасывается при смене темы
    g.fillStyle = this.ink;
    bytes.forEach((b, y) => { for (let x = 0; x < 8; x++) if (b >> (7 - x) & 1) g.fillRect(x, y, 1, 1); });
  }
  updateCards(c, force) {
    const A = c.a & 255, put = (inp, txt) => { if (!inp.dataset.edit && document.activeElement !== inp && inp.value !== txt) inp.value = txt; };
    if (force || A !== this.aPrev) {
      this.aPrev = A; this.last.a = hex(A, 2);
      put(this.acard.querySelector('input'), this.last.a);
      this.aDec.textContent = padEnd(A, 3);                       // выровнено по левому краю, как подпись; ширина фиксированная
      this.aSgn.textContent = padEnd(A < 128 ? '+' + A : '-' + (256 - A), 4);
      this.aBin.textContent = bits8(A);
      const d = charDesc(A);
      this.aCh.textContent = d.ch; this.aCap.textContent = d.cap; this.aCh.title = `${A}: ${d.cap}`;
    }
    const gb = zxGlyph(A);                                                    // глиф меняется и при том же A — если программа переопределила шрифт
    if (force || !gb !== !this.gbPrev || gb && (gb.join() !== this.gbPrev.join())) { this.gbPrev = gb; this.drawGlyph(gb); }
    const F = c.f & 255;
    if (force || F !== this.fPrev) {
      this.fPrev = F; this.last.f = hex(F, 2);
      put(this.fcard.querySelector('input'), this.last.f);
      this.fBin.textContent = bits8(F);
      [...this.flags.children].forEach((e, i) => e.classList.toggle('on', !!(F >> (7 - i) & 1)));
      const on = FLAGS.filter((f, i) => i !== 2 && i !== 4 && (F >> (7 - i) & 1)).map(f => T(f[1]));        // установленные «настоящие» флаги
      this.fCap.textContent = on.length ? on.join(' · ') : F & 0x28 ? T('только биты 5 и 3') : T('флаги сброшены');
      this.fCap.title = this.fCap.textContent;
    }
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.update(true); }
  set(key, inp) {
    delete inp.dataset.edit;
    const v = String(inp.value).trim();
    if (!v || v === this.last[key]) return;
    const name = key.endsWith('_') ? key.slice(0, 2) + "'" : key;
    send('setreg', { name, value: normNum(v) }).then(() => this.update(true)).catch(e => toast(e.message, 'err'));
  }
  update(force) {
    if (!this.visible || !S.regs) return;
    const c = S.regs, v = val16(c);
    for (const key in this.inputs) {
      const t = key === 'i' || key === 'r' ? hex(v[key] & 255, 2) : hex(v[key] & 0xFFFF);
      this.last[key] = t;
      const inp = this.inputs[key];
      if (inp.dataset.edit || document.activeElement === inp) continue;
      if (inp.value !== t) inp.value = t;
      const alt = inp.nextElementSibling;
      const n = key === 'i' || key === 'r' ? v[key] & 255 : v[key] & 0xFFFF;
      const txt = (n > 255 || key === 'sp' || key === 'ix' || key === 'iy' ? String(n) : n < 128 ? String(n) : `${n} (${n - 256})`) + (c.halted && key === 'pc' ? ' HALT' : '');
      if (alt.textContent !== txt) { alt.textContent = txt; alt.title = txt; }     // только по изменению — без пересборки каждый кадр
    }
    this.updateCards(c, force);
    const P = S.profile || {};
    const pcPage = S.map[c.pc >> PAGE_SHIFT];
    const ft = S.frameT;
    this.tbar.firstElementChild.style.width = (100 * S.t / ft).toFixed(2) + '%';
    this.tbar.lastElementChild.style.left = (100 * S.t / ft).toFixed(2) + '%';
    const scr = (S.screenLine * 224) / ft, scrEnd = ((S.screenLine + 192) * 224) / ft, intW = (P.intLen || 32) / ft;
    this.tbar.style.background = `linear-gradient(90deg, var(--panel3) ${100 * intW}%, var(--bg2) ${100 * intW}%, var(--bg2) ${100 * scr}%, var(--panel3) ${100 * scr}%, var(--panel3) ${100 * scrEnd}%, var(--bg2) ${100 * scrEnd}%)`;
    const bank = S.port7ffd & 7, pcTxt = `${pad(pageShort(pcPage), 2)}:${hex(c.pc).slice(1)}`;
    // сводка — из неделимых «ключ значение»: в узком окне переносятся целиком, а не «PC» без адреса
    const m = html => `<span class="m">${html}</span>`, lines = [
      [`frame <b>${pad(S.frame, 7)}</b>`, `T <b>${pad(S.t, 5)}</b> / ${ft}`, T("строка <b>{0}</b>", (pad(Math.floor(S.t / 224), 3))), `PC <b>${pcTxt}</b>`],
      [`IM <b>${c.im}</b>`, `IFF1 <b>${c.iff1}</b>`, `IFF2 <b>${c.iff2}</b>`, c.halted ? '<b>HALT</b>' : '<span class="off">HALT</span>', S.trdosOn && '<b>TR-DOS ROM</b>'],
      [P.paging && P.paging !== 'none' ? T("7FFD <b>{0}</b> · банк $C000=<b>{1}</b> · экран <b>{2}</b> · ROM<b>{3}</b>{4}", (hex(S.port7ffd, 2)), (bank), ((S.port7ffd >> 3) & 1 ? 7 : 5), ((S.port7ffd >> 4) & 1), (S.port1ffd !== undefined && P.id !== 's128' && P.id !== 'plus2' ? ` · 1FFD <b>${hex(S.port1ffd, 2)}</b>` : '')) : T("карта <b>{0}</b>", (S.map.map(pageShort).join(',')))],
      [T("рамка <b><span style=\"display:inline-block;width:10px;height:10px;border-radius:2px;vertical-align:middle;background:{0}\"></span> {1}</b>", (borderColor(S.border)), (S.border)), P.name || ''],
    ];
    this.meta.innerHTML = lines.map(l => l.filter(Boolean).map(m).join('')).join('<span class="brk"></span>');
    // индикация HALT всегда на месте: раньше чип в подвале менялся с «IM2» на «HALT» и обратно каждый кадр
    this.setFoot(`<span>IM${c.im}</span><span class="${c.halted ? '' : 'dim'}">HALT</span><span>SP <b>${hex(c.sp)}</b></span><span>PC <b>${pcTxt}</b></span>`);
  }
  menu() { return [{ label: T('Копировать регистры'), on: () => navigator.clipboard.writeText(['AF', 'BC', 'DE', 'HL', 'IX', 'IY', 'SP', 'PC'].map((n, i) => n + '=' + this.last[['af', 'bc', 'de', 'hl', 'ix', 'iy', 'sp', 'pc'][i]]).join(' ')) }]; }
}
const PAL = ['#000000', '#0000d7', '#d70000', '#d700d7', '#00d700', '#00d7d7', '#d7d700', '#d7d7d7', '#000000', '#0000ff', '#ff0000', '#ff00ff', '#00ff00', '#00ffff', '#ffff00', '#ffffff'];
export const borderColor = b => PAL[b & 7];

export class StackView extends View {
  static TYPE = 'stack'; static get TITLE() { return T('Стек'); } static ICON = 'layers'; static INK = 'var(--yellow)';
  static SIZE = { w: 380, h: 300 };
  static DEFAULTS = { rows: 12 };
  constructor(params) { super(params); this.sel = 0; this.prev = null; this.pending = null; this.reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches; }
  init() {
    // фиксированные колонки: ширины не зависят от содержимого (указатель «←SP» переезжает со строки на строку) и совпадают
    // у таблицы и её копий в анимации; «метка» забирает остаток
    this.tbl = h('table.list.stack', {},
      h('colgroup', {}, h('col', { style: { width: '88px' } }), h('col', { style: { width: '72px' } }), h('col'), h('col.cb', { style: { width: '52px' } })),
      h('thead', {}, h('tr', {}, h('th', { text: T('адрес') }), h('th', { text: T('значение') }), h('th', { text: T('метка') }), h('th', { text: T('банк') }))));
    this.anim = h('div.stack-anim');                                        // слой анимации push/pop: копии строк едут над телом таблицы
    this.body.append(h('div.stack-wrap', {}, this.tbl, this.anim));
    this.tbl.addEventListener('click', e => {
      const tr = e.target.closest('tr[data-addr]');
      if (!tr) return;
      const v = +tr.dataset.addr;
      emit('disasm-goto', { page: S.map[v >> PAGE_SHIFT], addr: v });
    });
    this._offs = [on('state', () => this.update()), on('load', () => { this.prev = null; })];
    this.update();
  }
  destroy() { for (const f of this._offs || []) f(); this.endAnim(); }
  show() { this.visible = true; this.prev = null; this.update(); }
  resized() { this.update(); }                                      // высота окна изменилась — число строк тоже
  // анимация показывается только для шагов (внутрь, через, выход, назад): машина стояла и до, и после, SP сместился на 1…8 слов
  beginAnim(kind, k) {
    this.endAnim();
    this.pending = null;
    if (!kind || this.reduceMotion || performance.now() - (this.animAt || -1e9) < 130) return;      // частые шаги (автоповтор клавиши) — без рывков
    const tb = this.tbl.tBodies[0];
    if (tb && tb.rows.length) this.pending = { kind, k, old: tb.cloneNode(true), widths: this.colWidths() };   // прежние строки — анимация стартует после перерисовки
  }
  // ширины колонок настоящей таблицы — по левым краям ячеек (ширина ячейки не годится: скрытая колонка «банк» места не занимает,
  // а её col в раскладке всё ещё зарезервирован)
  // шаг строк (высота строки без нижней границы) — им сдвигаются копии в анимации
  rowPitch() {
    const rows = this.tbl.tBodies[0].rows, r = tr => tr.getBoundingClientRect();
    return rows.length > 1 ? +r(rows[1]).top - r(rows[0]).top || 23 : 23;
  }
  colWidths() {
    const cells = [...this.tbl.tBodies[0].rows[0].cells], r = td => td.getBoundingClientRect(), right = this.tbl.getBoundingClientRect().right;
    return cells.map((td, i) => {
      if (!r(td).width) return 0;
      let j = i + 1;
      while (j < cells.length && !r(cells[j]).width) j++;
      return (j < cells.length ? r(cells[j]).left : right) - r(td).left;
    });
  }
  // копия строк в виде таблицы с теми же колонками: авто-ширины считаются по всем строкам, а в копии строк меньше
  cloneTable(body, keep, widths) {
    const tb = body.cloneNode(true);
    for (let j = tb.rows.length - 1; j >= keep; j--) tb.deleteRow(j);
    for (const tr of tb.rows) tr.classList.remove('fresh');           // вспышка новой строки не должна повторяться в копии
    const cols = [...this.tbl.querySelectorAll('colgroup col')].map((c, i) => h('col', { class: c.className, style: { width: widths[i] + 'px' } }));
    const t = h('table.list.stack', {}, h('colgroup', {}, ...cols), tb);
    Object.assign(t.style, { width: this.tbl.scrollWidth + 'px', left: -this.tbl.scrollLeft + 'px', top: -this.tbl.scrollTop + 'px' });
    return t;
  }
  runAnim() {
    const p = this.pending; this.pending = null;
    if (!p) return;
    const tb = this.tbl.tBodies[0], rows = tb.rows;
    if (!rows.length || !p.old.rows.length) return;
    const rh = this.rowPitch(), hh = this.tbl.tHead ? this.tbl.tHead.offsetHeight : 0;
    const old = this.cloneTable(p.old, p.old.rows.length, p.widths), { kind, k } = p;
    Object.assign(this.anim.style, { top: hh + 'px' });
    this.anim.style.setProperty('--k', k); this.anim.style.setProperty('--rh', rh + 'px');
    if (kind === 1) {                                    // push: прежние строки уходят вниз, сверху под шапкой ложатся k новых
      const r0 = old.tBodies[0].rows[0];                  // указатель SP переезжает на новую строку
      r0.classList.remove('sel'); r0.cells[0].textContent = r0.cells[0].textContent.replace(' ←SP', '');
      const fresh = this.cloneTable(tb, k, this.colWidths());
      old.classList.add('old-push'); fresh.classList.add('new-push');
      this.anim.append(old, fresh);
    } else {                                             // pop: всё поднимается на k строк, верхние k снимаются и тают
      const lifted = this.cloneTable(p.old, k, p.widths);
      old.classList.add('old-pop'); lifted.classList.add('top-pop');
      this.anim.append(old, lifted);
    }
    tb.style.visibility = 'hidden';
    this.animAt = performance.now(); this.flashK = kind === 1 ? k : 1;
    this.animTimer = setTimeout(() => this.endAnim(true), 250);
  }
  endAnim(flash) {
    clearTimeout(this.animTimer); this.animTimer = 0;
    if (!this.anim.childNodes.length) return;
    this.anim.replaceChildren();
    const tb = this.tbl.tBodies[0];
    if (!tb) return;
    tb.style.visibility = '';
    if (flash) for (let i = 0; i < Math.min(this.flashK || 1, tb.rows.length); i++) tb.rows[i].classList.add('fresh');
  }
  update() {
    if (!this.visible || !S.regs) return;
    const c = S.regs, p = this.prev;
    // строк не меньше заданного числа, а если окно выше — столько, сколько в него помещается
    const hh = this.tbl.tHead ? this.tbl.tHead.offsetHeight : 22, fit = Math.floor((this.tbl.parentElement.clientHeight - hh - 2) / (this.pitch || 23));
    const n = Math.max(this.params.rows, fit > 0 ? fit : this.params.rows);
    let kind = 0, k = 0;
    if (p && !p.running && !S.running && (S.reason === 'step' || S.reason === 'out' || S.reason === 'back')) {
      const d = p.sp - c.sp;                             // SP уменьшился — в стек легли слова
      if (d > 0 && !(d & 1) && (d >> 1) <= Math.min(8, n)) { kind = 1; k = d >> 1; }
      else if (d < 0 && !(-d & 1) && (-d >> 1) <= Math.min(8, n)) { kind = 2; k = -d >> 1; }
    }
    this.beginAnim(kind, k);
    this.prev = { sp: c.sp, running: S.running, seq: S.seq };
    const tb = this.tbl.tBodies[0] || this.tbl.createTBody();
    tb.innerHTML = '';
    let ret = 0;
    for (let i = 0; i < n; i++) {
      const a = (c.sp + 2 * i) & 0xFFFF;
      const pg = S.map[a >> PAGE_SHIFT];
      const a1 = (a + 1) & 0xFFFF;                       // слово на $FFFF переходит через границу: старший байт из $0000
      const w = S.memAt(pg, a) | S.memAt(S.map[a1 >> PAGE_SHIFT], a1) << 8;
      const wpg = S.map[w >> PAGE_SHIFT];
      const phys = (wpg << PAGE_SHIFT) | (w & (PAGE - 1));
      const l = labelPhys(phys);
      const isCode = S.analysis && S.analysis.code[w >> 3] >> (w & 7) & 1 && wpg < S.romBase + 16;
      if (isCode) ret++;
      tb.append(h('tr' + (i === 0 ? ' sel' : ''), { 'data-addr': w }, h('td', { text: (a & 0xFFFF).toString(16).padStart(4, '0') + (i === 0 ? ' ←SP' : '') }),
        h('td', { text: hex(w) + (isCode ? ' →' : '') }), h('td', { text: l || '' }), h('td', { text: pageShort(wpg) })));
    }
    this.setFoot(T("<span>SP <b>{0}</b></span><span>вероятных адресов возврата: <b>{1}</b></span><span class=\"dim\">щелчок — перейти в дизасемблере</span>", (hex(c.sp)), (ret)));
    this.pitch = this.rowPitch();
    this.runAnim();
  }
  menu() {
    return [8, 12, 20, 32].map(n => ({ label: T("Строк: {0}", (n)), check: this.params.rows === n, on: () => { this.params.rows = n; this.prev = null; this.update(); } }));
  }
}

export class DumpView extends View {
  static TYPE = 'dump'; static get TITLE() { return T('Дамп'); } static ICON = 'table'; static INK = 'var(--cyan)';
  static SIZE = { w: 560, h: 380 };
  static DEFAULTS = { page: 5, off: 0, follow: true, bytes: 16 };
  constructor(params) { super(params); this.rows = []; }
  get subtitle() { return pageShort(this.params.page) + ':' + hex(this.params.off).slice(1); }
  init() {
    this.bar = h('div.view-toolbar');
    this.tbl = h('table.list.dump', { tabindex: '0' });
    this.body.append(this.bar, this.tbl);
    this.tbl.addEventListener('dblclick', e => {
      const td = e.target.closest('td.b');
      if (!td) return;
      const off = +td.dataset.off, page = this.params.page;
      if (page >= S.ramPages) { toast(T('ПЗУ только для чтения'), 'err'); return; }
      const inp = h('input', { type: 'text', value: hex(S.memAt(page, off), 2).slice(1), style: { width: '30px', height: '16px', padding: '0 2px' } });
      td.textContent = ''; td.append(inp); inp.focus(); inp.select();
      const fin = save => { const v = parseInt(inp.value.trim().replace(/^\$/, ''), 16); inp.remove(); if (save && v >= 0 && v <= 255) send('poke', { page, addr: off, bytes: [v] }); else this.update(); };
      inp.onkeydown = ev => { if (ev.key === 'Enter') fin(true); if (ev.key === 'Escape') fin(false); ev.stopPropagation(); };
      inp.onblur = () => fin(false);
    });
    this._offs = [on('state', () => this.update()), on('dump-goto', ({ page, addr }) => this.gotoPage(page, addr)), on('load', () => { this.params.page = S.map[3]; this.update(); })];
    this.update();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.update(); }
  gotoPage(page, off) { this.params.page = page; this.params.off = (off || 0) & ~15; this.params.follow = false; this.update(); }
  pages() {
    const out = [];
    for (let p = 0; p < S.ramPages; p++) out.push([p, pageName(p)]);
    const P = S.profile || {};
    for (let p = S.romBase; p < S.romBase + (P.romCount || 2) + (P.hasTrdos ? 1 : 0); p++) if (S.hasPage(p)) out.push([p, pageName(p)]);
    return out;
  }
  update() {
    if (!this.visible) return;
    const pages = this.pages();
    if (!pages.some(p => p[0] === this.params.page)) this.params.page = pages[0] ? pages[0][0] : 0;
    const page = this.params.page;
    if (this.params.follow && S.regs && (S.pc & 0xC000) === 0xC000 && S.map[3] === page) this.params.off = S.pc & 0x3FF0;
    this.bar.innerHTML = '';
    const sel = h('select', { onchange: e => { this.params.page = +e.target.value; this.params.follow = false; this.update(); } }, ...pages.map(([p, n]) => h('option', { value: p, text: n, selected: p === page })));
    this.bar.append(sel, h('button', { type: 'button', html: icon('locate-fixed', 13) + '<span>PC</span>', class: this.params.follow ? 'on' : '', title: T('Следовать за PC (банк $C000)'), on: { click: () => { this.params.follow = !this.params.follow; this.update(); } } }));
    const g = h('input', { type: 'text', placeholder: T('адрес $0000-$3FFF или метка'), style: { width: '170px' }, value: '' });
    g.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const q = g.value.trim().replace(/^\$/, '');
      let off = /^[0-9a-f]{1,4}$/i.test(q) ? parseInt(q, 16) & 0x3FFF : null;
      if (off === null) { for (const [ph, name] of P.ann.labels) if (name.toLowerCase() === q.toLowerCase() && (ph >> PAGE_SHIFT) === page) off = ph & (PAGE - 1); }
      if (off !== null) { this.params.off = off & ~15; this.params.follow = false; this.update(); }
      g.value = ''; e.preventDefault();
    });
    this.bar.append(g, h('span.grow'), h('button', { type: 'button', text: T('в дизасемблер'), on: { click: () => emit('disasm-goto', { page, addr: (this.params.off & (PAGE - 1)) | (page === 5 ? 0x4000 : 0xC000) }) } }));
    // строки
    const at = S.map.indexOf(page);                       // страница видна в $8000 или $C000 — подсветим в ней PC
    const pg = S.memPage(page), pcOff = at === 2 || at === 3 ? S.pc & (PAGE - 1) : -1;
    const tb = this.tbl.tBodies[0] || this.tbl.createTBody();
    const top = this.params.off & ~15;
    const N = Math.min(96, Math.ceil((this.tbl.clientHeight || 300) / 18) + 8);
    let html = '';
    for (let r = 0; r < N; r++) {
      const off = (top + r * 16) & (PAGE - 1);
      let cells = '', asc = '';
      for (let k = 0; k < 16; k++) {
        const o = (off + k) & (PAGE - 1), v = pg[o];
        const cls = (S.wr && (S.wr[(page << PAGE_SHIFT) | o >> 3] >> (o & 7) & 1)) ? 'b smc' : 'b';
        cells += `<td class="${cls}${o === pcOff ? ' pc' : ''}" data-off="${o}">${v.toString(16).padStart(2, '0')}</td>`;
        asc += v >= 32 && v < 127 ? String.fromCharCode(v) : '.';
      }
      html += `<tr${off <= pcOff && pcOff < off + 16 ? ' class="pc"' : ''}><td class="addr">${pageShort(page)}:${off.toString(16).padStart(4, '0')}</td>${cells}<td class="ch">${asc.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</td></tr>`;
    }
    tb.innerHTML = html;
    this.setFoot(`<span>${pageName(page)}</span><span>off <b>${hex(top).slice(1)}</b></span>${page >= S.ramPages ? T('<span class="dim">ПЗУ — только чтение</span>') : T('<span class="dim">двойной щелчок по байту — правка</span>')}`);
  }
}
