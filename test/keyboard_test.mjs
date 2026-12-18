// Клавиатура машины: матрица → чтение порта #FE, и сквозная проверка на ПЗУ 48K (если найдено).
// Регрессы: матрица читалась как keys[порт >> 8] в массиве из 8 строк — всегда «ничего не нажато»;
// по умолчанию матрица была заполнена нулями, то есть «все клавиши нажаты»; бит 6 (EAR) маскировался
// единицей — ПЗУ не видело перепадов ленты (LD-EDGE: IN A,(#FE); RRA; XOR C; AND $20).
// Эталон для сквозной части — ZEsarUX 13.0 (headless, ZRCP): после загрузки и после ввода
// PRINT 1+2 ⏎ память совпадает с нашей целиком, кроме FRAMES, KSTATE и рабочего стека.
//   node test/keyboard_test.mjs
import fs from 'node:fs';
import { Spectrum } from '../js/machine.js';
import { REAL_ROM_PATH, skip } from './lib/res.mjs';

let ok = 0, bad = 0;
const check = (c, msg) => { if (c) ok++; else { bad++; console.log('  FAIL', msg); } };
const hx = v => '$' + v.toString(16).padStart(2, '0');

// ---------- порт #FE ----------
const m = new Spectrum('s48', null);
const port = hi => m.cpu.bus.in((hi << 8) | 0xFE);
const ROWS = [0xFE, 0xFD, 0xFB, 0xF7, 0xEF, 0xDF, 0xBF, 0x7F];             // старшие байты: полустроки 0…7
m.ulaLast = 0x10;                                                            // EAR высокий
for (const hi of ROWS) check(port(hi) === 0xFF, `пустая матрица: порт $${hi.toString(16)}FE = ${hx(port(hi))}`);
check(port(0x00) === 0xFF, 'пустая матрица: все ряды выбраны ($00FE)');
m.keys[5] &= ~1;                                                            // P (ряд $DF, бит 0)
check(port(0xDF) === 0xFE, `P нажата: $DFFE = ${hx(port(0xDF))}`);
check(port(0xF7) === 0xFF && port(0xFE) === 0xFF, 'P нажата: другие ряды не затронуты');
m.keys[0] &= ~1;                                                            // Caps Shift (ряд $FE, бит 0)
check(port(0xFE) === 0xFE && port(0xDF) === 0xFE, 'Caps+P: каждый ряд читается отдельно');
check(port(0xDE) === 0xFE, `Caps+P: два ряда одним обращением ($DEFE) → И, получено ${hx(port(0xDE))}`);
m.keys[5] = 0xFD;                                                           // теперь O (бит 1)
check(port(0xDE) === 0xFC, `Caps (бит 0) + O (бит 1): $FC, получено ${hx(port(0xDE))}`);
check((port(0xDE) & 0xA0) === 0xA0, 'биты 5 и 7 = 1');
m.keys.fill(0xFF);
check(ROWS.every(hi => port(hi) === 0xFF), 'после отпускания — $FF');
m.ulaLast = 0x00;
check(port(0xFE) === 0xBF, `EAR низкий (последняя запись без бита 4) → бит 6 = 0, получено ${hx(port(0xFE))}`);
const lvl = { playing: true, levelAt: () => false }, saveTape = m.tape;
m.tape = lvl; m.ulaLast = 0x10;
check(port(0xFE) === 0xBF, 'лента играет: низкий уровень → бит 6 = 0');
lvl.levelAt = () => true;
check(port(0xFE) === 0xFF, 'лента играет: высокий уровень → бит 6 = 1');
m.tape = saveTape;

// ---------- сквозная: ПЗУ 48K ----------
const romPath = REAL_ROM_PATH[48];
if (!romPath) skip('сквозная часть: ПЗУ 48K не найдено (rom/48.rom)');
else {
  const rom = new Uint8Array(fs.readFileSync(romPath));
  const s = new Spectrum('s48', null); s.setRomImage('48', rom); s.reset(true); s.autoRender = false;
  const rd = a => s.cpu.bus.rd(a);
  const run = n => { for (let i = 0; i < n; i++) s.runFrame(); };
  const tap = (rows, hold = 3, gap = 4) => { const save = s.keys.slice(); for (const [r, b] of rows) s.keys[r] &= ~(1 << b) & 255; run(hold); s.keys.set(save); run(gap); };
  // текст строки экрана по шрифту ПЗУ (CHARS = $3C00: знак 32+i → $3D00+8i, биты не перевёрнуты; © — знак 127)
  const line = y => {
    let t = '';
    for (let x = 0; x < 32; x++) {
      const rows = []; for (let r = 0; r < 8; r++) rows.push(rd(0x4000 | ((y >> 3) << 11) | (r << 8) | ((y & 7) << 5) | x));
      let ch = '?';
      for (let g = 0; g < 96; g++) { let same = true; for (let r = 0; r < 8 && same; r++) if (rows[r] !== rom[0x3D00 + g * 8 + r]) same = false; if (same) { ch = g === 95 ? '©' : String.fromCharCode(32 + g); break; } }
      t += ch;
    }
    return t;
  };
  run(120);
  check(line(23).trim() === '© 1982 Sinclair Research Ltd', `48K после загрузки, строка 23: «${line(23).trim()}»`);
  check(line(22).trim() === '', '48K после загрузки: строка 22 пуста (курсора ещё нет)');
  check(rd(0x5CB2) === 0x57 && rd(0x5CB3) === 0xFF, `48K после загрузки: RAMTOP = $${rd(0x5CB3).toString(16)}${rd(0x5CB2).toString(16).padStart(2, '0')} (ожидалось $FF57)`);
  check(rd(0x5C3C) === 0x21, `48K после загрузки: TV-FLAG = $${rd(0x5C3C).toString(16)} (ожидалось $21)`);
  tap([[0, 0], [5, 0]]);            // Caps+P → PRINT
  tap([[7, 0]]);                    // пробел → режим L
  tap([[3, 0]]);                    // 1
  tap([[7, 1], [6, 2]]);            // SS+K → +
  tap([[3, 1]]);                    // 2
  const e = rd(0x5C59) | rd(0x5C5A) << 8, edit = [0, 1, 2, 3, 4, 5, 6].map(i => rd(e + i));
  check(edit[0] === 0xF5 && edit[1] === 0x20 && edit[2] === 0x31 && edit[3] === 0x2B && edit[4] === 0x32 && edit[5] === 0x0D, `строка ввода: ${edit.map(v => v.toString(16)).join(' ')}`);
  check(line(23).startsWith('PRINT  1+2'), `набрано: «${line(23).trim()}»`);
  tap([[6, 0]]);                    // Enter
  run(40);
  check(line(0).trim() === '3', `результат: «${line(0).trim()}»`);
  check(line(23).trim() === '0 OK, 0:1', `отчёт: «${line(23).trim()}»`);
}
console.log(`keyboard: ${ok} ok, ${bad} bad`);
process.exit(bad ? 1 : 0);
