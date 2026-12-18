// AY-3-8912 (YM2149-совместимый): регистры, генераторы тона/шума/огибающей и синтез по сэмплам.
// Модель близка к реальному чипу: 12-битные счётчики тона (тактируются CLK/16), 5-битный счётчик
// шума с 17-битным LFSR, огибающая (CLK/256) с формами hold/alternate/attack/continue.
import { SR, SPF, FRAME_T } from './consts.js';

const AY_CLK = 1773400;                          // PAL
const TONE_STEP = AY_CLK / 16 / SR;              // шагов счётчика тона на сэмпл (~2.51)
const ENV_STEP = AY_CLK / 256 / SR;              // шагов огибающей на сэмпл (~0.157)

// амплитуды ступеней 0..15 (логарифмическая характеристика, ~3 дБ на ступень)
export const AY_LEVEL = new Float32Array([0, 0.0125, 0.0177, 0.0250, 0.0354, 0.0500, 0.0707, 0.1000, 0.1414, 0.2000, 0.2828, 0.4000, 0.5657, 0.8000, 1.1300, 1.6]);

export const ENV_SHAPES = [              // continue/attack/alternate/hold — как у чипа: без continue выход всегда уходит в 0
  '\\____', '\\____', '\\____', '\\____',
  '/____', '/____', '/____', '/____',
  '\\|\\|\\| decay repeat', '\\____', '\\/\\/ triangle', '\\|---',
  '/|/|/| attack repeat', '/----', '/\/\ triangle', '/|____',
];

export class AY {
  constructor(clk = AY_CLK) {
    this.clk = clk;
    this.toneStep = clk / 16 / SR;                // шагов счётчика тона на сэмпл
    this.envStep = clk / 256 / SR;                // шагов огибающей на сэмпл
    this.regs = new Uint8Array(16);
    this.sel = 0;
    this.reset();
  }
  reset() {
    this.regs.fill(0);
    this.sel = 0;
    this.toneCnt = new Int32Array(3);
    this.toneOut = new Uint8Array(3);
    this.nCnt = 0;
    this.noise = 0;
    this.lfsr = 1;
    this.env = { vol: 0, dir: 0, step: 0, stopped: true };
    this.accT = 0;
    this.accE = 0;
    this.restart();
  }
  get shape() { return this.regs[13] & 15; }
  get tonePeriod() { return [this.regs[0] | this.regs[1] << 8, this.regs[2] | this.regs[3] << 8, this.regs[4] | this.regs[5] << 8]; }
  get noisePeriod() { return this.regs[6] & 31; }
  get mixer() { return this.regs[7] & 63; }
  // период тона в герцах (для панели: ноты)
  freq(ch) { const p = this.regs[ch * 2] | this.regs[ch * 2 + 1] << 8; return this.clk / 16 / Math.max(1, p); }
  envFreq() { const p = this.regs[11] | this.regs[12] << 8; return this.clk / 256 / Math.max(1, p); }

  restart() {                                   // запись в регистр 13 перезапускает огибающую
    const e = this.env, attack = this.regs[13] & 4;
    e.dir = attack ? 1 : -1;
    e.vol = attack ? 0 : 15;
    e.step = 0;
    e.stopped = false;
  }
  // один такт огибающей: полупериод — 16 значений от экстремума до экстремума. Без continue и с hold
  // генератор останавливается после первого полупериода (без continue — всегда на 0, с hold+alternate — на
  // противоположном экстремуме); alternate разворачивает направление (треугольник: экстремум держится два такта),
  // иначе полупериод начинается заново. Формы — как у реального чипа (fuse, MAME).
  tickEnv() {
    const e = this.env;
    if (e.stopped) return;
    if (e.step === 15) {
      const s = this.regs[13], hold = s & 1, alt = s & 2, cont = s & 8;
      if (!cont) { e.vol = 0; e.stopped = true; return; }
      if (hold) { if (alt) e.vol = e.dir > 0 ? 0 : 15; e.stopped = true; return; }
      e.step = 0;
      if (alt) e.dir = -e.dir;
      else e.vol = (s & 4) ? 0 : 15;
      return;
    }
    e.vol += e.dir; e.step++;
  }
  tickTone() {
    const r = this.regs, c = this.toneCnt, o = this.toneOut;
    for (let i = 0; i < 3; i++) {
      if (--c[i] < 0) { c[i] = r[i * 2] | r[i * 2 + 1] << 8; o[i] ^= 1; }
    }
    if (--this.nCnt < 0) {
      this.nCnt = r[6] & 31;
      const l = this.lfsr;
      this.lfsr = (l >> 1) | (((l ^ (l >> 3)) & 1) << 16);
      this.noise = this.lfsr & 1;
    }
  }
  // синтез одного кадра; dst — Float32Array(n), к которой прибавляется сигнал
  synth(dst) {
    const r = this.regs, mix = this.mixer, o = this.toneOut, LV = AY_LEVEL, TS = this.toneStep, ES = this.envStep;
    const envLevel = () => this.env.vol;
    let aT = this.accT, aE = this.accE;
    let lp = this.lp || 0, hp = this.hp || 0, hpx = this.hpx || 0;
    for (let s = 0; s < dst.length; s++) {
      aT += TS;
      let n = aT | 0; aT -= n;
      while (n-- > 0) this.tickTone();
      aE += ES;
      n = aE | 0; aE -= n;
      while (n-- > 0) this.tickEnv();
      let x = 0;
      for (let ch = 0; ch < 3; ch++) {
        const amp = r[8 + ch];
        const lvl = (amp & 16) ? envLevel() : (amp & 15);
        if (!lvl) continue;
        const tone = (mix >> (3 + ch)) & 1 ? 0 : o[ch];
        const noise = (mix >> ch) & 1 ? 0 : this.noise;
        if (tone || noise) x += LV[lvl];
      }
      // ФНЧ ~6 кГц и ФВЧ ~30 Гц (развязка по постоянному току)
      lp += (x - lp) * 0.57;
      const y = hp + 0.0043 * (lp - hpx);
      hp = y; hpx = lp;
      dst[s] += y * 0.36;
    }
    this.accT = aT; this.accE = aE; this.lp = lp; this.hp = hp; this.hpx = hpx;
  }
}

// имя ноты по частоте (для панели AY)
export function noteName(f) {
  if (!f || f > 8000) return f ? `${Math.round(f)} Hz` : '—';
  const n = Math.round(12 * Math.log2(f / 440)) + 69;
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const name = names[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
  return `${name} (${Math.round(f)})`;
}

export { AY_CLK };
export const FRAME_SAMPLES = SPF;
export const BEEPER_SAMPLE_T = FRAME_T / SPF;
