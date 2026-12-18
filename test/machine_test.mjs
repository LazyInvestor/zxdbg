// Прогон тестовой фикстуры на машине 128K: счётчик кадров от прерываний IM 2, банк в $C000 переключается,
// скорость, скриншоты (--png файл), состояние.
//   node test/machine_test.mjs [file.sna] [frames] [--nocont] [--png out.png]
import fs from 'node:fs';
import { Spectrum } from '../js/machine.js';
import { W, H } from '../js/consts.js';
import { writePNG } from './png.mjs';
import { ROM128, SNA } from './lib/res.mjs';
const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--') && a.endsWith('.sna')) || null;
const frames = +args.find(a => /^\d+$/.test(a)) || 300;
const png = args.includes('--png') ? args[args.indexOf('--png') + 1] : null;
const m = new Spectrum('s128', ROM128());
console.log('load', JSON.stringify(m.loadSNA(file ? new Uint8Array(fs.readFileSync(file)) : SNA())));
if (args.includes('--nocont')) m.setContention(false);
m.autoRender = true;
const shots = new Set((process.env.SHOTS || '').split(',').filter(x => x).map(Number));
const t0 = performance.now();
let instr = 0;
const c = m.cpu;
for (let f = 1; f <= frames; f++) {
  const fr = c.frame;
  do { c.step(); instr++; } while (c.frame === fr);
  if (shots.has(f)) { const hist = new Map(); for (const v of m.imgCur) hist.set(v & 0xffffff, (hist.get(v & 0xffffff) || 0) + 1); console.log("f", f, "colors", hist.size, [...hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c, n]) => c.toString(16) + ":" + n).join(" ")); }
}
const dt = performance.now() - t0;
console.log(`${frames} frames, ${instr} instr in ${dt.toFixed(0)} ms → ${(frames / dt * 1000).toFixed(0)} fps (${(instr / dt * 1000 / 1e6).toFixed(1)}M instr/s)`);
let bad = 0;
const expect = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) bad++; };
const B2 = 2 * 16384;
expect(((m.mem[B2 + 0x3E10] - ((frames - 2) & 255)) & 255) <= 1 && ((m.mem[B2 + 0x3E11] - ((frames - 3) & 255)) & 255) <= 1, `счётчики: кадров ${m.mem[B2 + 0x3E10]}, BEAT ${m.mem[B2 + 0x3E11]} (кадр ${c.frame})`);
expect(m.port7ffd === 3 && Array.from(m.map).join() === '8,5,2,3', `банк $C000 вернулся: #7FFD=${m.port7ffd} карта ${Array.from(m.map)}`);
expect(c.pc >= 0x8000 && c.pc < 0x8100, `PC в главном цикле: ${c.pc.toString(16)}`);
expect(m.border >= 0 && m.border <= 7, `рамка ${m.border}`);
let pix = 0; for (let i = 0; i < 6144; i++) if (m.mem[5 * 16384 + i]) pix++;
let nonBlack = 0; for (let i = 0; i < W * H; i++) if ((m.imgCur[i] & 0xffffff) !== 0) nonBlack++;
expect(pix > 1000 && nonBlack > 4000, `экран: ненулевых байтов растра ${pix}, небледных пикселей ${nonBlack}`);
expect(m.ay.regs[8] === 8 && m.ay.regs[0] !== 0, `AY: громкость A ${m.ay.regs[8]}, период A $${(m.ay.regs[1] << 8 | m.ay.regs[0]).toString(16)}`);
if (png) writePNG(png, m.imgCur, W, H) && 0, console.log('скриншот', png);
console.log(bad ? `machine: ${bad} FAIL` : 'machine: ok');
process.exit(bad ? 1 : 0);
