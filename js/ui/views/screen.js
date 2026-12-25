import { T } from '../../i18n.js';
// Экран ZX Spectrum: растр с положением луча, «остановиться на строке» кликом, метки строк, скриншот.
import { S, settings, $, h, on, emit, send, hex, W, H, download, showMenu, toast, clamp, padN, icon, esc } from '../core.js';
import { WM } from '../wm.js';
import { DISP_X, DISP_Y, LINE_T } from '../../consts.js';
import { View } from '../view.js';

// ---------- клавиатура ZX Spectrum (матрица 8 строк × 5 бит; бит = 0 → нажата) ----------
const ZX_ROWS = [
  [['1', 3, 0], ['2', 3, 1], ['3', 3, 2], ['4', 3, 3], ['5', 3, 4], ['6', 4, 4], ['7', 4, 3], ['8', 4, 2], ['9', 4, 1], ['0', 4, 0]],
  [['Q', 2, 0], ['W', 2, 1], ['E', 2, 2], ['R', 2, 3], ['T', 2, 4], ['Y', 5, 4], ['U', 5, 3], ['I', 5, 2], ['O', 5, 1], ['P', 5, 0]],
  [['A', 1, 0], ['S', 1, 1], ['D', 1, 2], ['F', 1, 3], ['G', 1, 4], ['H', 6, 4], ['J', 6, 3], ['K', 6, 2], ['L', 6, 1], ['⏎', 6, 0]],
  [['CS', 0, 0], ['Z', 0, 1], ['X', 0, 2], ['C', 0, 3], ['V', 0, 4], ['B', 7, 4], ['N', 7, 3], ['M', 7, 2], ['SS', 7, 1], ['␣', 7, 0]],
];
const ZX_OF = {}; for (const row of ZX_ROWS) for (const [n, r, b] of row) ZX_OF[n] = [r, b];
const CS = [0, 0], SS = [7, 1];
// чего на клавиатуре ZX нет: стрелки — красные символы 5–8 с Caps Shift, BRK — BREAK (Caps Shift + Space)
const ZX_EXTRA = [['←', [CS, ZX_OF['5']]], ['↓', [CS, ZX_OF['6']]], ['↑', [CS, ZX_OF['7']]], ['→', [CS, ZX_OF['8']]], ['BRK', [CS, [7, 0]]]];
const ZX_ARROW_KEY = { '←': '5', '↓': '6', '↑': '7', '→': '8' };
// знаки — с Symbol Shift (как на настоящей клавиатуре ZX)
const ZX_PUNCT = { '"': 'P', ':': 'Z', ';': 'O', ',': 'N', '.': 'M', '/': 'V', '(': '9', ')': '0', '-': 'J', '+': 'K', '*': 'B', '=': 'L', '<': 'R', '>': 'T', '?': 'C', '£': '3' };
// физическая клавиша → комбинация клавиш ZX. Буква = Caps+буква (даёт букву в любом режиме ввода), Shift+буква = ключевое слово;
// Ctrl/⌘ остаются за отладчиком; Alt = Symbol Shift
export function physToZX(e) {
  const c = e.code || '';
  let m;
  if ((m = /^Key([A-Z])$/.exec(c))) return e.shiftKey ? [ZX_OF[m[1]]] : [CS, ZX_OF[m[1]]];
  if ((m = /^Digit(\d)$/.exec(c))) return [ZX_OF[m[1]]];
  if (c === 'Enter' || c === 'NumpadEnter') return [[6, 0]];
  if (c === 'Space') return [[7, 0]];
  if (c === 'Backspace') return [CS, ZX_OF['0']];                          // DELETE = CS+0
  if (c === 'Escape') return [CS, [7, 0]];                                   // BREAK
  if (c === 'ArrowUp') return [CS, ZX_OF['7']];                            // красные символы: 5 ←, 6 ↓, 7 ↑, 8 →
  if (c === 'ArrowDown') return [CS, ZX_OF['6']];
  if (c === 'ArrowLeft') return [CS, ZX_OF['5']];
  if (c === 'ArrowRight') return [CS, ZX_OF['8']];
  if (c === 'ShiftLeft' || c === 'ShiftRight') return [CS];
  if (c === 'AltLeft' || c === 'AltRight') return [SS];
  const p = ZX_PUNCT[e.key];
  return p ? [SS, ZX_OF[p]] : null;
}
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
  // отпустить; клавиша держится минимум 45 мс (2 кадра) — иначе машина между опросами не увидит нажатие (и слишком быстрый
  // щелчок по экранной клавиатуре тоже); физические — только пока клавиатура отдана машине
  release(id) {
    const t = this.keyTime.get(id);
    const go = () => { this.keyTime.delete(id); if (this.keysDown.delete(id)) this.flushKeys(); };
    if (t !== undefined && (id.startsWith('vk:') || this.keysToMachine)) { const wait = 45 - (performance.now() - t); if (wait > 0) { clearTimeout(this.keyTimers.get(id)); this.keyTimers.set(id, setTimeout(go, wait)); return; } }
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
  buildKbd() {
    this.kbdEl = h('div.vkbd' + (this.params.kbd ? '' : '.hidden'));
    const keyEl = (name, id, combo, ext = '') => {
      const k = h('div.k' + (/^(CS|SS|⏎|␣)$/.test(name) ? ' mod' : '') + ext, { 'data-k': id, text: name,
        title: name === 'CS' ? 'Caps Shift' : name === 'SS' ? 'Symbol Shift' : name === '⏎' ? 'Enter' : name === '␣' ? 'Space' : name === 'BRK' ? T('BREAK (Caps Shift + Space): остановить программу, листинг, загрузку')
          : ZX_ARROW_KEY[name] ? T('Caps Shift + {0}', (ZX_ARROW_KEY[name])) : name });
      k.addEventListener('pointerdown', e => {
        e.preventDefault();
        if (id === '0,0' || id === '7,1') {                        // CS/SS защёлкиваются: щёлкнули — держится до следующей клавиши (как на экранной клавиатуре телефона)
          if (this.latch.has(id)) { this.latch.delete(id); this.release('vk:latch:' + id); }
          else { this.latch.add(id); this.press('vk:latch:' + id, combo); }
          this.flushKeys(); return;
        }
        this.press('vk:' + id, combo);                            // id с префиксом x — стрелки и BRK: комбинация с Caps Shift, сама клавиша CS не подсвечивается
        const up = () => { this.release('vk:' + id); for (const m of this.latch) this.release('vk:latch:' + m); this.latch.clear(); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
        addEventListener('pointerup', up); addEventListener('pointercancel', up);
      });
      return k;
    };
    for (const row of ZX_ROWS) {
      const kr = h('div.kr');
      for (const [name, r, b] of row) kr.append(keyEl(name, r + ',' + b, [[r, b]]));
      this.kbdEl.append(kr);
    }
    const kx = h('div.kr.kx');                                    // последняя строка — чего на ZX нет: стрелки и BRK
    for (const [name, combo] of ZX_EXTRA) kx.append(keyEl(name, 'x' + name, combo, ' ext'));
    kx.append(h('div.k.hintk', { text: T('стрелки — Caps Shift + 5–8 · CS и SS защёлкиваются щелчком') }));
    this.kbdEl.append(kx);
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
      on: { click: () => { this.params[key] = !this.params[key]; this.buildBar(); this.layout(); this.draw(); if (key === 'kbd') this.kbdEl.classList.toggle('hidden', !this.params.kbd); WM.tickTitles(); } } });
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
      tgl('kbd', icon('key-round', 13), T('Экранная клавиатура ZX: удерживайте кнопки мышью; CS и SS защёлкиваются щелчком и держатся до следующей клавиши; стрелки — Caps Shift + 5–8, BRK — BREAK')),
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
