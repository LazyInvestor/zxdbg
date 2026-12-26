import { T } from '../../i18n.js';
// Окно «Клавиатура» — экранная клавиатура ZX Spectrum как на корпусе Spectrum+: отдельное плавающее окно, его можно
// перетащить к экрану или на второй монитор, а размер окна задаёт масштаб всей клавиатуры. Серые клавиши с настоящими
// легендами (keys.js), вокруг них красные и жёлтые надписи с корпуса — их тоже можно нажать, и машина получит то самое
// сочетание. Что сейчас нажато — в zxkeys.js; физические клавиши подсвечивают те же кнопки.
import { S, h, on, send, toast } from '../core.js';
import { View } from '../view.js';
import { ZX_ROWS, ZX_KEYS, LEGENDS, legendText, keySeq, blockQuads, SPACE, ENTER } from '../../keys.js';
import { ZXK } from '../zxkeys.js';

export class KbdView extends View {
  static TYPE = 'kbd'; static get TITLE() { return T('Клавиатура'); } static ICON = 'keyboard'; static INK = 'var(--yellow)'; static SINGLE = true;
  static FLOAT = true;                                   // открывается плавающим окном у экрана; в док перетаскивается за вкладку
  static SIZE = { w: 485, h: 334 };                      // естественный размер клавиатуры (483 × 262, масштаб 1), заголовок окна и подсказка под ней
  static DEFAULTS = {};
  constructor(params) { super(params); this._pauseAt = -1e9; }
  get subtitle() { return S.running ? '' : T('машина остановлена — F5'); }
  init() {
    this.body.append(this.build());
    this.kw = this.kbdEl.offsetWidth; this.kh = this.kbdEl.offsetHeight;     // естественный размер (масштаб 1) — от него считается масштаб
    this._offs = [on('zxkeys', () => this.syncDown()), on('state', () => this.footHint())];
    this.syncDown(); this.footHint();
  }
  destroy() { ZXK.releaseVk(); for (const f of this._offs || []) f(); }     // pointerup по кнопкам закрытого окна уже не придёт
  // размер окна задаёт масштаб всей клавиатуры: она вписывается целиком, пропорции — как на корпусе
  resized() {
    if (!this.kw) return;
    this.kbdEl.style.zoom = Math.max(0.4, Math.min(this.body.clientWidth / this.kw, this.body.clientHeight / this.kh));
  }
  footHint() {
    this.setFoot(S.running ? T('клавиши и надписи нажимаются · CS и SS держатся до следующей клавиши') : T('машина остановлена — клавиатуру не читает · F5 — запустить'));
  }
  syncDown() {
    const held = ZXK.held();
    for (const el of this.kbdEl.querySelectorAll('[data-k]')) el.classList.toggle('down', held.has(el.dataset.k) || held.has(el.dataset.zx));
  }
  menu() {
    return [S.running ? { label: T('Остановить машину'), on: () => send('pause').catch(() => {}) } : { label: T('Запустить машину (F5)'), on: () => send('run').catch(() => {}) }];
  }
  // клавиатура — как на корпусе Spectrum+: сетка 10 × 13. Над цифрами ряд цветов и ряд функций Caps Shift, под ними —
  // слова 128K BASIC; у каждого ряда букв — жёлтый ряд E-режима, клавиши и красный ряд ключевых слов
  build() {
    let n = 0;
    const uid = el => { el.dataset.k = 'u' + n++; return el; };
    const zx = (el, id) => { el.dataset.zx = id; return el; };                // клавиша ZX: подсветка от физической клавиатуры
    // щелчок по кнопке на остановленной машине ничего не даёт — сказать об этом один раз
    const down = (el, fn) => { el.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); if (!S.running && performance.now() - this._pauseAt > 4000) { this._pauseAt = performance.now(); toast(T('машина остановлена и клавиатуру не читает — запуск: F5 или ▶ над экраном')); } fn(); }); return el; };
    // обычная клавиша: держится, пока кнопка под пальцем; защёлкнутые CS/SS действуют на неё и снимаются с отпусканием
    const plain = (el, combo) => down(el, () => {
      const id = el.dataset.k;
      ZXK.press('vk:' + id, combo);
      const up = () => { ZXK.release('vk:' + id); for (const m of ZXK.latch) ZXK.release('vk:latch:' + m); ZXK.latch.clear(); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
      addEventListener('pointerup', up); addEventListener('pointercancel', up);
    });
    // CS/SS защёлкиваются: щёлкнули — держится до следующей клавиши (как на экранной клавиатуре телефона)
    const latch = el => down(el, () => {
      const id = el.dataset.k;
      if (ZXK.latch.has(id)) { ZXK.latch.delete(id); ZXK.release('vk:latch:' + id); }
      else { ZXK.latch.add(id); ZXK.press('vk:latch:' + id, [ZX_KEYS[id]]); }
      ZXK.flush();
    });
    const seq = (el, steps) => down(uid(el), () => ZXK.seqTap(el, steps));
    // row / col — клетка сетки (от 1); span — сколько рядов занимает
    const place = (el, row, col, span = 1) => { el.style.gridRow = span > 1 ? `${row} / ${row + span}` : String(row); el.style.gridColumn = String(col); return el; };
    // надпись вокруг клавиши: click — последовательность, которую она нажимает; без click — просто подпись
    const legend = (cls, text, title, click) => click ? seq(h('div.lg.' + cls, { text, title }), click()) : h('div.lg.' + cls + (title ? '' : '.off'), { text, title: title || undefined });
    // блок графики 2 × 2: закрашенные квадраты знака, остальные — светлые
    const block = code => '<svg width="12" height="12" viewBox="0 0 12 12">' + blockQuads(code).map((on, i) => `<rect x="${(i & 1) * 7}" y="${(i >> 1) * 7}" width="5" height="5" rx="1" fill="${on ? 'currentColor' : 'rgba(0,0,0,.13)'}"/>`).join('') + '</svg>';
    const K = this.kbdEl = h('div.vkbd');
    const [digits, qwerty, home, bottom] = ZX_ROWS;
    // --- цифры: над ними цвета (E-режим: PAPER n) и функции Caps Shift, на клавише — цифра, знак Symbol Shift и блок графики, под ними — слова 128K
    digits.forEach((d, i) => {
      const l = LEGENDS[d], num = d === '0' ? 0 : +d;
      K.append(place(legend('cs', l.csName, T('Caps Shift + {0}: {1}', (d), (l.csName)), () => keySeq(d, 'cs')), 2, i + 1));
      K.append(place(l.paper ? legend('e c' + num, l.paper, T('E-режим + {0}: PAPER {1} — бумага цвета «{2}»; с Caps Shift — INK {1}', (d), (num), (l.paper)), () => keySeq(d, 'e')) : h('div.lg.off'), 1, i + 1));
      const cap = zx(h('div.k.d', { title: T('{0} — цифра; Symbol Shift + {0} — «{1}»; Caps Shift + {0} — {2}', (d), (legendText(l.ss)), (l.csName)) }), d);
      cap.append(h('b', { text: d }));
      cap.append(seq(h('i.z.ss', { text: legendText(l.ss), title: T('Symbol Shift + {0} — «{1}»', (d), (legendText(l.ss))) }), keySeq(d, 'ss')));
      if (l.g !== null) cap.append(seq(h('i.z.g', { html: block(d === '8' ? 0x8F : l.g), title: T('Графика: Caps Shift + 9, отпустить, затем {0}', (d)) }), keySeq(d, d === '8' ? 'gs' : 'g')));
      K.append(place(plain(uid(cap), [ZX_KEYS[d]]), 3, i + 1));
      K.append(place(h('div.lg.tok', { text: l.tok128, title: T('{0} — ключевое слово 128K BASIC: на 128K набирается по буквам, на 48K такой команды нет', (l.tok128)) }), 4, i + 1));
    });
    // --- ряд букв: жёлтые легенды E-режима, клавиши со знаками Symbol Shift, красные ключевые слова (то же нажатие, что и клавиша)
    const letters = (ids, top) => ids.forEach((id, i) => {
      const l = LEGENDS[id], tip = T('{0}: в K-режиме — ключевое слово {1}, в L-режиме — буква, с Caps Shift — заглавная', (id), (legendText(l.k)));
      K.append(place(legend('e', legendText(l.e), T('E-режим (Caps Shift + Symbol Shift, отпустить) + {0} — {1}', (id), (legendText(l.e))), () => keySeq(id, 'e')), top, i + 1));
      const cap = zx(h('div.k.l', { title: tip }), id);
      cap.append(h('b', { text: id }), seq(h('i.z.ss', { text: legendText(l.ss), title: T('Symbol Shift + {0} — «{1}»', (id), (legendText(l.ss))) }), keySeq(id, 'ss')));
      K.append(place(plain(uid(cap), [ZX_KEYS[id]]), top + 1, i + 1));
      K.append(place(plain(uid(h('div.lg.kw', { text: legendText(l.k), title: tip })), [ZX_KEYS[id]]), top + 2, i + 1));
    });
    letters(qwerty, 5);
    letters(home.slice(0, 9), 8);
    letters(bottom.slice(1, 8), 11);
    // --- служебные клавиши: Enter (в три ряда высотой), Caps Shift, Symbol Shift, Break Space
    K.append(place(plain(uid(zx(h('div.k.e', { text: 'ENTER', title: 'Enter' }), 'ENTER')), [ENTER]), 8, 10, 3));
    const mod = (id, lines, title) => { const el = h('div.k.m', { title }, ...lines.map(t => h('b', { text: t }))); el.dataset.k = id; return el; };
    K.append(place(latch(mod('CS', ['CAPS', 'SHIFT'], T('Caps Shift — защёлкивается щелчком и держится до следующей клавиши'))), 11, 1, 3));
    K.append(place(latch(mod('SS', ['SYMBOL', 'SHIFT'], T('Symbol Shift — защёлкивается щелчком и держится до следующей клавиши'))), 11, 9, 3));
    // Break Space: пробел — вся клавиша, слово BREAK — его уголок (Caps Shift + Space)
    const sp = zx(h('div.k.m', { title: T('Space — пробел; BREAK — уголок клавиши') }, h('b', { text: 'SPACE' })), 'SPACE');
    sp.append(seq(h('i.z.brk', { text: 'BREAK', title: T('BREAK (Caps Shift + Space): остановить программу, листинг, загрузку') }), keySeq('SPACE', 'brk')));
    K.append(place(plain(uid(sp), [SPACE]), 11, 10, 3));
    return K;
  }
}
