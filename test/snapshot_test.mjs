// Снапшоты: SNA (в т.ч. раскладка банков 128K при странице 5/2 в окне $C000) и .z80 (v1/v2/v3) — загрузка,
// сохранение, круговой проход по всем профилям; тестовые файлы libspectrum — если указан каталог с ними.
//   node test/snapshot_test.mjs [dir-with-libspectrum-tests]
import fs from 'node:fs';
import { Spectrum } from '../js/machine.js';
import { PROFILE_ORDER } from '../js/profiles.js';
import { PAGE } from '../js/consts.js';
import { ROM128, SNA, skip } from './lib/res.mjs';
const rom = ROM128();
const sna = SNA();
const libDir = process.argv[2] || '';
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };

// раскладка SNA 128K: в $C000 страница 3 — обычный файл (48K + 5 банков), страница 5 или 2 — «лишняя» копия в конце
for (const paged of [3, 5, 2, 0, 7]) {
  const m0 = new Spectrum('s128', rom); m0.loadSNA(SNA());
  for (let p = 0; p < 8; p++) for (let i = 0; i < PAGE; i++) m0.mem[p * PAGE + i] = (p * 37 + i * 11 + (i >> 8)) & 0xFF;   // различимые банки
  m0.set7ffd(paged);
  const file = m0.saveSNA();
  const dup = paged === 5 || paged === 2, want = 49183 + (dup ? 6 : 5) * PAGE;   // заголовок 27 + 48K + PC + #7FFD + флаг TR-DOS, далее банки
  ok(file.length === want && file[49181] === paged, `sna 128K, страница ${paged} в $C000: ${file.length} байт (ожидалось ${want}), #7FFD=$${file[49181].toString(16)}`);
  const m1 = new Spectrum('s128', rom); m1.loadSNA(file);
  let md = 0; for (let i = 0; i < 8 * PAGE; i++) if (m1.mem[i] !== m0.mem[i]) md++;
  ok(md === 0 && m1.port7ffd === paged && m1.cpu.pc === m0.cpu.pc, `sna 128K, страница ${paged}: после загрузки все 8 банков совпадают (отличий ${md}), #7FFD=${m1.port7ffd}`);
}

// RLE .z80: свойство «упаковать → распаковать» на случайных и худших данных
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16 & 255;
for (const kind of ['random', 'runs', 'eds', 'mixed']) {
  const d = new Uint8Array(PAGE);
  for (let i = 0; i < PAGE; i++) d[i] = kind === 'random' ? rnd() : kind === 'runs' ? (rnd() < 40 ? 0 : rnd()) : kind === 'eds' ? (rnd() < 70 ? 0xED : rnd()) : (i % 1000 < 600 ? (i % 2000 < 1900 ? 0 : rnd()) : rnd());
  const pk = Spectrum.z80Pack(d), up = Spectrum.z80Unpack(pk);
  ok(up.length === PAGE && up.every((v, i) => v === d[i]) && pk.length <= PAGE + PAGE / 2, `RLE ${kind}: ${PAGE} → ${pk.length} байт`);
}
// тестовые файлы libspectrum
for (const [f, machine, pages, pc, sp] of [['empty.z80', 's48', [2, 0, 5], 0x1234, 0x8000], ['plus3.z80', 'plus3', [1, 2, 5], 0x1234, 0x8000]]) {
  const path = libDir + '/' + f;
  if (!libDir || !fs.existsSync(path)) { skip(`${f} (нет ${path || 'каталога с тестами libspectrum'})`); continue; }
  const s = Spectrum.loadZ80(new Uint8Array(fs.readFileSync(path)));
  ok(s.version === 3 && s.machine === machine && s.pages.map(p => p[0]).join() === pages.join() && s.regs.PC === pc && s.regs.SP === sp, `${f}: v${s.version} ${s.machine} страницы ${s.pages.map(p => p[0])} pc=${s.regs.PC.toString(16)} sp=${s.regs.SP.toString(16)}`);
}
// круговой проход по всем профилям: машина → Z80 → машина (все регистры, память, карта, такт)
for (const id of PROFILE_ORDER) {
  const m = new Spectrum(id, rom);
  m.loadSNA(sna);
  const c = m.cpu;
  for (let i = 0; i < 7; i++) { const fr = c.frame; do c.step(); while (c.frame === fr); }
  c.a2 = 0x5A; c.f2 = 0x81; c.ix = 0x5C3A; c.iy = 0x4009; c.i = 0x7F; c.r = 0xA5; c.iff1 = 1; c.iff2 = 0; c.im = 2; c.t = 12345;
  m.border = 3; m.ay.sel = 7; m.ay.regs[7] = 0x3F;
  const z = m.saveZ80({ full: true }), m2 = new Spectrum(id, rom);
  const savedPages = m.prof.paging === 'none' ? [5, 2, 0] : [...Array(m.ramPages).keys()];
  const info = m2.applyZ80(Spectrum.loadZ80(z));
  const r = c.regs(), r2 = m2.cpu.regs();
  const rd = Object.keys(r).filter(k => k !== 'wz' && k !== 'q' && r[k] !== r2[k]);
  let md = 0; for (const p of savedPages) for (let i = 0; i < PAGE; i++) if (m.mem[p * PAGE + i] !== m2.mem[p * PAGE + i]) md++;
  const zc = m.saveZ80(), mc = new Spectrum(id, rom), ic = mc.applyZ80(Spectrum.loadZ80(zc));
  const compatOk = id === 'pentagon1024' ? ic.machine === 'pentagon512' : ic.machine === id;
  ok(compatOk, `${id}: совместимый .z80 (${zc.length} байт) → машина ${ic.machine}`);
  ok(info.machine === id && info.version === 3 && rd.length === 0 && md === 0 && m.cpu.t === m2.cpu.t && m.port7ffd === m2.port7ffd && m.port1ffd === m2.port1ffd && Array.from(m.map).join() === Array.from(m2.map).join() && m2.border === 3 && m2.ay.sel === 7 && m2.ay.regs[7] === 0x3F,
    `${id}: z80 v3 ${z.length} байт, рег. отличий ${rd.length}${rd.length ? ' (' + rd.join(',') + ')' : ''}, память ${md}, t=${m2.cpu.t}, машина ${info.machine}`);
  // SNA
  const s2 = m.saveSNA(), m3 = new Spectrum(id, rom);
  m3.loadSNA(s2);
  const r3 = m3.cpu.regs();
  const rd3 = Object.keys(r).filter(k => k !== 'wz' && k !== 'q' && k !== 'iff1' && k !== 'iff2' && r[k] !== r3[k]);
  // 48K SNA: PC проталкивается в стек — два байта под SP закономерно отличаются
  const skip = new Set();
  if (m.prof.paging === 'none') { const sp2 = (c.sp - 2) & 0xFFFF; skip.add(m.phys(sp2)); skip.add(m.phys((sp2 + 1) & 0xFFFF)); }
  let md3 = 0; for (const p of savedPages) for (let i = 0; i < PAGE; i++) if (m.mem[p * PAGE + i] !== m3.mem[p * PAGE + i] && !skip.has(p * PAGE + i)) md3++;
  ok(rd3.length === 0 && md3 === 0 && m3.border === 3, `${id}: sna ${s2.length} байт, рег. отличий ${rd3.length}${rd3.length ? ' (' + rd3.join(',') + ')' : ''}, память ${md3}`);
}
// v1: несжатый и RLE-сжатый
{
  const m = new Spectrum('s48', rom); m.loadSNA(sna);
  const c = m.cpu; c.pc = 0x8000;
  const mk = (compressed) => {
    const h = new Uint8Array(30);
    h[0] = c.a; h[1] = c.f; h[2] = c.c; h[3] = c.b; h[4] = c.l; h[5] = c.h;
    h[6] = c.pc & 255; h[7] = c.pc >> 8; h[8] = c.sp & 255; h[9] = c.sp >> 8; h[10] = c.i; h[11] = c.r & 0x7F;
    h[12] = (c.r >> 7) | ((m.border & 7) << 1) | (compressed ? 0x10 : 0);
    h[13] = c.e; h[14] = c.d; h[15] = c.c2; h[16] = c.b2; h[17] = c.e2; h[18] = c.d2; h[19] = c.l2; h[20] = c.h2; h[21] = c.a2; h[22] = c.f2;
    h[23] = c.iy & 255; h[24] = c.iy >> 8; h[25] = c.ix & 255; h[26] = c.ix >> 8; h[27] = c.iff1 ? 1 : 0; h[28] = c.iff2 ? 1 : 0; h[29] = c.im & 3;
    const body = new Uint8Array(3 * PAGE);
    body.set(m.mem.subarray(5 * PAGE, 6 * PAGE), 0); body.set(m.mem.subarray(2 * PAGE, 3 * PAGE), PAGE); body.set(m.mem.subarray(0, PAGE), 2 * PAGE);
    const data = compressed ? Spectrum.z80Pack(body) : body;
    const out = new Uint8Array(30 + data.length + (compressed ? 4 : 0)); out.set(h, 0); out.set(data, 30);
    if (compressed) out.set([0, 0xED, 0xED, 0], 30 + data.length);
    return out;
  };
  for (const comp of [false, true]) {
    const s = Spectrum.loadZ80(mk(comp));
    const m2 = new Spectrum('s48', rom); m2.applyZ80(s);
    let md = 0; for (const p of [5, 2, 0]) for (let i = 0; i < PAGE; i++) if (m.mem[p * PAGE + i] !== m2.mem[p * PAGE + i]) md++;
    ok(s.version === 1 && s.machine === 's48' && s.regs.PC === 0x8000 && m2.cpu.a === c.a && m2.cpu.ix === c.ix && md === 0, `z80 v1 ${comp ? 'RLE' : 'несжатый'}: pc=${s.regs.PC.toString(16)} память отличий ${md}`);
  }
}
// v1.0.2: оборванный .z80 v2/v3 — ошибка, а не снимок с обнулёнными банками; целый файл и файл с обрезанным довеском — читаются
{
  const blk = pg => [0xFF, 0xFF, pg, ...new Array(PAGE).fill(pg)];
  const full = new Uint8Array([...new Array(55).fill(0), ...blk(4), ...blk(5), ...blk(8)]); full[30] = 23;
  const msg = u8 => { try { return 'страниц: ' + Spectrum.loadZ80(u8).pages.length; } catch (e) { return e.message; } };
  ok(/оборван.*2 из 3/.test(msg(full.subarray(0, 55 + (3 + PAGE) * 2 + 5))) && /оборван/.test(msg(full.subarray(0, 55 + (3 + PAGE) * 2 + 9000))), `z80 v2 оборван: «${msg(full.subarray(0, 55 + (3 + PAGE) * 2 + 5))}»`);
  ok(msg(full) === 'страниц: 3' && msg(new Uint8Array([...full, 5, 0, 9, 1, 2])) === 'страниц: 3', `z80 v2 целый / с обрезанным довеском: ${msg(full)}, ${msg(new Uint8Array([...full, 5, 0, 9, 1, 2]))}`);
}
process.exit(fails ? 1 : 0);
