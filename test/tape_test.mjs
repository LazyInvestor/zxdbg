// Загрузка с ленты штатным ПЗУ 48K: LOAD "" → «Program: …» → следующий блок.
// Регресс: бит 6 (EAR) порта #FE маскировался единицей — ПЗЮ не встречались перепады сигнала.
//   node test/tape_test.mjs [file.tap]
//   node test/tape_test.mjs [file.tap]   — по умолчанию лента примера examples/rainbow; нужно настоящее ПЗУ 48K
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { Spectrum } from '../js/machine.js';
import { tapeFromTAP, tapeFromPZX } from '../js/formats.js';
import { REAL_ROM_PATH, EXAMPLE, skoolKit, skip, recordingPzx } from './lib/res.mjs';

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

// одна и та же проверка для ленты TAP и для той же записи в PZX; what — подпись в сообщениях
function loadFlow(t, what) {
  s.reset(true); s.keys.fill(255); run(120);                 // первое нажатие только убирает копирайт — как было до сброса
  tap([[0, 0], [6, 3]]);                                  // Caps+J → LOAD
  tap([[7, 1], [5, 0]]); tap([[7, 1], [5, 0]]);           // SS+P, SS+P → ""
  check(line(23).startsWith('LOAD ""'), `${what}: набрано: «${line(23)}»`);
  const hs = t.blocks.filter(b => b.type === 'header');
  check(hs.length >= 2, `${what}: блоков в ленте ${t.blocks.length}, заголовков ${hs.length}`);
  s.tape = t; t.play();
  tap([[6, 0]]);                                          // Enter — ПЗУ ищет пилот-тон
  const name = hs[0] ? hs[0].name : '';
  const f1 = find('Program: ' + name, 900);
  check(f1 > 0, `${what}: заголовок BASIC не найден за 900 кадров (EAR?)`);
  const f2 = f1 ? find('Bytes: ' + (hs[1] ? hs[1].name : ''), 2500) : 0;
  check(f2 > 0, `${what}: второй блок («Bytes: ${hs[1] ? hs[1].name : ''}») не загружен`);
  check(s.tape.state && typeof s.tape.state().pos !== 'undefined', `${what}: состояние ленты доступно`);
  if (f1) console.log(`${what}: заголовок найден через ${f1} кадров, следующий блок — ещё через ${f2}`);
  if (f2) {                                             // загрузчик BASIC запускает код: пример должен заработать
    const borders = new Set();
    let inLoop = false;
    for (let f = 0; f < 400; f++) { run(1); borders.add(s.border); if (s.cpu.pc >= 0x802C && s.cpu.pc <= 0x8041) inLoop = true; }
    check(inLoop && borders.size === 8, `${what}: после LOAD "" пример запустился: PC в главном цикле ${inLoop}, рамок ${borders.size}`);
  }
}

const tapTape = tapeFromTAP(new Uint8Array(fs.readFileSync(tapFile)));
loadFlow(tapTape, 'TAP');

// PZX: та же запись так, как пишет ZEsarUX, — пауза 1 с, пилот (8064 импульса у заголовка, 3223 у данных) и два
// синхроимпульса в PULS, данные в DATA (по два импульса на бит, хвост 945 тактов)
{
  const pb = (tag, d) => [...[...tag].map(c => c.charCodeAt(0)), d.length & 255, d.length >> 8 & 255, d.length >> 16 & 255, d.length >>> 24 & 255, ...d];
  const u16 = v => [v & 255, v >> 8 & 255], u32 = v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >>> 24 & 255];
  const file = [...pb('PZXT', [1, 0])];
  tapTape.blocks.forEach((b, i) => {
    const n = b.type === 'header' ? 8064 : 3223, wire = Array.from(b.wire);
    if (i) file.push(...pb('PAUS', u32(3500000)));
    file.push(...pb('PULS', [...u16(0x8000 + n), ...u16(2168), ...u16(667), ...u16(735)]));
    file.push(...pb('DATA', [...u32(wire.length * 8 | ((n + 2) & 1 ? 0x80000000 : 0)), ...u16(945), 2, 2, ...u16(855), ...u16(855), ...u16(1710), ...u16(1710), ...wire]));
  });
  const pz = tapeFromPZX(new Uint8Array(file));
  const same = tapTape.blocks.filter(b => b.type === 'header' || b.type === 'data').every(b => {
    const q = pz.blocks.find(x => x.type === b.type && x.name === b.name && x.length === b.length);
    return q && q.parityOk === b.parityOk && Array.from(q.wire).join() === Array.from(b.wire).join();
  });
  check(same, `PZX: блоки распознаны как у TAP (заголовки «${tapTape.blocks[0].name}», «${tapTape.blocks[2].name}» и данные), всего блоков ${pz.blocks.length}`);
  loadFlow(pz, 'PZX');
}
// запись «как с кассеты» (импульсы с джиттером одним блоком PULS, без DATA — так пишет Fuse): блоки штатного ПЗУ
// узнаны по форме сигнала, и ПЗУ грузит её так же, как TAP
loadFlow(tapeFromPZX(recordingPzx(tapTape).u8), 'PZX (запись)');
// настоящий SkoolKit (если установлен): блоки rainbow.tap записывает его собственный write_pzx — читатель zxdbg должен
// получить те же блоки, что из TAP, и ПЗУ должно загрузить файл; без SkoolKit проверка пропускается
{
  const SKK = skoolKit(), py = SKK && SKK.py;
  if (!SKK) skip('PZX от настоящего SkoolKit (нет модуля skoolkit)');
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zxdbg-pzx-')), file = path.join(dir, 'sk.pzx');
    const r = spawnSync(py, ['-c', [
      "import sys",
      "from skoolkit.tape import write_pzx",
      "u8 = open(sys.argv[1], 'rb').read()",
      "blocks, p = [], 0",
      "while p + 2 <= len(u8):",
      "    n = u8[p] | u8[p + 1] << 8",
      "    blocks.append(u8[p + 2:p + 2 + n])",
      "    p += 2 + n",
      "write_pzx(sys.argv[2], blocks)",
    ].join('\n'), tapFile, file], { encoding: 'utf8' });
    check(r.status === 0, `SkoolKit write_pzx: ${r.status === 0 ? 'файл записан' : String(r.stderr).slice(0, 200)}`);
    if (r.status === 0) {
      const pz = tapeFromPZX(new Uint8Array(fs.readFileSync(file)));
      const mine = pz.blocks.filter(b => b.type === 'header' || b.type === 'data');
      const same = mine.length === tapTape.blocks.length && mine.every((b, i) => { const t = tapTape.blocks[i]; return b.type === t.type && b.name === t.name && b.length === t.length && b.typeCode === t.typeCode && b.parityOk === t.parityOk && Array.from(b.wire).join() === Array.from(t.wire).join(); });
      check(same && pz.meta.version === '1.0', `PZX от SkoolKit: блоки ${pz.blocks.map(b => b.type).join(',')}, совпали с TAP: ${same}`);
      loadFlow(pz, 'PZX (SkoolKit)');
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
// ---- загрузка с ленты одной командой (session.js): на свежей машине открытие .tap само сбрасывает машину, набирает
// LOAD "" клавиатурой и грузит без ограничения темпа; на 128K в стартовом меню хватает Enter. Программа — одна строка
// «10 POKE 16384,170» с автозапуском: после загрузки в экранном ОЗУ остаётся 170
if (REAL_ROM_PATH[48]) {
  const { Session } = await import('../js/session.js');
  const D = t => [...t].map(c => c.charCodeAt(0)), NUM = v => [0x0E, 0, 0, v & 255, v >> 8, 0];
  const body = [0xF4, ...D('16384'), ...NUM(16384), 0x2C, ...D('170'), ...NUM(170)];
  const prog = [0, 10, (body.length + 1) & 255, (body.length + 1) >> 8, ...body, 0x0D, 0x80];
  const name = [...'loadtest'].map(c => c.charCodeAt(0)).concat(Array(10 - 8).fill(32));
  const blk = (flag, d) => { const b = [flag, ...d]; return [b.length + 1 & 255, (b.length + 1) >> 8, ...b, b.reduce((a, x) => a ^ x, 0)]; };
  const head = [0, ...name, prog.length & 255, prog.length >> 8, 10, 0, prog.length & 255, prog.length >> 8];
  const tape = new Uint8Array([...blk(0, head), ...blk(255, prog)]);
  const rom128 = REAL_ROM_PATH[128] ? new Uint8Array(fs.readFileSync(REAL_ROM_PATH[128])) : null;
  for (const prof of rom128 ? ['s48', 's128'] : ['s48']) {
    const msgs = [];
    const S = new Session((m, tr) => msgs.push(tr && tr.length ? structuredClone(m, { transfer: tr }) : m));   // перенесённые буферы отсоединяются у отправителя — клонируем, как worker
    await S.dispatch({ rid: 1, type: 'init', roms: { 48: rom.slice().buffer, ...(rom128 ? { 128: rom128.slice().buffer } : {}) }, profile: prof, autoModel: false });
    msgs.length = 0;
    const fx = await S.dispatch({ rid: 2, type: 'load', name: 'loadtest.tap', data: tape.slice().buffer });
    const r = msgs.find(x => x && x.type === 'id')?.result;
    check(fx === 'run' && r && r.auto === true && r.tape.fast === true && r.tape.playing && S.dbg.running && fx === 'run', `${prof}: открытие .tap на свежей машине — LOAD "" набран, лента играет, машина идёт (эффект ${fx})`);
    const t0 = Date.now();
    let sawFast = false;
    while (S.tapeFast() && Date.now() - t0 < 20000) { sawFast = sawFast || S.dbg.fast; S.dbg.run(Infinity, 10); }
    check(sawFast && !S.dbg.fast && S.dbg.snaps.length === 0, `${prof}: пока лента играла — бег без журнала и снапшотов (dbg.fast), после конца ленты журнал снова пишется`);
    const j0 = S.dbg.jcount;
    for (let i = 0; i < 40; i++) S.dbg.run(Infinity, 2);
    check(S.dbg.jcount > j0, `${prof}: после ленты журнал пишется (${S.dbg.jcount} инструкций)`);
    const poke = S.m.mem[5 * 16384], lines = S.m.cpu.bus.rd(0x5C53) | S.m.cpu.bus.rd(0x5C54) << 8;
    check(poke === 170 && S.tapeTurbo === false && S.tapeFast() === false, `${prof}: программа загрузилась и выполнилась — POKE оставил ${poke} в $4000 (PROG $${lines.toString(16)}), темп вернулся к прежнему`);
    // не свежая машина (после загрузки что-то уже выполнялось): вставка ленты больше не грузит сама — кнопкой
    msgs.length = 0;
    await S.dispatch({ rid: 3, type: 'tape', op: 'eject' });
    await S.dispatch({ rid: 4, type: 'load', name: 'loadtest.tap', data: tape.slice().buffer });
    const r2 = msgs.filter(x => x && x.type === 'id').pop()?.result;
    check(r2 && r2.auto === undefined && r2.tape && r2.tape.fast === false && !r2.tape.playing && r2.tape.loadWhy === null, `${prof}: не свежая машина — лента только вставлена (loadWhy: ${r2 && r2.tape.loadWhy})`);
    msgs.length = 0;
    const fx2 = await S.dispatch({ rid: 5, type: 'tape', op: 'load' });
    const r3 = msgs.find(x => x && x.type === 'id')?.result;
    check(fx2 === 'run' && r3 && r3.tape.fast === true && S.dbg.running, `${prof}: команда «загрузиться с ленты» — снова LOAD "" и ход`);
  }
} else skip('настоящего 48.rom нет — загрузка с ленты одной командой не проверяется');
console.log(`tape: ${ok} ok, ${bad} bad`);
process.exit(bad ? 1 : 0);
