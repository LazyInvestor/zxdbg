import { Spectrum } from '../js/machine.js';
import { Debugger } from '../js/debug.js';
import { readFileSync } from 'node:fs';
import { ROM128, EXAMPLE } from './lib/res.mjs';
const m = new Spectrum('s128', ROM128());
m.loadSNA(new Uint8Array(readFileSync(EXAMPLE('rainbow/build/rainbow.sna'))));
const dbg = new Debugger(m);
const c = m.cpu;
console.log('load pc', c.pc.toString(16), 'sp', c.sp.toString(16), 't', c.t, 'frame', c.frame, 'frameLen', c.frameLen, 'intWindow', c.intWindow, 'intBoundary', c.intBoundary, 'contention', m.contention);
dbg.command('run');
// пошагово первые 14 шагов
for (let i = 0; i < 14; i++) { const pc = c.pc, t = c.t, fr = c.frame; dbg.step1(); console.log(`шаг ${i}: pc ${pc.toString(16)} → ${c.pc.toString(16)}  t ${t} → ${c.t} frame ${fr} → ${c.frame}  bc ${c.bc().toString(16)} sp ${c.sp.toString(16)} iff1 ${c.iff1}`); }
// теперь по «кадрам» отладчика
for (let i = 0; i < 6; i++) { const n = dbg.run(1, 500); console.log(`run(1): вернулось ${n}, pc ${c.pc.toString(16)} t ${c.t} frame ${c.frame} bc ${c.bc().toString(16)} de ${c.de().toString(16)} sp ${c.sp.toString(16)} running ${dbg.running} reason ${dbg.reason}`); }
EOF`
node test/rainbow_tmp.mjs 2>&1 | cut -c1-200; rm test/rainbow_tmp.mjs
__zcode_status=$?
if [ "$__zcode_status" -eq 0 ]; then pwd -P > '/var/folders/7t/8947xs4d3bs410lvd875jxbh0000gn/T/zcode-7c04a4f9-3f49-41f3-a286-d533c22caee7-cwd'; fi
exit "$__zcode_status"