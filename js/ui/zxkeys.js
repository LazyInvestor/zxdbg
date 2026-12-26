// zxkeys.js — клавиши машины: что сейчас нажато. Сюда приходят кнопки окна «Клавиатура» (views/kbd.js) и физическая
// клавиатура (views/screen.js), отсюда в воркер уходит матрица 8 × 5. Нажатое живёт здесь, а не в окне: экранную
// клавиатуру можно закрыть, не отпуская зажатую на физической клавишу, и наоборот.
import { emit, send } from './core.js';
import { ZX_KEYS, zxMatrix } from '../keys.js';

// мс: подготовительный шаг (Caps Shift + Symbol Shift, Caps Shift + 9) держится и отпускается перед клавишей, а её минимум
// удержания больше обычного — ПЗУ должно увидеть нажатие в двух опросах подряд и успеть заметить отпускание
const SEQ_HOLD = 90, SEQ_GAP = 60;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// имя клавиши ZX по клетке матрицы — чтобы подсветить кнопку экранной клавиатуры, когда нажали настоящую клавишу
const ZX_OF = Object.fromEntries(Object.entries(ZX_KEYS).map(([id, [r, b]]) => [r * 8 + b, id]));

export const ZXK = {
  down: new Map(),                       // id → комбинация [ряд, бит]…: «vk:…» — кнопка экранной клавиатуры, «vk:latch:CS|SS» — защёлкнутый модификатор, «k:Code» — физическая клавиша
  time: new Map(), timers: new Map(),    // время нажатия и отложенное отпускание
  latch: new Set(),                      // защёлкнутые CS / SS экранной клавиатуры — держатся до следующей её клавиши
  phys: false,                           // физические клавиши идут машине (фокус экрана или кнопка «заклёпка») — тогда их отпускание тоже держится не меньше минимума
  seqTok: new Map(), seqN: 0,            // текущая последовательность щелчка по надписи — отменяется следующим щелчком по ней
  press(id, combo) { this.down.set(id, combo); this.time.set(id, performance.now()); this.flush(); },
  // отпустить; клавиша держится минимум min мс (по умолчанию 45 — 2 кадра) — иначе машина между опросами не увидит
  // нажатие (и слишком быстрый щелчок по экранной клавиатуре тоже)
  release(id, min = 45) {
    const t = this.time.get(id);
    const go = () => { this.time.delete(id); if (this.down.delete(id)) this.flush(); };
    if (t !== undefined && (id.startsWith('vk:') || this.phys)) { const wait = min - (performance.now() - t); if (wait > 0) { clearTimeout(this.timers.get(id)); this.timers.set(id, setTimeout(go, wait)); return; } }
    go();
  },
  releaseAll() { if (this.down.size) { this.down.clear(); this.flush(); } },
  // отпустить только физические: фокус ушёл с экрана или окно экрана закрылось — keyup после этого уже не придёт.
  // Защёлки CS/SS экранной клавиатуры не трогаем — их снимает следующая клавиша экранной клавиатуры
  releasePhys() { this.releaseIf(id => id.startsWith('k:')); },
  // окно клавиатуры закрылось: отпустить его кнопки и снять защёлки — pointerup и следующий щелчок уже не придёт
  releaseVk() { this.latch.clear(); this.seqTok.clear(); this.releaseIf(id => id.startsWith('vk:')); },
  releaseIf(test) {
    let n = 0;
    for (const id of [...this.down.keys()]) if (test(id)) { clearTimeout(this.timers.get(id)); this.timers.delete(id); this.time.delete(id); this.down.delete(id); n++; }
    if (n) this.flush();
  },
  flush() { send('keys', { matrix: zxMatrix(this.down) }).catch(() => {}); emit('zxkeys', this); },
  // какие кнопки экранной клавиатуры держатся: их data-k («u12», «CS») либо имя клавиши ZX («Q») — для физической;
  // так кнопка подсвечивается и от настоящей клавиши, и от щелчка по ней
  held() {
    const s = new Set();
    for (const [id, combo] of this.down) {
      if (id.startsWith('vk:')) s.add(id.slice(3).replace(/^latch:/, '').replace(/:p\d+$/, ''));
      else for (const [r, b] of combo) s.add(ZX_OF[r * 8 + b]);
    }
    return s;
  },
  // щелчок по надписи: машина получает последовательность нажатий (E-режим — сначала Caps Shift + Symbol Shift, графика —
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
  },
};
