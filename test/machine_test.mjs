// Прогон тестовой фикстуры на машине 128K: счётчик кадров от прерываний IM 2, банк в $C000 переключается,
// скорость, скриншоты (--png файл), состояние.
//   node test/machine_test.mjs [file.sna] [frames] [--nocont] [--png out.png]
import fs from 'node:fs';
import { Spectrum } from '../js/machine.js';
import { W, H, PAGE } from '../js/consts.js';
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
// v1.0.2: слоты ПЗУ по железу: 128.rom = [редактор 128, 48K BASIC]; замена 48.rom — вторая половина 128.rom;
// целый образ +2A/+3 (p2a40.rom: [+3 BASIC, x, +3DOS, 48K BASIC]) и Pentagon (pentagon.rom: [редактор 128, 48K BASIC])
{
  const fill = (v) => new Uint8Array(PAGE).fill(v);
  const img128 = new Uint8Array(2 * PAGE); img128.set(fill(0xA1), 0); img128.set(fill(0xB2), PAGE);
  const mk = (id, imgs) => { const mm = new Spectrum(id, null); for (const [k, v] of Object.entries(imgs)) mm.setRomImage(k, v); return mm; };
  const slot = (mm, i) => mm.mem[(mm.romBase + i) * PAGE];
  const p3 = new Uint8Array(4 * PAGE); p3.set(fill(0x30), 0); p3.set(fill(0x31), PAGE); p3.set(fill(0x32), 2 * PAGE); p3.set(fill(0x33), 3 * PAGE);
  const pent = new Uint8Array(2 * PAGE); pent.set(fill(0xE0), 0); pent.set(fill(0xE1), PAGE);
  const r = (c, name) => { console.log((c ? '  ok   ' : '  FAIL ') + name); if (!c) bad++; };
  const s128 = mk('s128', { 128: img128 });
  r(s128.prof.roms[0].name === 'ROM0 128K editor' && s128.prof.roms[1].name === 'ROM1 48K BASIC' && slot(s128, 0) === 0xA1 && slot(s128, 1) === 0xB2, `s128: ROM0 ← 128.rom[0] (редактор), ROM1 ← 128.rom[1] (48K BASIC): ${s128.prof.roms.map(x => x.name).join(' | ')}`);
  const p1 = mk('pentagon', { pentagon: pent });
  r(slot(p1, 0) === 0xE1 && slot(p1, 1) === 0xE0 && !p1.standInRoms.length, `pentagon: ROM0 ← pentagon.rom[1] (48K BASIC), ROM1 ← [0] (редактор)`);
  const p2 = mk('pentagon', { 128: img128 });
  r(slot(p2, 0) === 0xB2 && slot(p2, 1) === 0xA1 && p2.standInRoms.includes('ROM0 48K BASIC'), `pentagon без pentagon.rom: ROM0 — 48K BASIC (вторая половина 128.rom, замена), ROM1 — редактор 128 (первая): ${slot(p2, 0)}/${slot(p2, 1)}`);
  const s48 = mk('s48', { 128: img128 });
  r(slot(s48, 0) === 0xB2 && s48.standInRoms.length === 1, `s48 только с 128.rom: 48K BASIC из второй половины (не редактор!)`);
  const pl = mk('plus3', { plus3: p3 });
  r([0, 1, 2, 3].map(i => slot(pl, i)).join() === '51,50,51,48' && !pl.missingRoms.length && !pl.standInRoms.length, `+3: страницы 0/2 ← банк 3, 1 ← +3DOS (банк 2), 3 ← +3 BASIC (банк 0)`);
  const pf = mk('plus3', { plus3: p3.subarray(0, 2 * PAGE), 128: img128 });
  r([0, 1, 2, 3].map(i => slot(pf, i)).join() === '49,178,49,48' && pf.missingRoms.length === 0 && pf.standInRoms.length === 1, `+3 с 32K p2f.rom: +3DOS — заменитель из 128.rom`);
}
console.log(bad ? `machine: ${bad} FAIL` : 'machine: ok');
process.exit(bad ? 1 : 0);
