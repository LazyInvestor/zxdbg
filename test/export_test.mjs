// Экспорт на тестовой фикстуре: дизасемблирование → .asm (sjasmplus) → сборка → все банки бит-в-бит;
// экспорт меток (.sym), skool-файл, разбор меток. Круговой шаг требует sjasmplus в PATH — без него пропускается.
//   node test/export_test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { Spectrum } from '../js/machine.js';
import { analyze } from '../js/analyze.js';
import { Symbols } from '../js/symbols.js';
import { Annotations } from '../js/annotations.js';
import { Program } from '../js/funcs.js';
import { exportAsm, exportSym, exportSkool, parseLabels } from '../js/export.js';
import { PAGE } from '../js/consts.js';
import { ROM128, SNA, SYM, sym, skip } from './lib/res.mjs';
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const A = sym();
const m = new Spectrum('s128', ROM128());
m.loadSNA(SNA());
const c = m.cpu;
const exec = new Uint8Array(8 * PAGE / 8);
for (let f = 0; f < 600; f++) { const fr = c.frame; do { const ph = m.phys(c.pc); exec[ph >> 3] |= 1 << (ph & 7); c.step(); } while (c.frame === fr); }
// карта кода каждого банка (окно $C000) + срезы текущей карты [rom, 5, 2, 3]
// карта кода каждого банка как в сессии: банки текущей карты — срезами окна из общего анализа, прочие — своим окном $C000
const map = Array.from(m.map);
const r23 = analyze(m.mem, map, { seeds: [c.pc], executed: exec, romBase: 8 });
const pageCode = new Map();
for (let p = 0; p < 8; p++) {
  if (p === 2) pageCode.set(p, r23.code.subarray(2 * 2048, 3 * 2048));
  else if (p === 5) pageCode.set(p, r23.code.subarray(1 * 2048, 2 * 2048));
  else pageCode.set(p, (p === map[3] ? r23 : analyze(m.mem, [8, 5, 2, p], { seeds: [c.pc], executed: exec, romBase: 8 })).code.subarray(3 * 2048, 4 * 2048));
}
const syms = new Symbols(); syms.loadSym(SYM());
const ann = new Annotations();
const beatPh = 2 * PAGE + (A.BEAT & 0x3FFF);
ann.setLabel(beatPh, 'beat_routine'); ann.setComment(beatPh, 'обновление каждый кадр');
ann.setFunction(beatPh, { name: 'beat_routine', source: 'ai', title: 'frame tick', summary: 'Считает кадры и рисует.', model: 'test' });
const label = (p, off) => ann.labels.get(p * PAGE + off) || syms.label(p, (p === 5 ? 0x4000 : p === 2 ? 0x8000 : 0xC000) | off);
const prog = new Program({ mem: m.mem, romBase: 8, ramPages: 8, map: () => map, label });
for (const p of [5, 2, 3]) prog.setCode(p, pageCode.get(p));
for (const p of [0, 1, 4, 6, 7]) prog.setCode(p, pageCode.get(p));
const p2 = prog.page(2);
ok(p2.funcs.length >= 14 && p2.funcs.some(f => f.off === 0) && p2.funcs.some(f => f.off === (A.BEAT & 0x3FFF)) && p2.funcs.some(f => f.off === (A.IM2HANDLER & 0x3FFF)), `функции банка 2: ${p2.funcs.length} (START со смещением 0, BEAT, IM2HANDLER есть)`);
ok(prog.page(0).funcs.length === 1 && prog.page(0).funcs[0].off === 0 && prog.page(3).funcs.length === 1, `функции в чужих банках: банк 0 — ${prog.page(0).funcs.length}, банк 3 — ${prog.page(3).funcs.length}`);
const ctx = { name: 'zxtest.sna', mem: m.mem, romBase: 8, ramPages: 8, pageCode, label, comment: ph => ann.comments.get(ph) || null, fnInfo: ph => ann.fnInfo(ph), vars: ann.vars, stats: ann.stats,
  allLabels: () => [...ann.labels], userData: new Set(), userLabelsIn: p => [...ann.labels].filter(([ph]) => ph >> 14 === p).map(([ph]) => ph & 0x3FFF),
  fnEntriesIn: p => { const pg = prog.page(p); return pg.funcs.map(f => f.off); } };
const r = exportAsm(ctx);
ok(/beat_routine:/.test(r.text) && /; обновление каждый кадр/.test(r.text) && /; ┌─ beat_routine — frame tick/.test(r.text), 'метка, комментарий и карточка функции попали в листинг');
ok(/^START:/m.test(r.text) && /^MAIN:/m.test(r.text) && /device zxspectrum48/.test(r.text) && r.bins.length === 6, `экспорт asm: ${r.text.split('\n').length} строк, ${r.stats.ins} инструкций, банков ${r.bins.length} (${r.bins.map(b => b.page).join(',')})`);
ok(/call\s+beat_routine/.test(r.text) && /jr\s+nc, MAIN/.test(r.text), 'в листинге имена меток в call/jr');
// экспорт меток (метки пользователя)
const symText = exportSym(ctx);
ok(/beat_routine: EQU 0x94F0/.test(symText), `sym: ${symText.split('\n').length} строк, beat_routine на месте`);
// skool-файл: функции с заголовками
const skool = exportSkool(ctx, prog);
ok(/; @label=beat_routine/.test(skool) && /^; b32768: START/m.test(skool) && /^c32768 START: di/m.test(skool) && !/^; b32768: L2_0/m.test(skool), `skool: ${skool.split('\n').length} строк, @label=beat_routine, b32768: START, инструкция c32768`);
// круговой шаг: сборка sjasmplus и сравнение банков
let hasAsm = true;
try { execSync('sjasmplus --version', { stdio: 'pipe' }); } catch { hasAsm = false; }
if (!hasAsm) skip('круговая сборка (нет sjasmplus в PATH)');
else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zxdbg-rt-'));
  fs.writeFileSync(path.join(dir, 'zxtest.asm'), r.text);
  let asmErr = '';
  try { execSync('sjasmplus zxtest.asm', { cwd: dir, stdio: 'pipe' }); } catch (e) { asmErr = String(e.stderr || e.stdout).split('\n').filter(l => /error/i.test(l)).slice(0, 5).join('\n'); }
  ok(!asmErr, `sjasmplus: ${asmErr || 'собралось без ошибок'}`);
  let bad = 0;
  for (const b of r.bins) {
    const bin = new Uint8Array(fs.readFileSync(path.join(dir, b.file)));
    let diff = 0; for (let i = 0; i < PAGE; i++) if (bin[i] !== m.mem[b.page * PAGE + i]) diff++;
    if (diff) console.log(`  FAIL банк ${b.page}: отличий ${diff}`);
    bad += diff;
  }
  ok(r.bins.length === 6 && bad === 0, `экспорт: ${r.bins.length} банков → сборка sjasmplus ${bad ? `НЕ СОВПАЛА (${bad} байт)` : 'совпала бит-в-бит'}`);
  fs.rmSync(dir, { recursive: true, force: true });
}
// импорт меток
const imp = parseLabels('FOO: EQU 0x1234\nBAR equ $5678 ; x\nBAZ = 9\n|src/a.asm|12|src/a.asm|10|3|C000|L|mod,label,local\n');
const names = imp.labels.map(l => l.name + '=' + l.value.toString(16)).join(' ');
if (!/FOO=1234/.test(names) || !/BAR=5678/.test(names) || !/BAZ=9/.test(names)) { console.log('  FAIL parseLabels:', names); fails++; }
ok(/FOO=1234/.test(names) && /BAR=5678/.test(names) && /BAZ=9/.test(names), `parseLabels: ${names}`);
// v1.0.2: настоящий sjasmplus SLD v1 (строка начинается с имени файла, значение десятичное), константы — тип K
{ const imp2 = parseLabels('sldtest.asm|3||0|2|32768|L|,MAIN,\nsldtest.asm|9||0|2|33000|L|,mod.sub\nsldtest.asm|11||0|-1|12|K|,CONST\n');
  const nm = imp2.labels.map(l => l.name + '=' + l.value.toString(16) + (l.pages ? '@' + l.pages.join('.') : '')).join(' ');
  ok(/MAIN=8000@2/.test(nm) && /mod\.sub=80e8@2/.test(nm) && /CONST=c\b/.test(nm), `SLD v1 (sjasmplus ≥ 1.15): ${nm}`); }
{ const imp3 = parseLabels('|src/a.asm|12|src/a.asm|10|3|C000|L|mod,label,local\n');
  ok(imp3.labels.length === 1 && imp3.labels[0].name === 'local' && imp3.labels[0].value === 0xC000 && imp3.labels[0].pages.join() === '3', `SLD с ведущей «|»: ${imp3.labels.map(l => l.name + '=' + l.value.toString(16))}`); }
console.log(fails ? `export: ${fails} FAIL` : 'export: ok');
process.exit(fails ? 1 : 0);
