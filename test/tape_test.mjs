// Загрузка с ленты штатным ПЗУ 48K: LOAD "" → «Program: …» → следующий блок.
// Регресс: бит 6 (EAR) порта #FE маскировался единицей — ПЗЮ не встречались перепады сигнала.
//   node test/tape_test.mjs [file.tap]
//   node test/tape_test.mjs [file.tap]   — по умолчанию лента примера examples/rainbow; нужно настоящее ПЗУ 48K
import fs from 'node:fs';
import { Spectrum } from '../js/machine.js';
import { tapeFromTAP } from '../js/formats.js';
import { REAL_ROM_PATH, EXAMPLE } from './lib/res.mjs';

let ok = 0, bad = 0;
const check = (c, msg) => { if (c) ok++; else { bad++; console.log('  FAIL', msg); } };
const tapFile = process.argv[2] || EXAMPLE('rainbow/build/rainbow.tap');
const romPath = REAL_ROM_PATH[48];
if (!romPath || !fs.existsSync(tapFile)) { console.log(`skip: нужны ПЗУ 48K (rom/48.rom, $ZXDBG_ROM48) и ${tapFile}`); process.exit(0); }
console.log(`ПЗУ: ${romPath}\nлента: ${tapFile}`);

const rom = new Uint8Array(fs.readFileSync(romPath));
const s = new Spectrum('s48', null); s.setRomImage('48', rom); s.reset(true); s.autoRender = false;
const rd = a => s.cpu.bus.rd(a);
const run = n => { for (let i = 0; i < n; i++) s.runFrame(); };
const tap = (rows, hold = 3, gap = 4) => { const save = s.keys.slice(); for (const [r, b] of rows) s.keys[r] &= ~(1 << b) & 255; run(hold); s.keys.set(save); run(gap); };
const line = y => {
  let t = '';
  for (let x = 0; x < 32; x++) {
    let ch = '?';
    for (let g = 0; g < 96; g++) { let same = true; for (let r = 0; r < 8 && same; r++) if (rd(0x4000 | ((y >> 3) << 11) | (r << 8) | ((y & 7) << 5) | x) !== rom[0x3D00 + g * 8 + r]) same = false; if (same) { ch = g === 95 ? '©' : String.fromCharCode(32 + g); break; } }
    t += ch;
  }
  return t.trim();
};
const find = (text, maxFrames) => { for (let f = 0; f < maxFrames; f += 10) { run(10); for (let y = 0; y < 24; y++) if (line(y) === text) return f + 10; } return 0; };

run(120);
tap([[0, 0], [6, 3]]);                                  // Caps+J → LOAD
tap([[7, 1], [5, 0]]); tap([[7, 1], [5, 0]]);           // SS+P, SS+P → ""
check(line(23).startsWith('LOAD ""'), `набрано: «${line(23)}»`);
const t = tapeFromTAP(new Uint8Array(fs.readFileSync(tapFile)));
check(t.blocks.length >= 4 && t.blocks[0].type === 'header', `блоков в ленте: ${t.blocks.length}`);
s.tape = t; t.play();
tap([[6, 0]]);                                          // Enter — ПЗУ ищет пилот-тон
const name = t.blocks[0].name || '';
const f1 = find('Program: ' + name, 900);
check(f1 > 0, 'заголовок BASIC не найден за 900 кадров (EAR?)');
const f2 = f1 ? find('Bytes: ' + (t.blocks[2].name || ''), 2500) : 0;
check(f2 > 0, `второй блок («Bytes: ${t.blocks[2].name || ''}») не загружен`);
check(s.tape.state && typeof s.tape.state().pos !== 'undefined', 'состояние ленты доступно');
if (f1) console.log(`заголовок найден через ${f1} кадров, следующий блок — ещё через ${f2}`);
if (f2) {                                             // загрузчик BASIC запускает код: пример должен заработать
  const borders = new Set();
  let inLoop = false;
  for (let f = 0; f < 400; f++) { run(1); borders.add(s.border); if (s.cpu.pc >= 0x802C && s.cpu.pc <= 0x8041) inLoop = true; }
  check(inLoop && borders.size === 8, `после LOAD "" пример запустился: PC в главном цикле ${inLoop}, рамок ${borders.size}`);
}
// снимок примера (examples/rainbow/build/rainbow.sna): в .sna 48K нет PC — он лежит на стеке (mksna.py); регресс:
// снимок собирался без PC на стеке, и «Run» в примере начинал с $0000 — с ПЗУ
{
  const s2 = new Spectrum('s48', null); s2.setRomImage('48', rom); s2.reset(true); s2.autoRender = false;
  const info = s2.loadSNA(new Uint8Array(fs.readFileSync(EXAMPLE('rainbow/build/rainbow.sna'))));
  const borders = new Set();
  for (let f = 0; f < 300; f++) { s2.runFrame(); borders.add(s2.border); }
  const attrs = new Set(s2.mem.subarray(5 * 16384 + 0x1800, 5 * 16384 + 0x1B00));
  const inLoop = s2.cpu.pc >= 0x802C && s2.cpu.pc <= 0x8041;
  check(info.pc === 0x8000, `rainbow.sna: PC снимка $${info.pc.toString(16)} (ожидался $8000 — PC на стеке)`);
  check(inLoop && borders.size === 8 && attrs.size === 8, `rainbow.sna: 300 кадров — PC $${s2.cpu.pc.toString(16)}, рамок ${borders.size}, атрибутов ${attrs.size}`);
  console.log(`rainbow.sna: PC=$${info.pc.toString(16)}, за 300 кадров рамок ${borders.size}, атрибутов ${attrs.size}, PC в главном цикле: ${inLoop}`);
}
console.log(`tape: ${ok} ok, ${bad} bad`);
process.exit(bad ? 1 : 0);
