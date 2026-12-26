import { T } from '../../i18n.js';
// Экран ZX Spectrum: растр с положением луча, «остановиться на строке» кликом, метки строк, скриншот; физическая клавиатура
// машине. Экранная клавиатура — отдельное окно «Клавиатура» (views/kbd.js); нажатые клавиши — zxkeys.js.
import { S, settings, $, h, on, emit, send, hex, W, H, download, showMenu, toast, clamp, padN, icon, esc } from '../core.js';
import { WM } from '../wm.js';
import { DISP_X, DISP_Y, LINE_T } from '../../consts.js';
import { View } from '../view.js';
import { physToZX } from '../../keys.js';
import { ZXK } from '../zxkeys.js';

const isTyping = e => { const t = e.target; return !!t && ((t.tagName === 'INPUT' && !/^(checkbox|radio|range|file|button)$/.test(t.type)) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); };
const isKbd = v => !!v && v.type === 'kbd';

export class ScreenView extends View {
  static TYPE = 'screen'; static get TITLE() { return T('Экран'); } static ICON = 'monitor'; static INK = 'var(--green)'; static SINGLE = true;
  static SIZE = { w: 420, h: 330 };
  static DEFAULTS = { zoom: 0, capture: false };      // zoom 0 — по размеру окна; capture — физические клавиши всегда машине

  constructor(params) {
    super(params);
    this.marks = [];
    this.keysOff = false;                             // клавиатуру машине отключили кнопкой (до следующего фокуса экрана или окна клавиатуры)
    this._focusAt = -1e9; this._pauseHintAt = -1e9;    // _focusAt — когда окно экрана получило фокус (нужно кнопке: её щелчок сам даёт фокус)
  }
  // клавиатура идёт машине, когда это включено кнопкой (всегда) или когда в фокусе окно экрана или окно экранной клавиатуры
  // (как в эмуляторе: щёлкнул экран — печатаешь машине, щёлкнул другое окно — отладчику); keysOff — выключили кнопкой при текущем фокусе
  get keysToMachine() { return !!this.params.capture || ((WM.focused === this || isKbd(WM.focused)) && !this.keysOff); }
  // кнопка обновляется на месте: щелчок по ней при нефокусированном экране сначала даёт фокус (и это событие), и перерисовка
  // панели при pointerdown съела бы сам click
  syncKeys() {
    ZXK.phys = this.keysToMachine;
    if (!ZXK.phys) ZXK.releasePhys();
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
  // окно экранной клавиатуры: открыто — закрыть; иначе открыть плавающим у экрана — под ним, если там помещается, иначе справа
  toggleKbd() {
    const k = WM.ofType('kbd')[0];
    if (k) return WM.close(k);
    const r = this.el.getBoundingClientRect(), wr = WM.root.getBoundingClientRect(), sz = WM.types.get('kbd').SIZE;
    let x = r.right - wr.left - sz.w, y = r.bottom - wr.top + 6;
    if (y + sz.h > wr.height) { y = Math.max(0, Math.min(r.top - wr.top, wr.height - sz.h)); x = r.right - wr.left + 6; }
    WM.open('kbd', {}, { float: true, rect: { x, y, w: sz.w, h: sz.h } });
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
    this.body.append(this.bar, this.wrap);
    this._onKey = e => {
      if (!this.keysToMachine || e.ctrlKey || e.metaKey || isTyping(e) || $('#modal') && !$('#modal').classList.contains('hidden')) return;
      const combo = physToZX(e);
      if (!combo) return;
      e.preventDefault(); e.stopPropagation();
      if (e.type === 'keydown') {
        if (!e.repeat) ZXK.press('k:' + e.code, combo);
        // на остановленной машине клавиши уходят в матрицу, но их никто не читает — сказать об этом один раз
        if (!S.running && performance.now() - this._pauseHintAt > 4000) { this._pauseHintAt = performance.now(); toast(T('машина остановлена и клавиатуру не читает — запуск: F5 или ▶ над экраном')); }
      } else ZXK.release('k:' + e.code);
    };
    this._onBlur = () => ZXK.releasePhys();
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
      // фокус перешёл на экран или на окно экранной клавиатуры: клавиатура — машине (и щелчок, которым это случилось, только фокусирует);
      // ушёл с них — отладчику
      on('focus', v => { if (v === this || isKbd(v)) { this.keysOff = false; this._focusAt = performance.now(); } else if (!this.params.capture) ZXK.releasePhys(); this.syncKeys(); }),
      // окно клавиатуры открыли или закрыли (кнопкой, из меню, крестиком) — кнопка на панели показывает, открыто ли оно
      on('open', v => { if (isKbd(v)) this.buildBar(); }), on('close', v => { if (isKbd(v)) this.buildBar(); }),
      on('layout-restored', () => this.buildBar()),
    ];
    this.buildBar();
    // клавиатура была открыта под экраном (до того, как стала отдельным окном) — открываем окно там же, под экраном
    if (this.params.kbd) { delete this.params.kbd; setTimeout(() => { if (this.alive && !WM.ofType('kbd').length) this.toggleKbd(); }, 0); }
  }
  destroy() {
    ZXK.releasePhys();                             // удерживаемые физические клавиши отпускаем: keyup после закрытия окна уже не придёт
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
    // экранная клавиатура — отдельное окно: кнопка открывает его у экрана или закрывает и подсвечена, пока окно открыто
    const kbdBtn = h('button', { type: 'button', html: icon('key-round', 13), class: WM.ofType('kbd').length ? 'on' : '',
      title: T('Экранная клавиатура ZX Spectrum — отдельное окно: клавиши и надписи вокруг них нажимаются мышью (E-режим и графика — одним щелчком по жёлтой надписи или квадрату); CS и SS защёлкиваются щелчком и держатся до следующей клавиши; BREAK — красный уголок клавиши SPACE. Окно можно перетащить к экрану, а его размер задаёт масштаб клавиатуры'),
      on: { click: () => this.toggleKbd() } });
    this.bar.append(zb(T('Вписать'), 0, T('Масштаб по размеру окна')), zb('1×', 1, T('Масштаб 1:1')), zb('2×', 2, T('Масштаб 2:1')), zb('3×', 3, T('Масштаб 3:1')), h('span.grow'),
      h('span.hint', { text: T('щелчок — клавиатура машине · Shift+щелчок или двойной — остановка на строке развёртки · правая кнопка — меню') }),
      capBtn,
      kbdBtn,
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
