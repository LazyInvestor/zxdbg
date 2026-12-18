// AY: формы огибающей — трасса всех 16 форм на 70 тактов сверяется с формами реального чипа.
//   node test/ay_test.mjs
import { AY } from '../js/ay.js';
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const trace = (shape, n) => { const a = new AY(); a.regs[13] = shape; a.restart(); const out = []; for (let i = 0; i < n; i++) { out.push(a.env.vol); a.tickEnv(); } return out; };
const half = (from, to) => { const out = []; for (let v = from; ; v += from < to ? 1 : -1) { out.push(v); if (v === to) break; } return out; };
const down = half(15, 0), up = half(0, 15);
// треугольник: полупериоды по 16 значений, экстремум держится два такта (счётчик чипа 0..31)
const tri = (start, n) => { const out = []; let v = start, dir = start === 15 ? -1 : 1; while (out.length < n) { out.push(v); if (v === (dir < 0 ? 0 : 15)) { out.push(v); dir = -dir; } v += dir; } return out; };
const expect = {
  0: [...down, ...Array(54).fill(0)], 1: null, 2: null, 3: null,                       // без continue — один спад и 0
  4: [...up, ...Array(54).fill(0)], 5: null, 6: null, 7: null,                          // без continue — один подъём и 0
  8: [...down, ...down, ...down, ...down.slice(0, 6)],                                  // спад повторяется
  9: [...down, ...Array(54).fill(0)],                                                   // спад, удержание 0
  10: tri(15, 70),
  11: [...down, ...Array(54).fill(15)],                                                 // спад, удержание 15
  12: [...up, ...up, ...up, ...up.slice(0, 6)],                                          // подъём повторяется
  13: [...up, ...Array(54).fill(15)],                                                   // подъём, удержание 15
  14: tri(0, 70),
  15: [...up, ...Array(54).fill(0)],                                                    // подъём, удержание 0
};
expect[1] = expect[0]; expect[2] = expect[0]; expect[3] = expect[0];
expect[5] = expect[4]; expect[6] = expect[4]; expect[7] = expect[4];
for (const shape of Object.keys(expect)) {
  const got = trace(+shape, expect[shape].length);
  const bad = got.findIndex((v, i) => v !== expect[shape][i]);
  ok(bad < 0, `форма ${shape}: ${got.slice(0, 40).join(' ')}…${bad < 0 ? '' : ` — расхождение на такте ${bad}: ${got[bad]} ≠ ${expect[shape][bad]}`}`);
}
// перезапуск в середине: запись в регистр 13 стартует заново с текущей формы
{
  const a = new AY(); a.regs[13] = 10; a.restart(); for (let i = 0; i < 20; i++) a.tickEnv();
  a.regs[13] = 13; a.restart();
  ok(a.env.vol === 0 && !a.env.stopped, 'перезапуск с формой 13: снова с нуля');
  for (let i = 0; i < 15; i++) a.tickEnv();
  for (let i = 0; i < 10; i++) a.tickEnv();
  ok(a.env.vol === 15 && a.env.stopped, 'форма 13 после перезапуска: удержание 15');
}
console.log(fails ? `ay: ${fails} FAIL` : 'ay: ok');
process.exit(fails ? 1 : 0);
