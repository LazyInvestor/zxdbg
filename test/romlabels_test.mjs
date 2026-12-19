// Встроенные метки страниц ПЗУ: редактор 128K — своя таблица (дизассембляция Matthew Wilson), 48K BASIC — SkoolKit;
// метка показывается только при совпадении первых 4 байтов с опорным ПЗУ, поэтому на чужом ПЗУ (синтетика, +3DOS,
// страница, заполненная нулями) имен нет. Без настоящих ПЗУ проверяются только таблицы и ветка «нет совпадений».
import fs from 'node:fs';
import path from 'node:path';
import { Spectrum } from '../js/machine.js';
import { Debugger } from '../js/debug.js';
import { PROFILES } from '../js/profiles.js';
import { ROM48_LABELS, ROM128_LABELS, ROM48_SIG, ROM128_SIG, SYSVARS_128, romLabelPages } from '../js/romlabels.js';
import { HAS_REAL_ROM, REAL_ROM_PATH, skip } from './lib/res.mjs';

let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const PAGE = 16384;

// таблицы: адреса в странице ПЗУ, имена без повторов, у каждой метки есть подпись
{
  const names = new Set(); let dup = 0, out = 0;
  for (const [a, n] of Object.entries(ROM128_LABELS)) { if (+a >= 0x4000) out++; if (names.has(n)) dup++; names.add(n); }
  const noSig = Object.keys(ROM128_LABELS).filter(a => +a < 0x4000 && !ROM128_SIG[a]).length + Object.keys(ROM48_LABELS).filter(a => +a < 0x4000 && !ROM48_SIG[a]).length;
  const rom48 = Object.entries(ROM48_LABELS).filter(([a]) => +a < 0x4000).length;
  const sorted = SYSVARS_128.every(([a], i) => a >= 0x5B00 && a < 0x5C00 && (i === 0 || SYSVARS_128[i - 1][0] < a));
  ok(out === 0 && dup === 0 && noSig === 0 && ROM48_SIG[0x3D00].startsWith('+8 ') && Object.keys(ROM128_LABELS).length > 300 && rom48 > 300 && sorted && SYSVARS_128.length === 40,
    `таблицы: редактор 128K ${Object.keys(ROM128_LABELS).length} меток, 48K BASIC ${rom48}, повторов ${dup}, без подписи ${noSig}, переменные редактора ${SYSVARS_128.length}`);
}

// синтетическое/чужое ПЗУ: ни одна подпись не совпадает — меток нет, пустой слот не попадает в карту
{
  const m = new Spectrum('s128', null);                                   // слоты заполнены нулями (образов нет)
  const pages = romLabelPages(PROFILES.s128, m.mem, m.romBase, [{ id: 'x', role: 'ed' }, { id: 'y', role: 'b48' }]);
  ok([...pages.keys()].join() === '8,9' && Object.keys(pages.get(8)).length === 0 && Object.keys(pages.get(9)).length === 0, 'нулевые слоты: меток нет');
  const p3 = romLabelPages(PROFILES.plus3, m.mem, 8, [{ id: 'a', role: 'b48' }, { id: 'b', role: 'dos' }, null, { id: 'c', role: 'b3' }]);
  ok([...p3.keys()].join() === '8,11' && Object.keys(p3.get(11)).length === 0, '+3DOS и пустой слот остаются без встроенных меток');
}

if (!HAS_REAL_ROM[128]) skip('страницы с настоящими ПЗУ: нужен 128.rom');
else {
  const dir = path.dirname(REAL_ROM_PATH[128]);
  const rd = n => { try { return new Uint8Array(fs.readFileSync(path.join(dir, n))); } catch { return null; } };
  const rom128 = rd('128.rom'), rom48 = rd('48.rom'), pent = rd('pentagon.rom'), p2a = rd('p2a40.rom');
  const build = (id, imgs) => { const m = new Spectrum(id, null); for (const [k, v] of Object.entries(imgs)) if (v) m.setRomImage(k, v); const d = new Debugger(m); d.syncRomLabels(); return { m, d, n: p => Object.keys(d.symbols.rom.get(p) || {}).length }; };
  // 128K: ROM0 — редактор (другая программа: CLS здесь на $21EF), ROM1 — 48K BASIC
  const a = build('s128', { 128: rom128 });
  ok(a.n(a.m.romBase) === 371 && a.n(a.m.romBase + 1) === 328, `128K: меток в ROM0 ${a.n(8)}, в ROM1 ${a.n(9)}`);
  ok(a.d.symbols.label(8, 0x21EF) === 'CLS' && a.d.symbols.label(8, 0x0D6B) === null && a.d.symbols.label(8, 0x026B) === 'MAIN-EXEC' && a.d.symbols.label(8, 0x2669) === 'KEY-PRESS' && a.d.symbols.label(8, 0x09F4) === null,
    `редактор: CLS на $21EF, на $0D6B метки нет (${a.d.symbols.label(8, 0x0D6B)}), MAIN-EXEC $026B, KEY-PRESS $2669`);
  ok(a.d.symbols.label(9, 0x0D6B) === 'CLS' && a.d.symbols.label(9, 0x09F4) === 'PRINT-OUT' && a.d.symbols.label(9, 0x21EF) === null && a.d.symbols.label(9, 0x1BF4) === 'STMT-NEXT',
    `ROM1 (48K BASIC 128K): CLS $0D6B, PRINT-OUT $09F4, STMT-NEXT $1BF4 (код отличается от 48.rom — совпал по второму варианту подписи)`);
  ok(a.d.symbols.resolve('BANK_M')?.value === 0x5B5C && a.d.symbols.resolve('BANK_M')?.pages.join() === '5' && a.d.symbols.resolve('TSTACK')?.value === 0x5BFF && a.d.symbols.extra.length === 40 && a.d.symbols.resolve('KSTATE')?.value === 0x5C00,
    'переменные редактора 128K: BANK_M $5B5C, TSTACK $5BFF (банк 5), всего 40; KSTATE на месте');
  // .sym от пользователя не смывает дополнительные переменные
  a.d.symbols.loadSym('FOO: EQU 0x8000');
  ok(a.d.symbols.resolve('BANK_M')?.value === 0x5B5C && a.d.symbols.resolve('FOO')?.value === 0x8000, 'loadSym: переменные редактора сохраняются');
  // смена модели: у 48K их нет; обратно — снова есть
  a.d.setMachine('s48');
  ok(a.d.symbols.extra.length === 0 && a.d.symbols.resolve('BANK_M') === undefined && a.d.symbols.label(8, 0x0D6B) === 'CLS', `смена модели на 48K: переменных редактора ${a.d.symbols.extra.length}, ROM0 — заменитель из 128.rom (метки действуют)`);
  a.d.setMachine('s128');
  ok(a.d.symbols.extra.length === 40 && a.n(8) === 371, 'обратно на 128K: метки и переменные на месте');
  // 48K: настоящее 48.rom и заменитель (вторая половина 128.rom)
  if (rom48) {
    const b = build('s48', { 48: rom48 });
    ok(b.n(8) === 328 && b.d.symbols.label(8, 0x0D6B) === 'CLS' && b.d.symbols.label(8, 0x3D00) === 'CHARSET' && b.d.symbols.label(8, 0x21EF) === null && b.d.symbols.extra.length === 0,
      `48K с 48.rom: ${b.n(8)} меток, CLS $0D6B, CHARSET $3D00`);
  } else skip('48K с 48.rom');
  const c = build('s48', { 128: rom128 });
  ok(c.n(8) === 328 && c.d.symbols.label(8, 0x0D6B) === 'CLS' && c.d.symbols.label(8, 0x1BF4) === 'STMT-NEXT', `48K с заменителем (128.rom, страница 1): ${c.n(8)} меток, CLS $0D6B`);
  // Pentagon: ROM0 — 48K BASIC, ROM1 — редактор
  if (pent) {
    const p = build('pentagon', { pentagon: pent });
    ok(p.n(8) === 328 && p.n(9) === 371 && p.d.symbols.label(8, 0x0D6B) === 'CLS' && p.d.symbols.label(9, 0x21EF) === 'CLS' && p.d.symbols.label(9, 0x0D6B) === null,
      `Pentagon: ROM0 48K BASIC (${p.n(8)}), ROM1 редактор (${p.n(9)}), переменные редактора ${p.d.symbols.extra.length}`);
  } else skip('Pentagon с pentagon.rom');
  // +2A/+3: 48K BASIC (страницы 0 и 2) — с метками, +3DOS — без, +3 BASIC — только совпавшие по байтам
  if (p2a) {
    const q = build('plus3', { plus3: p2a });
    ok(q.n(8) === 328 && q.n(10) === 328 && !q.d.symbols.rom.has(9) && q.n(11) < 40 && q.d.symbols.label(9, 0x0D6B) === null,
      `+3: страницы 48K BASIC по ${q.n(8)}/${q.n(10)}, +3DOS без меток, +3 BASIC — только совпавшие (${q.n(11)})`);
  } else skip('+3 с p2a40.rom');
  // Scorpion без сервисного ПЗУ: третий слот пуст
  const s = build('scorpion', { 128: rom128 });
  ok([...s.d.symbols.rom.keys()].join() === '16,17', `Scorpion: метки в ROM0/ROM1, пустой слот сервисного ПЗУ без меток`);
}
console.log(fails ? `romlabels: ${fails} FAIL` : 'romlabels: ok');
process.exit(fails ? 1 : 0);
