// Снапшоты: SNA (в т.ч. раскладка банков 128K при странице 5/2 в окне $C000) и .z80 (v1/v2/v3) — загрузка,
// сохранение, круговой проход по всем профилям; тестовые файлы libspectrum — если указан каталог с ними.
//   node test/snapshot_test.mjs [dir-with-libspectrum-tests]
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Spectrum } from '../js/machine.js';
import { parseSZX } from '../js/szx.js';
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
// SZX: снимок машины собирается в файл по формату (ZXST, CRTR, Z80R, SPCR, AY, RAMP — страницы вперемежку сжаты zlib)
// и читается обратно; так проверяем смещения полей и сжатие. Ошибки — понятные, а не «снимок с нулями»
{
  const chunk = (id, data) => [...[...id].map(c => c.charCodeAt(0)), data.length & 255, data.length >> 8 & 255, data.length >> 16 & 255, data.length >>> 24 & 255, ...data];
  const u16 = v => [v & 255, v >> 8 & 255], u32 = v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >>> 24 & 255];
  const page = p => Uint8Array.from({ length: PAGE }, (_, i) => (p * 37 + i * 11 + (i >> 8)) & 0xFF);     // различимые банки
  const z80r = (c, o = {}) => [...(o.swap ? [c.f, c.a] : [c.a, c.f]), c.c, c.b, c.e, c.d, c.l, c.h, ...(o.swap ? [c.f2, c.a2] : [c.a2, c.f2]),
    c.c2, c.b2, c.e2, c.d2, c.l2, c.h2, ...u16(c.ix), ...u16(c.iy), ...u16(c.sp), ...u16(c.pc), c.i, c.r, c.iff1 ? 1 : 0, c.iff2 ? 1 : 0, c.im,
    ...u32(o.t ?? 12345), 0, (o.ei ? 1 : 0) | (o.halt ? 2 : 0), ...u16(o.wz ?? 0)];                         // 37 байт: до memptr включительно
  const ramp = (p, data, compress) => [...u16(compress ? 1 : 0), p, ...(compress ? zlib.deflateSync(data) : data)];
  const crtr = text => [0, 0, 0, 0, ...new Array(32).fill(0x20), ...[...text].map(c => c.charCodeAt(0)), 0];   // 36 байт заголовка + текст
  const file = (machineId, chunks, ver = [1, 5]) => new Uint8Array([...[...'ZXST'].map(c => c.charCodeAt(0)), ...ver, machineId, 0, ...chunks.flat()]);
  const c = { a: 0x12, f: 0x34, b: 0x56, c: 0x78, d: 0x9A, e: 0xBC, h: 0xDE, l: 0xF0, a2: 0x21, f2: 0x43, b2: 0x65, c2: 0x87, d2: 0xA9, e2: 0xCB, h2: 0xED, l2: 0x0F,
    ix: 0x1234, iy: 0x5C3A, sp: 0x6000, pc: 0x8001, i: 0x3F, r: 0x7E, iff1: 1, iff2: 0, im: 2 };
  const ay = Array.from({ length: 16 }, (_, i) => i * 3 + 1);
  const spcr = (p7, p1 = 0x7B) => [5, p7, p1, 0, 0, 0, 0, 0];                                           // 8 байт: рамка, #7FFD, #1FFD, байт ULA, 4 резервных
  const regs = { ...c, A: c.a, F: c.f, B: c.b, C: c.c, D: c.d, E: c.e, H: c.h, L: c.l, A2: c.a2, F2: c.f2, B2: c.b2, C2: c.c2, D2: c.d2, E2: c.e2, H2: c.h2, L2: c.l2,
    IX: c.ix, IY: c.iy, SP: c.sp, PC: c.pc, I: c.i, R: c.r, IFF1: 1, IFF2: 0, IM: 2 };
  const pages = Array.from({ length: 8 }, (_, p) => page(p));
  const full = file(2, [chunk('CRTR', crtr('zxdbg test')), chunk('Z80R', z80r(c, { ei: true, halt: true, wz: 0x1234, t: 20000 })), chunk('SPCR', spcr(0x17)),
    chunk('AY\0\0', [0, 7, ...ay]), chunk('KEYB', [0, 0, 0, 0, 7]), ...pages.map((d, p) => chunk('RAMP', ramp(p, d, p & 1)))]);   // нечётные страницы — zlib
  const sz = parseSZX(full), m2 = new Spectrum('s128', rom), info = m2.applyZ80(sz);
  let md = 0; for (let i = 0; i < 8 * PAGE; i++) if (m2.mem[i] !== pages[i >> 14][i & 0x3FFF]) md++;
  ok(md === 0 && sz.machine === 's128' && sz.version === '1.5' && info.pc === 0x8001 && m2.cpu.a === c.a && m2.cpu.f === c.f && m2.cpu.b === c.b && m2.cpu.h === c.h &&
    m2.cpu.a2 === c.a2 && m2.cpu.ix === c.ix && m2.cpu.iy === c.iy && m2.cpu.sp === c.sp && m2.cpu.i === c.i && m2.cpu.r === c.r && m2.cpu.iff1 === 1 && m2.cpu.iff2 === 0 && m2.cpu.im === 2,
    `szx 128K: все 8 банков совпали (отличий ${md}), PC=$${m2.cpu.pc.toString(16)}, A=$${m2.cpu.a.toString(16)}, AF'=$${m2.cpu.a2.toString(16)}${m2.cpu.f2.toString(16)}, IX=$${m2.cpu.ix.toString(16)}`);
  ok(m2.port7ffd === 0x17 && m2.port1ffd === 0 && m2.border === 5 && Array.from(m2.ay.regs).join() === ay.join() && m2.ay.sel === 7, `szx: #7FFD=$${m2.port7ffd.toString(16)}, #1FFD=${m2.port1ffd} (у 128K нет), рамка ${m2.border}, AY выбран регистр ${m2.ay.sel}`);
  ok(m2.cpu.halted === true && m2.cpu.eiLock === 1 && m2.cpu.wz === 0x1234 && m2.cpu.t === 20000, `szx: HALT=${m2.cpu.halted}, после EI=${m2.cpu.eiLock}, memptr $${m2.cpu.wz.toString(16)}, T=${m2.cpu.t}`);
  // 48K: страницы 5, 2, 0; +3: читается #1FFD; Pentagon: 512/1024 — по номерам страниц
  const s48 = parseSZX(file(1, [chunk('Z80R', z80r(c)), chunk('SPCR', spcr(0)), chunk('RAMP', ramp(5, pages[5], false)), chunk('RAMP', ramp(2, pages[2], true)), chunk('RAMP', ramp(0, pages[0], false))]));
  const m48 = new Spectrum('s48', rom); m48.applyZ80(s48);
  ok(s48.machine === 's48' && m48.cpu.pc === 0x8001 && m48.mem[5 * PAGE] === pages[5][0] && m48.mem[2 * PAGE + 9] === pages[2][9] && m48.mem[PAGE - 1] === pages[0][PAGE - 1], `szx 48K: машина ${s48.machine}, PC=$${m48.cpu.pc.toString(16)}, банки 5/2/0 на месте`);
  const p3 = parseSZX(file(5, [chunk('Z80R', z80r(c)), chunk('SPCR', spcr(0x20, 0x7B)), chunk('RAMP', ramp(0, pages[0], false))]));
  ok(p3.machine === 'plus3' && p3.regs.p1ffd === 0x7B, `szx +3: машина ${p3.machine}, #1FFD=$${p3.regs.p1ffd.toString(16)}`);
  const pent = n => parseSZX(file(7, [chunk('Z80R', z80r(c)), ...Array.from({ length: n }, (_, p) => chunk('RAMP', ramp(p, page(p), false)))]));
  ok(pent(8).machine === 'pentagon' && pent(12).machine === 'pentagon512' && pent(40).machine === 'pentagon1024' && parseSZX(file(16, [chunk('Z80R', z80r(c)), chunk('RAMP', ramp(0, pages[0], false))])).machine === 's128',
    `szx: Pentagon по страницам → ${pent(8).machine}, ${pent(12).machine}, ${pent(40).machine}; 128KE → s128`);
  // старые libspectrum (до 0.5.0) писали AF как FA — распознаётся по тексту создателя
  const sw = parseSZX(file(2, [chunk('CRTR', crtr('libspectrum: 0.4.3')), chunk('Z80R', z80r(c, { swap: true })), chunk('RAMP', ramp(0, pages[0], false))]));
  const nw = parseSZX(file(2, [chunk('CRTR', crtr('libspectrum: 1.4.0')), chunk('Z80R', z80r(c, { swap: true })), chunk('RAMP', ramp(0, pages[0], false))]));
  ok(sw.regs.A === c.a && sw.regs.F === c.f && sw.regs.A2 === c.a2 && nw.regs.A === c.f && nw.regs.F === c.a, `szx: создатель libspectrum 0.4.3 — AF переставлен (A=$${sw.regs.A.toString(16)}), 1.4.0 — как записано (A=$${nw.regs.A.toString(16)})`);
  const msg = f => { try { parseSZX(f); return 'прочитался'; } catch (e) { return e.message; } };
  ok(/неподдерживаемая версия 2\.0/.test(msg(file(2, [], [2, 0]))), `szx: версия 2.0 → «${msg(file(2, [], [2, 0]))}»`);
  ok(/машина не поддерживается \(код 8\)/.test(msg(file(8, [chunk('RAMP', ramp(0, pages[0], false))]))), `szx: Timex TC2048 → «${msg(file(8, [chunk('RAMP', ramp(0, pages[0], false))]))}»`);
  ok(/нет блока регистров/.test(msg(file(2, [chunk('SPCR', spcr(0)), chunk('RAMP', ramp(0, pages[0], false))]))) && /нет страниц памяти/.test(msg(file(2, [chunk('Z80R', z80r(c))]))),
    `szx без Z80R → «${msg(file(2, [chunk('SPCR', spcr(0)), chunk('RAMP', ramp(0, pages[0], false))]))}», без RAMP → «${msg(file(2, [chunk('Z80R', z80r(c))]))}»`);
  ok(/обрывается за концом файла/.test(msg(full.subarray(0, full.length - 100))) && /оборванный заголовок блока/.test(msg(new Uint8Array([...full, 1, 2, 3]))),
    `szx оборванный → «${msg(full.subarray(0, full.length - 100))}»`);
  ok(/длина блока регистров \(35\)/.test(msg(file(2, [chunk('Z80R', z80r(c).slice(0, 35))]))) && /страница памяти 3 короче/.test(msg(file(2, [chunk('Z80R', z80r(c)), chunk('RAMP', [0, 0, 3, 1, 2, 3])]))),
    `szx: короткий Z80R → «${msg(file(2, [chunk('Z80R', z80r(c).slice(0, 35))]))}»`);
  const short = file(2, [chunk('Z80R', z80r(c)), chunk('RAMP', [1, 0, 0, ...zlib.deflateSync(new Uint8Array(100))])]);   // сжатая страница разворачивается не в 16K
  const broken = file(2, [chunk('Z80R', z80r(c)), chunk('RAMP', [1, 0, 0, 0x78, 0x9C, 1, 2, 3])]);                         // битый поток zlib
  ok(/развернулась в 100 байт/.test(msg(short)) && msg(broken) !== 'прочитался', `szx: сжатая страница не 16K → «${msg(short)}», битый zlib → «${msg(broken)}»`);
  // версия 1.0: в Z80R после тактов 4 резервных байта, memptr нет — регистры читаются
  const v10 = parseSZX(file(2, [chunk('Z80R', [...z80r(c).slice(0, 33), 0, 0, 0, 0]), chunk('RAMP', ramp(0, pages[0], false))], [1, 0]));
  ok(v10.version === '1.0' && v10.regs.A === c.a && v10.regs.wz === undefined && v10.regs.halted === undefined, `szx 1.0: A=$${v10.regs.A.toString(16)}, без memptr и флагов HALT/EI`);
}
process.exit(fails ? 1 : 0);
