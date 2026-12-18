// Статический анализ на тестовой фикстуре: код по точкам входа и меткам, цели call, xrefs;
// исполненное в окне $8000 находится и статически; обработчик IM 2 — по листингу/исполнению.
import { Spectrum } from '../js/machine.js';
import { analyze, XR } from '../js/analyze.js';
import { Symbols } from '../js/symbols.js';
import { MNEMONICS } from '../js/disasm.js';
import { PAGE } from '../js/consts.js';
import { ROM128, SNA, SYM, LST, sym } from './lib/res.mjs';
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const A = sym();
const m = new Spectrum('s128', ROM128());
m.loadSNA(SNA());
const S = new Symbols();
S.loadSym(SYM());
const labels = S.list.filter(s => s.value >= 0x4000).map(s => s.value);
const map = [8, 5, 2, 3];
const count = bm => bm.reduce((a, b) => a + b.toString(2).replace(/0/g, '').length, 0);
const isCode = (r, a) => r.code[a >> 3] >> (a & 7) & 1;
const inRom = a => a < 0x4000;                           // с настоящим ПЗУ анализируется и его код

let t0 = performance.now();
const r = analyze(m.mem, map, { seeds: [0x8000], labels, romBase: 8 });
const nIns = count(r.code);
const nOwn = [...Array(0x8000)].map((_, i) => 0x8000 + i).filter(a => isCode(r, a)).length;
ok(nOwn > 120 && nOwn < 200, `анализ 64K: ${nOwn} инструкций в окне $8000 (всего ${nIns}), целей call ${r.funcs.length}, ${(performance.now() - t0).toFixed(1)} мс`);
// каждая подпрограмма банка 2 — код с первой же метки (второй проход: метка сразу после ret/jp)
for (const n of ['START', 'FRAME_WAIT', 'FAR_CALL', 'SETBANK3', 'FILL16', 'AT_LINE', 'PIX_STRIPE', 'TONE_SET', 'AY_REG', 'SIN8', 'SCROLL_ATTR', 'mix8', 'BEAT']) {
  ok(isCode(r, A[n]), `${n} ($${A[n].toString(16)}) — код`);
}
ok(!isCode(r, A.IM2HANDLER), 'IM2HANDLER без подсказок — не найден (адрес только в таблице векторов)');
ok(!isCode(r, 0x9800) && !isCode(r, 0x9000) && !isCode(r, 0x9200) && !isCode(r, 0xBD00) && !isCode(r, 0xBF00), 'таблицы (адреса растра, синус, байты, векторы) — не код');
// цели call — логические адреса (регресс: возвращались физические: банк 5 и ПЗУ давали адреса вне 64K)
ok(r.funcs.every(f => f >= 0 && f < 0x10000), `цели call — в пределах 64K: ${r.funcs.filter(f => f >= 0x10000).length} вне`);
const called = ['FRAME_WAIT', 'FAR_CALL', 'SETBANK3', 'AT_LINE', 'PIX_STRIPE', 'TONE_SET', 'AY_REG', 'SCROLL_ATTR', 'mix8', 'BEAT'];
const notCalled = ['START', 'IM2HANDLER', 'FILL16', 'SIN8'];
for (const n of called) ok(r.funcs.includes(A[n]), `цель call: ${n}`);
for (const n of notCalled) ok(!r.funcs.includes(A[n]), `не цель call: ${n}`);
// xrefs: вызовы BEAT из MAIN, данные — чтение/запись
const xr = r.xrefsTo.get(2 * PAGE + (A.BEAT & 0x3FFF)) || [];
ok(xr.length >= 2 && xr[0] === 2 * PAGE + (A.MAIN + 5) - 0x8000 && xr[1] === XR.call, `xrefs к BEAT: ${xr.length / 2}, первый — call из $${(A.MAIN + 5).toString(16)}`);
const xSeed = r.xrefsTo.get(2 * PAGE + (A.seed & 0x3FFF)) || [];
ok(xSeed.filter((v, i) => i & 1).every(v => v === XR.r || v === XR.w) && xSeed.length >= 4, `xrefs к seed: только чтение/запись (${xSeed.filter((v, i) => i & 1).join(',')})`);
{ const xf = r.xrefsFrom.get(A.MAIN + 5) || []; ok(xf[0] === A.BEAT && xf[1] === XR.call && xf.length === 2, `xrefsFrom(call BEAT в $${(A.MAIN + 5).toString(16)}): ${xf.join(',')}`); }
{ const xj = r.xrefsFrom.get(0x8061) || []; ok(xj.length === 0, `jp (hl): цель неизвестна, xrefsFrom пуст (${xj.length})`); }

// прогон с покрытием: исполненное в банке 2 (кроме обработчика IM 2) найдено и без executed
m.setContention(false);
const exec = new Uint8Array(8 * PAGE / 8);
const c = m.cpu;
for (let f = 0; f < 400; f++) { const fr = c.frame; do { const p = m.phys(c.pc); exec[p >> 3] |= 1 << (p & 7); c.step(); } while (c.frame === fr); }
let miss = 0, tot = 0, im2 = 0;
for (let p = 2 * PAGE; p < 3 * PAGE; p++) if (exec[p >> 3] >> (p & 7) & 1) {
  tot++;
  const a = 0x8000 | (p & 0x3FFF);
  if (a >= A.IM2HANDLER && a < A.IM2HANDLER + 0x20) { im2++; continue; }
  if (!isCode(r, a)) miss++;
}
ok(tot > 150 && miss === 0, `исполнявшихся адресов в банке 2: ${tot} (из них в обработчике IM 2: ${im2}), не найдено статически: ${miss}`);
// с executed находятся и обработчик, и код чужих банков в окне $C000
let seen7 = 0;
for (let f = 0; f < 20; f++) { const fr = c.frame; do { c.step(); } while (c.frame === fr); }          // банк 3 в окне $C000 (шум каждые 16 кадров)
const r2 = analyze(m.mem, map, { seeds: [0x8000], labels, executed: exec, romBase: 8 });
ok(isCode(r2, A.IM2HANDLER) && isCode(r2, A.IM2HANDLER + 0x15) && !isCode(r2, A.IM2HANDLER + 0x21), 'с executed: обработчик IM 2 — код, сразу после ret — нет');
ok(r2.funcs.includes(A.BEAT) && r2.funcs.length >= r.funcs.length, `с executed: целей call ${r2.funcs.length} (было ${r.funcs.length})`);
const r0 = analyze(m.mem, [8, 5, 2, 0], { seeds: [0x8000], labels, executed: exec, romBase: 8 });
ok(isCode(r0, 0xC000) && isCode(r0, 0xC008) && !isCode(r0, 0xC017), 'банк 0 в $C000 (по executed): B0_TITLE — код, после ret пусто');
ok(r0.funcs.includes(A.FILL16), `цель call из окна $C000 — логический адрес FILL16 ($${A.FILL16.toString(16)})`);
const r0b = analyze(m.mem, [8, 5, 2, 0], { seeds: [0x8000], labels, executed: exec, romBase: 8 });
ok(r0b.code.every((v, i) => v === r0.code[i]) && r0b.funcs.join() === r0.funcs.join(), 'повторный анализ: та же карта кода и цели call');
// листинг: строки-мнемоники → код, db/dw/ds → данные (как в Debugger.analysis)
{
  S.loadLst(LST(), m.mem);
  const forceCode = [], forceData = [];
  for (const [la, l] of S.matchedLines(map, m.mem)) {
    const t = l.text.trim().replace(/^[.\w@$]+:\s*/, '');
    const first = (t.split(/[\s(,]+/)[0] || '').toLowerCase();
    if (first && MNEMONICS.has(first)) forceCode.push(la); else for (let i = 0; i < l.bytes.length; i++) forceData.push(la + i);
  }
  const rl = analyze(m.mem, map, { seeds: [0x8000], labels, forceCode, forceData, romBase: 8 });
  ok(isCode(rl, A.IM2HANDLER) && forceCode.length > 100 && forceData.length > 800, `по листингу: обработчик IM 2 — код (${forceCode.length} строк кода, ${forceData.length} байт данных)`);
  for (let i = 0; i < forceData.length; i++) if (isCode(rl, forceData[i])) { ok(false, `байт данных $${forceData[i].toString(16)} отмечен кодом`); break; }
  ok(!isCode(rl, 0x9800) && !isCode(rl, 0x9000), 'по листингу: таблицы — данные');
}
console.log(fails ? `analyze: ${fails} FAIL` : 'analyze: ok');
process.exit(fails ? 1 : 0);
