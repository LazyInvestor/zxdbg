// Анализ функций: эффекты инструкций по регистрам (effect), IN/OUT/MOD/PRESERVES на подпрограммах фикстуры,
// границы функций и блоки. Регрессы: ld hl,nn / ld ix,nn не отмечали запись пары (HL попадал во «входы» любой
// функции, начинающейся с ld hl,nn); сохраняемые push/pop регистры попадали во «входы» (bc у обёртки портов AY).
import { Spectrum } from '../js/machine.js';
import { analyze } from '../js/analyze.js';
import { Program, effect, describeFeatures } from '../js/funcs.js';
import { decode, text } from '../js/disasm.js';
import { Symbols } from '../js/symbols.js';
import { PAGE } from '../js/consts.js';
import { ROM128, SNA, SYM, sym } from './lib/res.mjs';
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const S = (s) => [...s].join(',');
// ---- effect(): чтение/запись атомов
{
  const mem = new Uint8Array(4);
  const dec = (code) => { mem.set(code); return decode(0x8000, a => mem[a - 0x8000] ?? 0); };
  const eff = (code) => { const e = effect(dec(code)); const so = s => [...s].sort().join(','); return `${so(e.rd)} → ${so(e.wr)}`; };
  const need = (code, want, label) => ok(eff(code) === want, `${label || text(dec(code))}: ${eff(code)} (ожидалось ${want})`);
  need([0x21, 0x34, 0x12], ' → h,l', 'ld hl,nn');
  need([0xDD, 0x21, 0x00, 0x40], ' → ix', 'ld ix,nn');
  need([0x01, 0x00, 0x80], ' → b,c', 'ld bc,nn');
  need([0xF9], 'h,l → sp', 'ld sp,hl');
  need([0x2A, 0x00, 0x90], ' → h,l', 'ld hl,(nn)');
  need([0x22, 0x00, 0x90], 'h,l → ', 'ld (nn),hl');
  need([0xED, 0x4B, 0x00, 0x90], ' → b,c', 'ld bc,(nn)');
  need([0x77], 'a,h,l → ', 'ld (hl),a');
  need([0x7E], 'h,l → a', 'ld a,(hl)');
  need([0xED, 0xB0], 'b,c,d,e,h,l → b,c,d,e,f,h,l', 'ldir');
  need([0x19], 'd,e,h,l → f,h,l', 'add hl,de');          // add hl,rp меняет флаги
  need([0xED, 0xA1], 'a,b,c,h,l → b,c,f,h,l', 'cpi');    // cpi/cpd: HL инкрементируется/декрементируется
  need([0xED, 0xA9], 'a,b,c,h,l → b,c,f,h,l', 'cpd');
  need([0xED, 0x52], 'd,e,f,h,l → f,h,l', 'sbc hl,de');
  need([0xDD, 0xE5], 'ix,sp → sp', 'push ix');
  need([0xE1], 'sp → h,l', 'pop hl');
  need([0xDD, 0xE3], 'ix,sp → ix', 'ex (sp),ix');
  need([0x08], "a,a',f,f' → a,a',f,f'", 'ex af,af\'');
  need([0x80], 'a,b → a,f', 'add a,b');
  need([0xB8], 'a,b → f', 'cp b');
  need([0x04], 'b → b,f', 'inc b');
  need([0x03], 'b,c → b,c', 'inc bc');
  need([0x10, 0xFE], 'b → b', 'djnz');
  need([0xC3, 0, 0x81], ' → ', 'jp nn');
  need([0xDA, 0, 0x81], 'f → ', 'jp c,nn');
  need([0xE9], 'h,l → ', 'jp (hl)');
  need([0xC5], 'b,c,sp → sp', 'push bc');
  need([0xED, 0xB0], 'b,c,d,e,h,l → b,c,d,e,f,h,l', 'ldir');
  need([0xC9], 'sp → sp', 'ret');
  need([0xD0], 'f,sp → sp', 'ret nc');
  need([0x76], ' → ', 'halt');
}
// ---- функции фикстуры: IN/OUT/MOD/сохраняет
const A = sym();
const m = new Spectrum('s128', ROM128());
m.loadSNA(SNA());
const c = m.cpu;
const exec = new Uint8Array(8 * PAGE / 8);
for (let f = 0; f < 600; f++) { const fr = c.frame; do { const ph = m.phys(c.pc); exec[ph >> 3] |= 1 << (ph & 7); c.step(); } while (c.frame === fr); }
const map = Array.from(m.map);
const r23 = analyze(m.mem, map, { seeds: [c.pc], executed: exec, romBase: 8 });
const syms = new Symbols(); syms.loadSym(SYM());
const prog = new Program({ mem: m.mem, romBase: 8, ramPages: 8, map: () => map, label: (p, off) => syms.label(p, (p === 5 ? 0x4000 : p === 2 ? 0x8000 : 0xC000) | off) });
for (const w of [1, 2, 3]) prog.setCode(map[w], r23.code.subarray(w * 2048, (w + 1) * 2048));
const pg2 = prog.page(2);
const fn = name => pg2.funcs.find(f => f.off === (A[name] & 0x3FFF));
const reg = f => prog.regs(f);
for (const [name, ins, outs, keeps] of [
  ['SCROLL_ATTR', '', 'A,F,DE,HL', ''],
  ['FRAME_WAIT', '', 'A,F', ''],
  ['AT_LINE', 'A', 'A,F,BC,HL,IX', ''],
  ['mix8', 'HL', 'A,F,BC,HL', ''],
  ['AY_REG', 'A,DE(E)', '', 'A,F,BC'],
  ['SETBANK3', 'A', 'A,F,BC', ''],
  ['TONE_SET', '', 'A,F', ''],
]) {
  const f = fn(name);
  const r = f && reg(f);
  ok(!!r, `${name}: анализ есть`);
  if (!r) continue;
  const sets = [r.in.join(','), r.out.join(','), r.keep.join(',')].map(x => x.split(',').filter(Boolean).sort().join(','));
  ok(sets[0] === ins.split(',').filter(Boolean).sort().join(',') && sets[1] === outs.split(',').filter(Boolean).sort().join(',') && sets[2] === keeps.split(',').filter(Boolean).sort().join(','),
    `${name}: IN ${sets[0] || '-'}  OUT ${sets[1] || '-'}  СОХРАНЯЕТ ${sets[2] || '-'}`);
}
// границы: функции не перекрываются, инструкции отсортированы; вызовы указывают на известные функции
ok(pg2.funcs.every(f => f.insns.every((x, i) => !i || x.off > f.insns[i - 1].off)) && pg2.funcs.every(f => f.end > f.entry), 'инструкции функций по адресам, конец после входа');
{
  const owners = new Map();
  let overlap = 0;
  for (const f of pg2.funcs) for (const x of f.insns) { if (owners.has(x.off) && owners.get(x.off) !== f) overlap++; owners.set(x.off, f); }
  ok(overlap === 0, `инструкция принадлежит одной функции (пересечений ${overlap})`);
}
{ const f = fn('BEAT'); ok(f && f.calls.length === 3 && f.tailCalls.length === 1 && f.calls.every(x => x.phys !== null && pg2.byEntry.has(x.phys)), `BEAT: вызовов ${f && f.calls.length} (+1 хвостовой), все цели — известные функции банка 2`); }
{ const f = fn('MAIN'); ok(f && f.tailCalls.length === 1 && f.calls.length === 2, `MAIN: хвостовой переход на себя, вызовов ${f && f.calls.length}`); }
// блоки: START — вход с offset 0, цикл на блоке, halt в конце
{
  const f = fn('START'), blocks = f.blocks;
  ok(blocks.length === 3 && blocks[0].start === 0 && blocks[1].term === 'jcc' && (blocks[1].tgt & 0x3FFF) === blocks[1].start && blocks[2].term === 'halt',
    `START: ${blocks.length} блока, самозациклен ${blocks.filter(b => b.term === 'jcc' && (b.tgt & 0x3FFF) === b.start).length}, halt ${blocks.filter(b => b.term === 'halt').length}`);
  ok(reg(f).in.length === 0, `START: входных регистров нет (${reg(f).in.join(',') || '-'}) — это точка входа программы`);
}
// вызыватель не обязан определять то, что вызываемый только сохраняет: TONE_SET → AY_REG
{ const f = fn('TONE_SET'); ok(f && !reg(f).in.includes('BC') && !reg(f).in.includes('F'), `TONE_SET: IN ${reg(f).in.join(',') || '-'} (без BC и F от обёртки AY_REG)`); }
// имена-догадки и признаки
// v1.0.2: имя «push hl; pop de; ret» — move_hl_de (было move_l_de)
{ const mem = new Uint8Array(PAGE).fill(0xC9); mem[0x100] = 0xE5; mem[0x101] = 0xD1; mem[0x102] = 0xC9;
  const code = new Uint8Array(PAGE >> 3); for (const o of [0x100, 0x101, 0x102]) code[o >> 3] |= 1 << (o & 7);
  const pr = new Program({ mem, romBase: 1, ramPages: 1, map: () => [0, 0, 0, 0], label: () => null });
  pr.setCode(0, code);
  const fs = pr.page(0).funcs;
  const g = fs.length ? pr.guess(fs[0]) : '(функций: ' + fs.length + ')';
  const gTxt = typeof g === 'object' ? JSON.stringify(g) : String(g);
  ok(/move_hl_de/.test(gTxt), `guessName push hl/pop de: ${gTxt}`); }
// v1.10.0: out ($fe),a / in a,($fe) — порт ULA независимо от старшего байта A (здесь A — выводимое значение бордюра);
// раньше попадание порта считалось только при известном A, и «запись #FE» не попадала в признаки и имена-догадки
{ const mem = new Uint8Array(PAGE).fill(0xC9); mem.set([0x3E, 0x05, 0xD3, 0xFE, 0xDB, 0xFE, 0xC9], 0x200);
  const code = new Uint8Array(PAGE >> 3); for (let o = 0x200; o < 0x207; o++) code[o >> 3] |= 1 << (o & 7);
  const pr = new Program({ mem, romBase: 1, ramPages: 1, map: () => [0, 0, 0, 0], label: () => null });
  pr.setCode(0, code);
  const f = pr.page(0).funcs.find(x => x.off === 0x200);
  const feats = f ? describeFeatures(f, pr).join(' | ') : '(нет функции)';
  ok(/запись #FE: 1/.test(feats) && /чтение #FE: 1/.test(feats), `порт ULA в out ($fe),a / in a,($fe): ${feats}`);
  ok(f && /read_keys/.test(JSON.stringify(pr.guess(f))), `имя-догадка по порту ULA: ${f ? JSON.stringify(pr.guess(f).slice(0, 2)) : ''}`); }
console.log(fails ? `funcs: ${fails} FAIL` : 'funcs: ok');
process.exit(fails ? 1 : 0);
