// Динамическая проверка декодера на тестовой фикстуре: после каждой выполненной инструкции PC равен
// либо адресу за инструкцией (длина из decode), либо цели перехода; halt и прерывания — отдельно.
//   node test/decode_trace.mjs [frames]
import { Spectrum } from '../js/machine.js';
import { decode } from '../js/disasm.js';
import { ROM128, SNA } from './lib/res.mjs';
const m = new Spectrum('s128', ROM128());
m.loadSNA(SNA());
const c = m.cpu;
const mem = a => m.mem[m.phys(a)];
const frames = +process.argv[2] || 600;
let n = 0, bad = 0;
const fails = [];
for (let f = 0; f < frames && bad < 20; f++) {
  const fr = c.frame;
  do {
    const pc = c.pc, d = decode(pc, mem), next0 = (pc + d.len) & 0xFFFF;
    c.step();
    n++;
    if (c.evt) continue;                                  // прерывание/NMI
    const np = c.pc;
    // блоки могут прерываться (PC откатывается на начало), halt держит PC
    const ok = d.flow === 'none' || d.flow === 'nop' || d.flow === 'halt' ? np === next0 || d.flow === 'halt'
      : d.flow === 'block' ? np === next0 || np === pc
      : d.flow === 'ret' || d.flow === 'retcc' || d.flow === 'retn' || d.indirect ? true
      : d.flow === 'jmp' || d.flow === 'jcc' ? (np === next0 || np === d.target)
      : np === d.target;
    if (!ok) { bad++; fails.push(`frame ${f}: pc=${pc.toString(16)} ${d.mnem} flow=${d.flow} len=${d.len} target=${(d.target || 0).toString(16)} next=${np.toString(16)}`); }
  } while (c.frame === fr);
}
console.log(`${n} инструкций проверено, ошибок: ${bad}`);
for (const x of fails.slice(0, 20)) console.log('  ' + x);
process.exit(bad ? 1 : 0);
