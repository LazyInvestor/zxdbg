import { T } from '../../i18n.js';
// Экран ZX Spectrum: растр с положением луча, «остановиться на строке» кликом, метки строк, скриншот.
import { S, settings, $, h, on, emit, send, hex, W, H, download, showMenu, toast, clamp, padN, icon, esc } from '../core.js';
import { WM } from '../wm.js';
import { DISP_X, DISP_Y, LINE_T } from '../../consts.js';
import { View } from '../view.js';
import { ZX_ROWS, ZX_KEYS, LEGENDS, legendText, keySeq, blockQuads, SPACE, ENTER, physToZX } from '../../keys.js';

// клавиатура ZX Spectrum: матрица, легенды и последовательности нажатий — keys.js; здесь только экранная кнопочная
// мс: подготовительный шаг (Caps Shift + Symbol Shift, Caps Shift + 9) держится и отпускается перед клавишей, а её
// минимум удержания больше обычного — ПЗУ должно увидеть нажатие в двух опросах подряд и успеть заметить отпускание
const SEQ_HOLD = 90, SEQ_GAP = 60;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isTyping = e => { const t = e.target; return !!t && ((t.tagName === 'INPUT' && !/^(checkbox|radio|range|file|button)$/.test(t.type)) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); };

export class ScreenView extends View {
  static TYPE = 'screen'; static get TITLE() { return T('Экран'); } static ICON = 'monitor'; static INK = 'var(--green)'; static SINGLE = true;
  static SIZE = { w: 420, h: 330 };
  static DEFAULTS = { zoom: 0, kbd: false, capture: false };      // zoom 0 — по размеру окна; kbd — экранная клавиатура; capture — физические клавиши → машине

  constructor(params) {
    super(params);
    this.marks = [];
    this.keysDown = new Map();                                     // id → комбинация [row, bit]
    this.keyTime = new Map(); this.keyTimers = new Map();          // физические: время нажатия и отложенное отпускание
    this.latch = new Set(); this.keysOff = false;                  // защёлкнутые CS/SS экранной клавиатуры; keysOff — клавиатуру машине отключили кнопкой (до следующего фокуса экрана)
    this._focusAt = -1e9; this._pauseHintAt = -1e9;                // _focusAt — когда окно экрана получило фокус (нужно кнопке: её щелчок сам даёт фокус)
  }
  // клавиатура идёт машине, когда это включено кнопкой (всегда) или когда окно экрана в фокусе (как в эмуляторе: щёлкнул экран — печатаешь машине,
  // щёлкнул другое окно — отладчику); keysOff — выключили кнопкой при текущем фокусе
  get keysToMachine() { return !!this.params.capture || (WM.focused === this && !this.keysOff); }
  // кнопка обновляется на месте: щелчок по ней при нефокусированном экране сначала даёт фокус (и это событие), и перерисовка
  // панели при pointerdown съела бы сам click
  syncKeys() {
    if (!this.keysToMachine) this.releaseAll();
    if (this.capEl) { this.capEl.classList.toggle('on', this.keysToMachine); this.capEl.querySelector('span').textContent = this.keysToMachine ? T('клавиатура → машине') : T('клавиатура → отладчику'); }
    if (this.visible) this.draw(); else this.syncOsd(); WM.tickTitles();
  }
  // точка щелчка в координатах окна экрана (320×240): пиксель и масштаб
  pos(e) {
    const r = this.cv.getBoundingClientRect(), s = r.width / W;
    return { x: Math.floor((e.clientX - r.left) / s), y: Math.floor((e.clientY - r.top) / s), s };
  }
  // запустить машину до строки развёртки под точкой: Shift+щелчок, двойной щелчок или правая кнопка → меню
  runToScanline(e) {
    const p = this.pos(e), sx = p.x - DISP_X, sy = p.y - DISP_Y;
    if (sx < 0 || sx > 255 || sy < 0 || sy > 191) return;
    const line = S.screenLine + sy, off = sx * 4;
    send('raster', { line, off });
    toast(T("запуск до строки {0}, такт {1}", (line), (line * LINE_T + off)));
  }
  // ---------- клавиатура ----------
  press(id, combo) { this.keysDown.set(id, combo); this.keyTime.set(id, performance.now()); this.flushKeys(); }
  // отпустить; клавиша держится минимум min мс (по умолчанию 45 — 2 кадра) — иначе машина между опросами не увидит
  // нажатие (и слишком быстрый щелчок по экранной клавиатуре тоже); физические — только пока клавиатура отдана машине
  release(id, min = 45) {
    const t = this.keyTime.get(id);
    const go = () => { this.keyTime.delete(id); if (this.keysDown.delete(id)) this.flushKeys(); };
    if (t !== undefined && (id.startsWith('vk:') || this.keysToMachine)) { const wait = min - (performance.now() - t); if (wait > 0) { clearTimeout(this.keyTimers.get(id)); this.keyTimers.set(id, setTimeout(go, wait)); return; } }
    go();
  }
  releaseAll() { if (this.keysDown.size) { this.keysDown.clear(); this.flushKeys(); } }
  flushKeys() {
    const m = [255, 255, 255, 255, 255, 255, 255, 255];
    // физический Shift = Caps Shift, но как модификатор (Shift+= → «+», Shift+буква → ключевое слово) он Caps не требует;
    // иначе Caps+SS = вход в Extended-режим и знак теряется — подмешиваем Caps, только если его ждёт другая зажатая клавиша
    let shift = null, needCS = false;
    const combos = [];
    for (const [id, combo] of this.keysDown) { if (/^k:Shift/.test(id)) shift = combo; else { combos.push(combo); if (combo.some(([r, b]) => r === 0 && b === 0)) needCS = true; } }
    for (const combo of combos) for (const [r, b] of combo) m[r] &= ~(1 << b) & 255;
    if (shift && (needCS || !combos.length)) for (const [r, b] of shift) m[r] &= ~(1 << b) & 255;
    send('keys', { matrix: m }).catch(() => {});
    if (this.kbdEl) for (const el of this.kbdEl.querySelectorAll('[data-k]')) el.classList.toggle('down', this.keysDown.has('vk:' + el.dataset.k) || this.keysDown.has('vk:latch:' + el.dataset.k));
  }
  // щелчок по легенде: машина получает последовательность нажатий (E-режим — сначала Caps Shift + Symbol Shift, графика —
  // Caps Shift + 9; отпустить, затем клавиша). Последняя клавиша держится, пока кнопка под пальцем; отпустили раньше —
  // нажмётся и отпустится сама. Защёлкнутые CS/SS снимаются: иначе E-режим + буква превратился бы в E-режим + Caps Shift
  async seqTap(el, steps) {
    const id = 'vk:' + el.dataset.k;                  // с префиксом vk: — как у обычных клавиш экранной клавиатуры: release держит её не меньше минимума
    const token = Symbol(), kid = id + ':p' + (this.seqN++);
    this.seqTok.set(el, token);
    let up = false;
    const onUp = () => { up = true; removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onUp); };
    addEventListener('pointerup', onUp); addEventListener('pointercancel', onUp);
    for (const m of this.latch) this.release('vk:latch:' + m);
    this.latch.clear();
    el.classList.add('seq');
    for (const step of steps.slice(0, -1)) {
      this.press(kid, step); await sleep(SEQ_HOLD); this.release(kid, 0); await sleep(SEQ_GAP);
      if (this.seqTok.get(el) !== token || !el.isConnected) { el.classList.remove('seq'); return; }
    }
    el.classList.remove('seq');
    removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onUp);
    this.press(id, steps[steps.length - 1]);
    const done = () => { this.release(id, SEQ_HOLD); removeEventListener('pointerup', done); removeEventListener('pointercancel', done); };
    if (up) done(); else { addEventListener('pointerup', done); addEventListener('pointercancel', done); }
  }
  // экранная клавиатура — как на корпусе Spectrum+: серые клавиши с настоящими легендами (keys.js), вокруг них красные и жёлтые
  // надписи с корпуса — их тоже можно нажать, и машина получит то самое сочетание. Сетка 10 × 14: над цифрами ряд цветов и ряд
  // функций Caps Shift, под ними — слова 128K BASIC; у каждого ряда букв — жёлтый ряд E-режима, клавиши и красный ряд ключевых слов
  buildKbd() {
    this.kbdEl = h('div.vkbd' + (this.params.kbd ? '' : '.hidden'));
    this.seqTok = new Map(); this.seqN = 0;
    let n = 0;
    const uid = el => { el.dataset.k = 'u' + n++; return el; };
    const down = (el, fn) => { el.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); fn(); }); return el; };
    // обычная клавиша: держится, пока кнопка под пальцем; защёлкнутые CS/SS действуют на неё и снимаются с отпусканием
    const plain = (el, combo) => down(el, () => {
      const id = el.dataset.k;
      this.press('vk:' + id, combo);
      const up = () => { this.release('vk:' + id); for (const m of this.latch) this.release('vk:latch:' + m); this.latch.clear(); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
      addEventListener('pointerup', up); addEventListener('pointercancel', up);
    });
    // CS/SS защёлкиваются: щёлкнули — держится до следующей клавиши (как на экранной клавиатуре телефона)
    const latch = el => down(el, () => {
      const id = el.dataset.k;
      if (this.latch.has(id)) { this.latch.delete(id); this.release('vk:latch:' + id); }
      else { this.latch.add(id); this.press('vk:latch:' + id, [ZX_KEYS[id]]); }
      this.flushKeys();
    });
    const seq = (el, steps) => down(uid(el), () => this.seqTap(el, steps));
    // row / col — клетка сетки (от 1); span — сколько рядов занимает; full — вся ширина
    const place = (el, row, col, span = 1, full = false) => { el.style.gridRow = span > 1 ? `${row} / ${row + span}` : String(row); el.style.gridColumn = full ? '1 / -1' : String(col); return el; };
    // надпись вокруг клавиши: click — последовательность, которую она нажимает; без click — просто подпись
    const legend = (cls, text, title, click) => click ? seq(h('div.lg.' + cls, { text, title }), click()) : h('div.lg.' + cls + (title ? '' : '.off'), { text, title: title || undefined });
    // блок графики 2 × 2: закрашенные квадраты знака, остальные — светлые
    const block = code => '<svg width="12" height="12" viewBox="0 0 12 12">' + blockQuads(code).map((on, i) => `<rect x="${(i & 1) * 7}" y="${(i >> 1) * 7}" width="5" height="5" rx="1" fill="${on ? 'currentColor' : 'rgba(0,0,0,.13)'}"/>`).join('') + '</svg>';
    const [digits, qwerty, home, bottom] = ZX_ROWS;
    // --- цифры: над ними цвета (E-режим: PAPER n) и функции Caps Shift, на клавише — цифра, знак Symbol Shift и блок графики, под ними — слова 128K
    digits.forEach((d, i) => {
      const l = LEGENDS[d], num = d === '0' ? 0 : +d;
      this.kbdEl.append(place(legend('cs', l.csName, T('Caps Shift + {0}: {1}', (d), (l.csName)), () => keySeq(d, 'cs')), 2, i + 1));
      this.kbdEl.append(place(l.paper ? legend('e c' + num, l.paper, T('E-режим + {0}: PAPER {1} — бумага цвета «{2}»; с Caps Shift — INK {1}', (d), (num), (l.paper)), () => keySeq(d, 'e')) : h('div.lg.off'), 1, i + 1));
      const cap = h('div.k.d', { title: T('{0} — цифра; Symbol Shift + {0} — «{1}»; Caps Shift + {0} — {2}', (d), (legendText(l.ss)), (l.csName)) });
      cap.append(h('b', { text: d }));
      cap.append(seq(h('i.z.ss', { text: legendText(l.ss), title: T('Symbol Shift + {0} — «{1}»', (d), (legendText(l.ss))) }), keySeq(d, 'ss')));
      if (l.g !== null) cap.append(seq(h('i.z.g', { html: block(d === '8' ? 0x8F : l.g), title: T('Графика: Caps Shift + 9, отпустить, затем {0}', (d)) }), keySeq(d, d === '8' ? 'gs' : 'g')));
      this.kbdEl.append(place(plain(uid(cap), [ZX_KEYS[d]]), 3, i + 1));
      this.kbdEl.append(place(h('div.lg.tok', { text: l.tok128, title: T('{0} — ключевое слово 128K BASIC: на 128K набирается по буквам, на 48K такой команды нет', (l.tok128)) }), 4, i + 1));
    });
    // --- ряд букв: жёлтые легенды E-режима, клавиши со знаками Symbol Shift, красные ключевые слова (то же нажатие, что и клавиша)
    const letters = (ids, top) => ids.forEach((id, i) => {
      const l = LEGENDS[id], tip = T('{0}: в K-режиме — ключевое слово {1}, в L-режиме — буква, с Caps Shift — заглавная', (id), (legendText(l.k)));
      this.kbdEl.append(place(legend('e', legendText(l.e), T('E-режим (Caps Shift + Symbol Shift, отпустить) + {0} — {1}', (id), (legendText(l.e))), () => keySeq(id, 'e')), top, i + 1));
      const cap = h('div.k.l', { title: tip });
      cap.append(h('b', { text: id }), seq(h('i.z.ss', { text: legendText(l.ss), title: T('Symbol Shift + {0} — «{1}»', (id), (legendText(l.ss))) }), keySeq(id, 'ss')));
      this.kbdEl.append(place(plain(uid(cap), [ZX_KEYS[id]]), top + 1, i + 1));
      this.kbdEl.append(place(plain(uid(h('div.lg.kw', { text: legendText(l.k), title: tip })), [ZX_KEYS[id]]), top + 2, i + 1));
    });
    letters(qwerty, 5);
    letters(home.slice(0, 9), 8);
    letters(bottom.slice(1, 8), 11);
    // --- служебные клавиши: Enter (в три ряда высотой), Caps Shift, Symbol Shift, Break Space
    this.kbdEl.append(place(plain(uid(h('div.k.e', { text: 'ENTER', title: 'Enter' })), [ENTER]), 8, 10, 3));
    const mod = (id, lines, title) => { const el = h('div.k.m', { title }, ...lines.map(t => h('b', { text: t }))); el.dataset.k = id; return latch(el); };
    this.kbdEl.append(place(mod('CS', ['CAPS', 'SHIFT'], T('Caps Shift — защёлкивается щелчком и держится до следующей клавиши')), 11, 1, 3));
    this.kbdEl.append(place(mod('SS', ['SYMBOL', 'SHIFT'], T('Symbol Shift — защёлкивается щелчком и держится до следующей клавиши')), 11, 9, 3));
    // Break Space: пробел — вся клавиша, слово BREAK — его уголок (Caps Shift + Space)
    const sp = h('div.k.m', { title: T('Space — пробел; BREAK — уголок клавиши') }, h('b', { text: 'SPACE' }));
    sp.append(seq(h('i.z.brk', { text: 'BREAK', title: T('BREAK (Caps Shift + Space): остановить программу, листинг, загрузку') }), keySeq('SPACE', 'brk')));
    this.kbdEl.append(place(plain(uid(sp), [SPACE]), 11, 10, 3));
    this.kbdEl.append(place(h('div.khint', { text: T('надписи вокруг клавиш тоже нажимаются · CS и SS защёлкиваются щелчком и держатся до следующей клавиши · машина должна быть запущена') }), 14, 1, 1, true));
    return this.kbdEl;
  }
  init() {
    this.wrap = h('div.screen-wrap');
    this.cv = h('canvas', { width: W, height: H });
    this.buf = document.createElement('canvas'); this.buf.width = W; this.buf.height = H;
    this.line = h('div.raster-line.hidden');
    this.markEl = h('div.raster-marks');
    this.tip = h('div.raster-tip.hidden');
    this.wrap.append(this.cv, this.line, this.markEl, this.tip);
    // таблички состояния в углу экрана — чтобы было видно, почему клавиши «не работают»: машина остановлена или клавиатура не ей
    this.osdRun = h('button', { type: 'button', html: icon('play', 11) + '<span>F5</span>', title: T('Запустить машину (F5)'), on: { click: e => { e.stopPropagation(); send('run').catch(() => {}); } } });
    this.osdPause = h('div.chip.pause', {}, h('span', { text: '⏸ ' + T('машина остановлена') }), this.osdRun);
    this.osdKeys = h('div.chip.keys', {}, h('span', { text: '⌨ ' + T('клавиатура → машине') }));
    // в памяти ничего нет — после перезагрузки страницы экран и регистры выглядят как обычно, и не понять, что машина пустая
    this.osdEmpty = h('button.chip.empty', { type: 'button', html: icon('folder-open', 11) + '<span>' + esc(T('ничего не загружено — открыть файл')) + '</span>', title: T('Память машины пуста: файл ещё не открывали. Открыть: Ctrl+O или перетащите файл в окно'),
      on: { click: e => { e.stopPropagation(); emit('pick-files'); } } });
    this.wrap.append(this.osd = h('div.screen-osd', {}, this.osdPause, this.osdKeys, this.osdEmpty));
    this.bar = h('div.view-toolbar');
    this.body.append(this.bar, this.wrap, this.buildKbd());
    this._onKey = e => {
      if (!this.keysToMachine || e.ctrlKey || e.metaKey || isTyping(e) || $('#modal') && !$('#modal').classList.contains('hidden')) return;
      const combo = physToZX(e);
      if (!combo) return;
      e.preventDefault(); e.stopPropagation();
      if (e.type === 'keydown') {
        if (!e.repeat) this.press('k:' + e.code, combo);
        // на остановленной машине клавиши уходят в матрицу, но их никто не читает — сказать об этом один раз
        if (!S.running && performance.now() - this._pauseHintAt > 4000) { this._pauseHintAt = performance.now(); toast(T('машина остановлена и клавиатуру не читает — запуск: F5 или ▶ над экраном')); }
      } else this.release('k:' + e.code);
    };
    this._onBlur = () => this.releaseAll();
    document.addEventListener('keydown', this._onKey, true);
    document.addEventListener('keyup', this._onKey, true);
    addEventListener('blur', this._onBlur);
    // высота области экрана меняется вместе с панелью/подвалом окна — следим именно за ней
    this._ro2 = new ResizeObserver(() => { if (this.visible) this.layout(); });
    this._ro2.observe(this.wrap);
    this.cv.addEventListener('mousemove', e => {
      const p = this.pos(e), sx = p.x - DISP_X, sy = p.y - DISP_Y;
      if (sx < 0 || sx > 255 || sy < 0 || sy > 191) { this.tip.classList.add('hidden'); return; }
      const line = S.screenLine + sy, t = line * LINE_T + sx * 4 + (sx < 32 ? 24 : 0) * 0;
      const addr = 0x4000 + ((sy & 0xC0) << 5) + ((sy & 7) << 8) + ((sy >> 3) & 7) * 32 + (sx >> 2);
      this.tip.textContent = T("строка {0} · T {1} · пиксель адрес ${2} · атрибут ${3}", (line), (t), (addr.toString(16)), ((0x5800 + (sy >> 3) * 32 + (sx >> 3)).toString(16)));
      this.tip.classList.remove('hidden');
      this.tip.style.left = clamp(p.x, 0, W - 230) * p.s + 'px'; this.tip.style.top = Math.max(0, p.y - 24) * p.s + 'px';
    });
    this.cv.addEventListener('mouseleave', () => this.tip.classList.add('hidden'));
    // щелчок по экрану — как во всяком эмуляторе: фокус и клавиатура машине (панель под курсором даёт фокус сама). Остановка на
    // строке развёртки — только с модификатором или двойным щелчком: обычный щелчок машину не останавливает
    this.cv.addEventListener('click', e => {
      if (e.shiftKey || e.ctrlKey || e.metaKey) return this.runToScanline(e);
      if (this.keysOff) { this.keysOff = false; this.syncKeys(); }
    });
    this.cv.addEventListener('dblclick', e => { e.preventDefault(); this.runToScanline(e); });
    this.cv.addEventListener('contextmenu', e => {
      e.preventDefault();
      const p = this.pos(e), sx = p.x - DISP_X, sy = p.y - DISP_Y, inside = sx >= 0 && sx <= 255 && sy >= 0 && sy <= 191;
      const line = S.screenLine + Math.max(0, sy), off = Math.max(0, sx) * 4;
      showMenu([
        inside && { label: T("Запустить до строки {0} (такт {1})", (line), (line * LINE_T + off)), on: () => send('raster', { line, off }) },
        inside && { label: this.marks.some(m => m.line === line && m.off === off) ? T('Убрать метку') : T('Пометить строку (метка на растре)'), on: () => { const i = this.marks.findIndex(m => m.line === line && m.off === off); if (i >= 0) this.marks.splice(i, 1); else this.marks.push({ line, off }); this.drawMarks(); } },
        this.marks.length && { label: T('Запустить до ближайшей метки'), on: () => { const cur = S.t; let best = null; for (const m of this.marks) { const t = m.line * LINE_T + m.off; if (best === null || (t > cur && (best.t <= cur || t < best.t))) best = { ...m, t }; } if (best) send('raster', { line: best.line, off: best.off }); } },
        this.marks.length && { label: T('Очистить метки'), on: () => { this.marks = []; this.drawMarks(); } },
        { sep: true },
        { label: T('Сохранить экран PNG'), on: () => this.png() },
        { label: T('Сохранить кадр с рамкой PNG'), on: () => this.png(true) },
        { sep: true },
        { hd: T('Масштаб') },
        ...[0, 1, 2, 3, 4].map(z => ({ label: z ? `×${z}` : T('по размеру окна'), check: this.params.zoom === z, on: () => { this.params.zoom = z; this.layout(); } })),
      ], e.clientX, e.clientY);
    });
    this._offs = [
      on('frame', () => this.draw()),
      on('state', () => { this.syncOsd(); this.draw(); }),
      on('load', () => { this.marks = []; this.drawMarks(); this.syncOsd(); }),
      // фокус перешёл на экран: клавиатура — машине (и щелчок, которым это случилось, только фокусирует); ушёл с экрана — отладчику
      on('focus', v => { if (v === this) { this.keysOff = false; this._focusAt = performance.now(); } else if (!this.params.capture) this.releaseAll(); this.syncKeys(); }),
    ];
    this.buildBar();
  }
  destroy() {
    // удерживаемые клавиши отпускаем и отменяем отложенные отпускания: keyup после закрытия окна уже не придёт
    for (const t of this.keyTimers.values()) clearTimeout(t);
    this.keyTimers.clear(); this.keyTime.clear(); this.latch.clear();
    this.releaseAll();
    for (const f of this._offs || []) f(); if (this._ro2) this._ro2.disconnect(); document.removeEventListener('keydown', this._onKey, true); document.removeEventListener('keyup', this._onKey, true); removeEventListener('blur', this._onBlur);
  }
  show() { this.visible = true; this.layout(); this.syncOsd(); this.draw(); }
  // таблички в углу экрана — и для спрятанного за вкладкой окна: «машина остановлена», «клавиатура → машине», «ничего не загружено»
  syncOsd() {
    if (!this.osd) return;
    this.osdPause.classList.toggle('hidden', !!S.running);
    this.osdKeys.classList.toggle('hidden', !this.keysToMachine);
    this.osdEmpty.classList.toggle('hidden', !!S.loadedInfo);
  }
  resized() { this.layout(); this.draw(); }
  get subtitle() { return T("рамка {0} · {1}{2}", (S.border), (S.running ? T('выполняется') : T('остановлен')), (this.keysToMachine ? T(' · клавиатура → машине') : '')); }
  buildBar() {
    this.bar.innerHTML = '';
    const zb = (txt, z, title) => h('button', { type: 'button', text: txt, title, class: (this.params.zoom || 0) === z ? 'on' : '',
      on: { click: () => { this.params.zoom = z; this.layout(); this.draw(); this.buildBar(); } } });
    const tgl = (key, html, title) => h('button', { type: 'button', html, title, class: this.params[key] ? 'on' : '',
      on: { click: () => { this.params[key] = !this.params[key]; this.buildBar(); this.layout(); this.draw(); if (key === 'kbd') { this.kbdEl.classList.toggle('hidden', !this.params.kbd); if (this.params.kbd) { WM.grow(this, 540, 600); WM.fit(this, 500, 580); } } WM.tickTitles(); } } });   // клавиатура открыта — окну и панели должно хватить места
    // клавиатура: включена — «заклёпка» (всегда машине), выключена — по фокусу окна; выключают при включённой — до следующего фокуса экрана
    const capBtn = this.capEl = h('button', { type: 'button', html: icon('keyboard', 13) + '<span>' + (this.keysToMachine ? T('клавиатура → машине') : T('клавиатура → отладчику')) + '</span>', class: this.keysToMachine ? 'on' : '',
      title: T('Передавать физическую клавиатуру машине (LOAD "", RUN…). Когда окно экрана в фокусе, клавиатура и так идёт машине; щёлкните другое окно — она вернётся отладчику. Кнопка: включить постоянно или выключить. Буквы — с Caps Shift, Shift+буква — ключевое слово, Alt — Symbol Shift, стрелки — Caps Shift + 5–8, Esc — BREAK; Ctrl/⌘ — у отладчика'),
      // щелчок по кнопке, когда экран не в фокусе, сначала фокусирует экран — и «по фокусу» клавиатура уже машине; смотрим,
      // какой она была до этого щелчка: выключена — включить («заклёпка»), заклёпка — снять, по фокусу — выключить до следующего фокуса
      on: { click: () => {
        const pinned = !!this.params.capture, wasOn = pinned || (WM.focused === this && !this.keysOff && performance.now() - this._focusAt > 500);
        if (!wasOn) { this.params.capture = true; this.keysOff = false; }
        else if (pinned) { this.params.capture = false; this.keysOff = WM.focused === this; }
        else this.keysOff = true;
        this.syncKeys();
      } } });
    this.bar.append(zb(T('Вписать'), 0, T('Масштаб по размеру окна')), zb('1×', 1, T('Масштаб 1:1')), zb('2×', 2, T('Масштаб 2:1')), zb('3×', 3, T('Масштаб 3:1')), h('span.grow'),
      h('span.hint', { text: T('щелчок — клавиатура машине · Shift+щелчок или двойной — остановка на строке развёртки · правая кнопка — меню') }),
      capBtn,
      tgl('kbd', icon('key-round', 13), T('Экранная клавиатура ZX Spectrum как на корпусе: клавиши и надписи вокруг них нажимаются мышью (E-режим и графика — одним щелчком по жёлтой надписи или квадрату); CS и SS защёлкиваются щелчком и держатся до следующей клавиши; BREAK — красный уголок клавиши SPACE')),
      h('button', { type: 'button', html: icon('image-down', 13) + '<span>PNG</span>', title: T('Сохранить экран (без рамки)'), on: { click: () => this.png(false) } }));
  }
  layout() {
    const r = this.wrap.getBoundingClientRect(), W2 = r.width, H2 = r.height;
    let s = Math.min(W2 / W, H2 / H);
    if (this.params.zoom) s = this.params.zoom; else if (s >= 2) s = Math.floor(s);
    this.scale = s;
    Object.assign(this.cv.style, { width: W * s + 'px', height: H * s + 'px' });
    const wr = this.cv.getBoundingClientRect(), pr = this.wrap.getBoundingClientRect();
    Object.assign(this.line.style, { left: wr.left - pr.left + DISP_X * s + 'px', width: 256 * s + 'px' });
    Object.assign(this.markEl.style, { left: wr.left - pr.left + DISP_X * s + 'px', width: 256 * s + 'px', top: wr.top - pr.top + DISP_Y * s + 'px', height: 192 * s + 'px' });
    this.drawMarks();
  }
  draw() {
    if (!this.visible || !S.frameImg) return;
    this.bctx = this.bctx || this.buf.getContext('2d');
    this.bctx.putImageData(S.frameImg, 0, 0);
    const g = this.cv.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, W, H);
    g.drawImage(this.buf, 0, 0);
    // луч
    const s = this.scale || 1, row = S.t / LINE_T - S.screenLine;
    if (settings.beam && row >= 0 && row < 192) { this.line.classList.remove('hidden'); this.line.style.top = row * s + 'px'; } else this.line.classList.add('hidden');
    this.syncOsd();
    this.setFoot(T("frame <b>{0}</b> · T <b>{1}</b> · строка <b>{2}</b>/{3} · рамка <b>{4}</b>{5}{6}", (padN(S.frame, 7)), (padN(S.t, 5)), (padN(Math.floor(S.t / LINE_T), 3)), (S.lines), (S.border), (S.tape && S.tape.playing ? T(' · ▶ лента') : ''), (S.disk ? T(' · диск') : '')));
  }
  drawMarks() {
    const s = this.scale || 1;
    this.markEl.innerHTML = '';
    for (const m of this.marks) { const row = m.line - S.screenLine; if (row < 0 || row > 191) continue; this.markEl.append(h('i', { style: { top: row * s + 'px', left: m.off / 4 * s + 'px', width: Math.max(3, s) + 'px', height: Math.max(2, s) + 'px' } })); }
  }
  png(withBorder = false) {
    const c = document.createElement('canvas');
    if (withBorder) { c.width = W; c.height = H; c.getContext('2d').drawImage(this.buf, 0, 0); }
    else { c.width = 256; c.height = 192; c.getContext('2d').drawImage(this.buf, DISP_X, DISP_Y, 256, 192, 0, 0, 256, 192); }
    c.toBlob(b => download(`screen_${S.frame}.png`, b, 'image/png'));
  }
}
