// Рендер при свободном беге: кадры запрашиваются на границах кадров, в середине, с пропусками, при перемотке.
// Регресс: compose() брал низ из «прошлого полного кадра», который при свободном беге никто не обновлял.
//   node test/render_test.mjs
import fs from 'node:fs';
import { Spectrum } from '../js/machine.js';
import { REAL_ROM_PATH, skip } from './lib/res.mjs';
const romPath = REAL_ROM_PATH[48];
if (!romPath) { skip('ПЗУ 48K не найдено (rom/48.rom или $ZXDBG_ROM48)'); process.exit(0); }
const rom = new Uint8Array(fs.readFileSync(romPath));
const m = new Spectrum('s48', null); m.setRomImage('48', rom); m.reset(true); m.autoRender = false;
const at = (x, y) => (m.imgCur[y * 320 + x] >>> 0).toString(16).padStart(8, '0');
let bad = 0;
const expect = (c, msg) => { if (!c) { bad++; console.log('  FAIL', msg); } };
for (let i = 0; i < 150; i++) { m.runFrame(); m.compose(); }
expect(at(10, 10) === 'ffd8d8d8' && at(160, 120) === 'ffd8d8d8' && at(160, 236) === 'ffd8d8d8', `после загрузки всё белое: ${at(10, 10)} ${at(160, 120)} ${at(160, 236)}`);
// в нижней левой клетке (линия 23, знак 0) — «©»: пиксель в центре знака должен быть чёрным (00000000)
let dark = 0; for (let y = 24 + 184; y < 24 + 192; y++) for (let x = 32; x < 40; x++) if (at(x, y) === 'ff000000') dark++;
expect(dark > 8, `знак © в строке 23: тёмных пикселей ${dark}`);
// середина кадра: строки под лучом дорисовываются
for (let i = 0; i < 3; i++) { m.runFrame(); }
const f = m.cpu.frame; do { m.cpu.step(); } while (m.cpu.t < 30000);
const u = m.compose();
expect(u === Math.floor(30000 / 224) - 40, `beamRow при t=30000: ${u}`);
expect(at(10, 10) === 'ffd8d8d8' && at(160, 236) === 'ffd8d8d8', 'после compose в середине кадра изображение целое');
// перемотка назад внутри кадра: хвост перерисован
do { m.cpu.step(); } while (m.cpu.t < 60000);
m.compose();
do { m.cpu.step(); } while (m.cpu.t < 69880);
const u2 = m.compose();
expect(u2 > 200 && at(160, 236) === 'ffd8d8d8', `перемотка: beamRow ${u2}, низ ${at(160, 236)}`);
// пропуск кадров: несколько кадров без compose, затем compose — изображение целое
for (let i = 0; i < 7; i++) m.runFrame();
m.compose();
expect(at(10, 10) === 'ffd8d8d8' && at(160, 120) === 'ffd8d8d8' && at(160, 236) === 'ffd8d8d8', 'после пропуска кадров изображение целое');
console.log(`render: ${bad ? bad + ' fail' : 'ok'}`);
process.exit(bad ? 1 : 0);
