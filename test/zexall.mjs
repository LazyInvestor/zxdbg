// Прогон ZEXALL (zexlax) на ядре z80.js. CP/M-версия zexall.com грузится в 0x0100,
// BDOS (CALL 5) эмулируется: функция 9 = печать строки до '$', JP 0 = конец.
//   node test/zexall.mjs <zexall.com> [имя-теста]
import fs from 'node:fs';
import { Z80 } from '../js/z80.js';

const file = process.argv[2];
const only = process.argv[3];
if (!file) { console.error('usage: node test/zexall.mjs <zexall.com> [test]'); process.exit(2); }
const mem = new Uint8Array(65536);
mem.set(fs.readFileSync(file), 0x0100);
mem[0x0006] = 0x00; mem[0x0007] = 0xF0;            // SP из (0006)

if (only) {                                         // оставить в таблице один тест
  let tests = 0;
  for (let i = 0x100; i < 0x200; i++) if (mem[i] === 0x21 && mem[i + 3] === 0x7E && mem[i + 4] === 0x23 && mem[i + 5] === 0xB6) { tests = mem[i + 1] | mem[i + 2] << 8; break; }
  let p = tests, found = 0;
  const names = [];
  const name = (s) => { let o = ''; for (let i = 0; i < 30; i++) { const ch = s[65 + i]; if (ch === 0x24) break; o += String.fromCharCode(ch); } return o.replace(/\.+$/, ''); };
  for (;;) {
    const a = mem[p] | mem[p + 1] << 8;
    if (!a) break;
    const nm = name(mem.subarray(a, a + 96));
    names.push(nm);
    if (nm.includes(only)) found = a;
    p += 2;
  }
  if (only === '--list') { console.log(names.join('\n')); process.exit(0); }
  if (!found) { console.error('test not found'); process.exit(2); }
  mem[tests] = found & 0xFF; mem[tests + 1] = found >> 8; mem[tests + 2] = 0; mem[tests + 3] = 0;
}

let out = "", done = false, insns = 0;
const bus = {
  rd: a => mem[a],
  wr: (a, v) => { mem[a] = v; },
  in: () => 0xFF,
  out: () => {},
};
const cpu = new Z80(bus);
cpu.frameLen = 1e15; cpu.intBoundary = true; cpu.pc = 0x0100;
const t0 = Date.now();
while (!done) {
  if (cpu.pc === 0x0005) {                          // BDOS
    if (process.env.DBG && insns < 1e9) console.error('BDOS', insns, 'c=', cpu.c, 'de=', (cpu.d<<8|cpu.e).toString(16), 'sp', cpu.sp.toString(16), 'ret', (mem[cpu.sp]|mem[cpu.sp+1]<<8).toString(16));
    if (cpu.c === 9) { let a = cpu.d << 8 | cpu.e; while (mem[a] !== 0x24) out += String.fromCharCode(mem[a++]); }
    else if (cpu.c === 2) out += String.fromCharCode(cpu.e);
    else if (cpu.c === 0xB) out += '\n[console input requested]\n';
    cpu.pc = mem[cpu.sp] | mem[cpu.sp + 1] << 8; cpu.sp += 2;
    continue;
  }
  if (cpu.pc === 0x0000) { done = true; break; }
  cpu.step();
  insns++;
  if (insns > 6e9) { out += '\n[timeout: too many instructions]\n'; break; }
}
const secs = (Date.now() - t0) / 1000;
process.stdout.write(out);
let pass = 0, fail = 0;
for (const line of out.split('\n')) {
  if (/ERROR/.test(line)) { fail++; console.log('FAIL: ' + line); }
  else if (/OK\s*$/.test(line)) pass++;
}
console.log(`\n${pass} passed, ${fail} failed; ${insns} instructions in ${secs.toFixed(1)}s (${(insns / secs / 1e6).toFixed(1)}M/s)`);
process.exit(fail ? 1 : 0);
