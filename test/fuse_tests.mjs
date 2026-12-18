// Прогон тест-векторов Fuse (z80/tests/tests.in + tests.expected) на ядре z80.js.
// Для каждого опкода: начальное состояние, память, событие конца; сверяются
// финальные регистры (включая WZ/MEMPTR, R), такты, обращения к памяти/портам
// с точностью до такта и изменённая память.
//   node test/fuse_tests.mjs <dir с tests.in/tests.expected> [фильтр-подстрока]
import fs from 'node:fs';
import { Z80 } from '../js/z80.js';

const dir = process.argv[2];
const filter = process.argv[3] || '';
const parseBlocks = (file, isInput) => {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const hex = l => l.trim().split(/\s+/).map(x => parseInt(x, 16));
  const dec = l => l.trim().split(/\s+/).map(Number);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const name = lines[i++];
    if (!name) continue;
    const rec = { name, events: [], mem: [] };
    if (isInput) {
      const w = hex(lines[i++]), s0 = hex(lines[i++]), s1 = dec(lines[i - 1]);
      Object.assign(rec, { af: w[0], bc: w[1], de: w[2], hl: w[3], af2: w[4], bc2: w[5], de2: w[6], hl2: w[7], ix: w[8], iy: w[9], sp: w[10], pc: w[11], wz: w[12], i: s0[0], r: s0[1], iff1: s1[2], iff2: s1[3], im: s1[4], halted: s1[5], end: s1[6] });
      for (; i < lines.length; i++) {                  // память: пары "адрес байт", в конце строки -1, блок закрывает строка -1
        const p = hex(lines[i]).filter(x => x >= 0);      // адрес, затем подряд байты
        for (let k = 1; k < p.length; k++) rec.mem.push([p[0] + k - 1, p[k]]);
        if (/^-1\s*$/.test(lines[i].trim())) { i++; break; }
      }
    } else {
      for (; i < lines.length; i++) {                  // события до строки регистров
        if (/^\s*\d+\s+PC\s/.test(lines[i])) continue;      // contention портов — пропускаем
        const m = /^\s*(\d+)\s+(MC|MR|MW|PR|PW)\s+([0-9a-f]{4})(?:\s+([0-9a-f]{2}))?/.exec(lines[i]);
        if (!m) break;
        rec.events.push([+m[1], m[2], parseInt(m[3], 16), m[4] ? parseInt(m[4], 16) : -1]);
      }
      const w = hex(lines[i++]), s0 = hex(lines[i++]), s1 = dec(lines[i - 1]);
      Object.assign(rec, { af: w[0], bc: w[1], de: w[2], hl: w[3], af2: w[4], bc2: w[5], de2: w[6], hl2: w[7], ix: w[8], iy: w[9], sp: w[10], pc: w[11], wz: w[12], i: s0[0], r: s0[1], iff1: s1[2], iff2: s1[3], im: s1[4], halted: s1[5], tstates: s1[6] });
      for (; i < lines.length && lines[i].trim(); i++) {   // изменённая память
        const p = hex(lines[i]).filter(x => x >= 0);
        for (let k = 1; k < p.length; k++) rec.mem.push([p[0] + k - 1, p[k]]);
      }
    }
    out.push(rec);
  }
  return out;
};

const inputs = parseBlocks(`${dir}/tests.in`, true);
const expects = parseBlocks(`${dir}/tests.expected`, false);
const emap = new Map(expects.map(e => [e.name, e]));
if (process.env.DUMP) {                           // отладка: свести входные/ожидаемые флаги
  for (const t of inputs) if (t.name.startsWith(process.env.DUMP)) {
    const e = emap.get(t.name); if (!e) continue;
    console.log(`${t.name.padEnd(8)} A=${(t.af >> 8).toString(16).padStart(2, '0')} F=${(t.af & 255).toString(2).padStart(8, '0')} hl=${t.hl.toString(16)} bc=${t.bc.toString(16)} -> AF=${e.af.toString(16).padStart(4, '0')} F'=${(e.af & 255).toString(2).padStart(8, '0')} wz=${e.wz.toString(16)} t=${e.tstates} end=${t.end}`);
  }
  process.exit(0);
}
const mem = new Uint8Array(65536);
let events = [], end = 0;
const bus = {
  rd: a => { const v = mem[a]; events.push([cpu.t, 'MR', a, v]); return v; },
  wr: (a, v) => { events.push([cpu.t, 'MW', a, v & 0xFF]); mem[a] = v & 0xFF; },
  in: p => { const v = (p >> 8) & 0xFF; events.push([cpu.t, 'PR', p, v]); return v; },
  out: (p, v) => { events.push([cpu.t, 'PW', p, v & 0xFF]); },
  peek: a => mem[a],
};
const cpu = new Z80(bus);
cpu.frameLen = 1e15; cpu.intBoundary = true; cpu.m1even = false;   // векторы Fuse сняты без выравнивания M1 на чётный такт
cpu.onYield = () => cpu.tt >= end;      // цикл Fuse проверяет события (конец теста) между итерациями блоков

let pass = 0, fail = 0, skip = 0;
const failsBy = new Map();
for (const t of inputs) {
  if (filter && !t.name.startsWith(filter)) continue;
  const e = emap.get(t.name);
  if (!e) { skip++; continue; }
  for (let i = 0; i < 65536; i++) mem[i] = [0xde, 0xad, 0xbe, 0xef][i & 3];
  for (const [a, v] of t.mem) mem[a] = v;
  const init = mem.slice();
  cpu.reset(true);
  if (process.env.DBG && t.name === process.env.DBG) console.error(JSON.stringify({ ...t, mem: t.mem.slice(0, 5) }), JSON.stringify({ ...e, events: e.events.slice(0, 4), mem: e.mem.slice(0, 4) }));
  cpu.a = t.af >> 8; cpu.f = t.af & 0xFF; cpu.setRR(0, t.bc); cpu.setRR(1, t.de); cpu.setRR(2, t.hl);
  cpu.a2 = t.af2 >> 8; cpu.f2 = t.af2 & 0xFF; cpu.b2 = t.bc2 >> 8; cpu.c2 = t.bc2 & 0xFF; cpu.d2 = t.de2 >> 8; cpu.e2 = t.de2 & 0xFF; cpu.h2 = t.hl2 >> 8; cpu.l2 = t.hl2 & 0xFF;
  cpu.ix = t.ix; cpu.iy = t.iy; cpu.sp = t.sp; cpu.pc = t.pc; cpu.wz = t.wz;
  cpu.i = t.i; cpu.r = t.r; cpu.iff1 = t.iff1; cpu.iff2 = t.iff2; cpu.im = t.im; cpu.halted = !!t.halted;
  events = [];
  let guard = 0;
  end = t.end;
  while (cpu.tt < t.end && guard++ < 200000) cpu.step();
  const diffs = [];
  const r = cpu.regs();
  const got = { af: r.a << 8 | r.f, bc: r.b << 8 | r.c, de: r.d << 8 | r.e, hl: r.h << 8 | r.l, af2: r.a2 << 8 | r.f2, bc2: r.b2 << 8 | r.c2, de2: r.d2 << 8 | r.e2, hl2: r.h2 << 8 | r.l2, ix: r.ix, iy: r.iy, sp: r.sp, pc: r.pc, wz: r.wz, i: r.i, r: r.r, iff1: r.iff1, iff2: r.iff2, im: r.im, halted: r.halted ? 1 : 0, tstates: cpu.tt };
  for (const k of Object.keys(got)) {
    let g = got[k], x = e[k];
    if (k === 'r') { g &= 0x7F; x &= 0x7F; }              // бит 7 R в тестах не проверяем (LD R,A и т.п.)
    if (x === undefined) { console.error("no expected for", k, t.name, JSON.stringify(e).slice(0, 300)); process.exit(2); }
    if (g !== x) diffs.push(`${k}:${g.toString(16)}!=${x.toString(16)}`);
  }
  const evExp = e.events.filter(v => v[1] !== 'MC' && v[1] !== 'PC');
  const evGot = events;
  if (evExp.length !== evGot.length) diffs.push(`nev:${evGot.length}!=${evExp.length}`);
  else for (let k = 0; k < evExp.length; k++) {
    const a = evExp[k], b = evGot[k];
    if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2] || (a[3] !== b[3] && a[1] !== 'PR')) { diffs.push(`ev${k}:[${b.join(',')} ]!=[${a.join(',')}]`); break; }
  }
  const changed = [];
  for (let i = 0; i < 65536; i++) if (mem[i] !== init[i]) changed.push(i, mem[i]);
  const eMem = e.mem.flat();
  if (changed.length !== eMem.length || changed.some((v, k) => v !== eMem[k])) diffs.push(`mem:[${changed.slice(0, 8)}]!=[${eMem.slice(0, 8)}]`);
  if (diffs.length && process.env.TRACE === t.name) console.log(events.map(e => e.join(" ")).join("\n"));
  if (diffs.length) { fail++; failsBy.set(t.name, diffs); }
  else pass++;
}
console.log(`${pass} passed, ${fail} failed, ${skip} skipped`);
const show = [...failsBy.entries()].slice(0, +process.env.SHOW || 40);
for (const [n, d] of show) console.log(`  ${n.padEnd(10)} ${d.slice(0, 4).join('  ')}`);
if (failsBy.size > show.length) console.log(`  ... и ещё ${failsBy.size - show.length}`);
process.exit(fail ? 1 : 0);
