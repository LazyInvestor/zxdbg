// Карта исполнения (js/codemap.js): диалекты sna2ctl.py --map (текст и двоичные), экспорт в формате rzxplay.py,
// логические → физические адреса; через сессию — экспорт того, что выполнилось, и импорт как точек кода.
import { parseCodeMap, parseCodeMapText, writeCodeMap, codeMapPhys, looksLikeCodeMap } from '../js/codemap.js';
import { detectFormat } from '../js/formats.js';
import { Session } from '../js/session.js';
import { PAGE } from '../js/consts.js';
import { ROM128, SNA } from './lib/res.mjs';

let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const enc = s => new TextEncoder().encode(s);
const err = f => { try { f(); return ''; } catch (e) { return e.message; } };

// ---- текстовые диалекты (как определяет sna2ctl.py: по первой непустой строке)
let r = parseCodeMap('$C000\n$8003\n$8000\n; комментарий\n$C000\n\n');
ok(r.dialect === 'rzxplay' && r.addrs.join() === '32768,32771,49152' && r.lines === 4 && r.skipped === 0, `rzxplay: ${r.dialect}, адреса ${r.addrs.map(a => '$' + a.toString(16)).join(' ')} (уникальные, по возрастанию), строк ${r.lines}`);
r = parseCodeMap('0x8000\n0x8001 12\n0xffff\n');
ok(r.dialect === 'fuse' && r.addrs.join() === '32768,32769,65535', `fuse: ${r.dialect}, адреса ${r.addrs.map(a => a.toString(16)).join(' ')}`);
r = parseCodeMap('PC = 8000\nPC = 8010  some text\n');
ok(r.dialect === 'spud' && r.addrs.join() === '32768,32784', `spud: ${r.dialect}, адреса ${r.addrs.map(a => a.toString(16)).join(' ')}`);
r = parseCodeMap('PC:8000  LD A,1\nIX:1234\nHL:0000\nDE:4321\nAF:0000\nPC:8001\n');
ok(r.dialect === 'specemu' && r.addrs.join() === '32768,32769' && r.lines === 2 && r.skipped === 0, `specemu: ${r.dialect}, адреса ${r.addrs.map(a => a.toString(16)).join(' ')}, только PC (строк ${r.lines})`);
r = parseCodeMap('Zero log, addresses in hexadecimal\n8000\tLD A,1\n8001\tret\n');
ok(r.dialect === 'zero' && r.addrs.join() === '32768,32769', `zero (hex): ${r.dialect}, адреса ${r.addrs.map(a => a.toString(16)).join(' ')}`);
r = parseCodeMap('Zero log, addresses in decimal\n32768\tLD A,1\n32771\n');
ok(r.dialect === 'zero' && r.addrs.join() === '32768,32771', `zero (decimal): ${r.dialect}, адреса ${r.addrs.join(',')}`);
r = parseCodeMap('\uFEFF$4000\r\n$4001\r\n');
ok(r.dialect === 'rzxplay' && r.addrs.join() === '16384,16385', `BOM и CRLF: ${r.dialect}, адресов ${r.addrs.length}`);
r = parseCodeMap('$8000\nмусор без адреса\n$10000\n$8001\n');
ok(r.skipped === 2 && r.addrs.join() === '32768,32769', `нечитаемые строки и адрес больше $FFFF пропущены (${r.skipped})`);
// ---- двоичные карты: Z80 — 8192 байт (бит на адрес, младший бит — младший адрес), SpecEmu — 65536 байт (бит 0)
{
  const z = new Uint8Array(8192); z[0x8000 >> 3] = 0b101; z[0x8100 >> 3] = 1; z[0 >> 3] = 0x80;
  r = parseCodeMap(z);
  ok(r.dialect === 'z80bin' && r.addrs.join() === '7,32768,32770,33024', `Z80 binary: ${r.dialect}, адреса ${r.addrs.map(a => a.toString(16)).join(' ')}`);
  const s = new Uint8Array(65536); s[0x4000] = 1; s[0x4001] = 3; s[0x4002] = 2; s[0x1234] = 0x80;
  r = parseCodeMap(s);
  ok(r.dialect === 'specemubin' && r.addrs.join() === '16384,16385', `SpecEmu binary: ${r.dialect}, адреса ${r.addrs.map(a => a.toString(16)).join(' ')}`);
}
ok(/неизвестный формат.*«\{/.test(err(() => parseCodeMap('{"version":3,"file":"x.js"}\n'))), `source map → «${err(() => parseCodeMap('{"version":3}\n'))}»`);
ok(/неизвестный формат/.test(err(() => parseCodeMap('LABEL   EQU   $8000\n'))), `карта символов ассемблера → «${err(() => parseCodeMap('LABEL   EQU   $8000\n'))}»`);
ok(/файл пуст/.test(err(() => parseCodeMap('  \n\n'))) && /нет адресов/.test(err(() => parseCodeMap('$8000\n'.replace('8000', 'GGGG')))), `пустой файл и файл без адресов → ошибка`);
// ---- экспорт: формат rzxplay.py — «$XXXX», по возрастанию, без повторов; каждая строка проходит его же фильтр
const out = writeCodeMap([0xC000, 0x8000, 0x8000, 0xFFFF, 0x123]);
ok(out === '$0123\n$8000\n$C000\n$FFFF\n', `writeCodeMap: ${JSON.stringify(out)}`);
ok(out.split('\n').filter(Boolean).every(l => /^\$[0-9A-F]{4}$/.test(l)), 'формат строк — как читает rzxplay.py (/^\\$[0-9A-F]{4}/)');
r = parseCodeMap(out);
ok(r.dialect === 'rzxplay' && r.addrs.join() === '291,32768,49152,65535', `круговой проход: ${r.addrs.join(',')}`);
ok(looksLikeCodeMap(enc('$8000\n')) && looksLikeCodeMap(enc('PC:8000\n')) && looksLikeCodeMap(new Uint8Array(8192)) && !looksLikeCodeMap(enc('{"version":3}\n')) && !looksLikeCodeMap(enc('a EQU 1\n')),
  'looksLikeCodeMap: карта / не карта');
ok(detectFormat('game.map', enc('$8000\n')) === 'map' && detectFormat('game.map', new Uint8Array(8192)) === 'map' && detectFormat('app.js.map', enc('{"version":3,"sources":[]}')) === 'unknown' && detectFormat('x.map', null) === 'map',
  `detectFormat: .map → ${detectFormat('game.map', enc('$8000\n'))}, source map → ${detectFormat('app.js.map', enc('{"version":3}'))}`);
// ---- логические → физические: окно $0000 — ПЗУ (пропускается), $4000 — банк 5, $8000/$C000 — по карте
{
  const c = codeMapPhys([0x0D6B, 0x5C3A, 0x8000, 0xC123], [8, 5, 2, 3], 8);
  ok(c.rom === 1 && [...c.phys].sort((a, b) => a - b).join() === '32768,49443,89146', `codeMapPhys: ПЗУ ${c.rom}, физические ${[...c.phys].sort((a, b) => a - b).map(a => (a >> 14) + ':$' + (a & 0x3FFF).toString(16)).join(' ')}`);
}
// ---- сессия: выполнить цикл в ОЗУ → экспорт даёт ровно его адреса; импортированная карта — точки кода в анализе
{
  const msgs = [];
  const S = new Session((msg, tr) => msgs.push({ msg }));
  let id = 0;
  const call = async m => { msgs.length = 0; await S.dispatch({ rid: ++id, ...m }); return [...msgs].reverse().find(x => x.msg.type === 'id').msg; };
  await call({ type: 'init', roms: { 128: ROM128().buffer }, profile: 's128' });
  await call({ type: 'load', name: 'x.sna', data: SNA().buffer });
  const m = S.m, dbg = S.dbg, base = 2 * PAGE;
  m.mem.set([0x3C, 0x18, 0xFD], base);                       // банк 2 ($8000): inc a / jr $8000
  m.map[2] = 2; m.applyMap();
  m.cpu.pc = 0x8000; m.cpu.im = 0; m.cpu.iff1 = m.cpu.iff2 = 0;      // без прерываний — выполняется только цикл
  dbg.resume(); dbg.run(2); dbg.pause();
  let r = await call({ type: 'export', kind: 'codemap' });
  r = r.result;
  ok(r.count === 2 && r.text === '$8000\n$8001\n', `экспорт после 2 кадров цикла: адресов ${r.count}, файл ${JSON.stringify(r.text)}`);
  dbg.hits.fill(0);
  r = (await call({ type: 'export', kind: 'codemap' })).result;
  ok(r.count === 0 && r.text === '', `профайлер пуст: адресов ${r.count}`);
  const { phys, rom } = codeMapPhys(parseCodeMap('$0D6B\n$8004\n$C100\n$8001\n').addrs, m.map, m.romBase);
  for (const p of phys) S.ann.code.add(p);
  m.mem[m.map[3] * PAGE + 0x100] = 0xC9;                     // в банке $C000 — ret (нули анализатор считает пустым местом)
  const want = [0x8004, 0xC100, 0x8001].map(a => (m.map[a >> 14] << 14) | (a & 0x3FFF)).sort((a, b) => a - b).join();
  ok(rom === 1 && [...phys].sort((a, b) => a - b).join() === want, `импорт: в ПЗУ ${rom}, точек кода ${phys.size}: ${[...phys].sort((a, b) => a - b).map(p => (p >> 14) + ':$' + (p & 0x3FFF).toString(16)).join(' ')}`);
  await call({ type: 'analyze', map: [...m.map] });
  const bit = (bm, a) => bm[a >> 3] >> (a & 7) & 1, A = S.lastAnalysis;
  ok(A && bit(A.code, 0x8001) && bit(A.code, 0x8004) && bit(A.code, 0xC100) && !bit(A.code, 0x0D6B), `анализ: импортированные адреса — код (логические биты ${[0x8001, 0x8004, 0xC100].map(a => bit(A.code, a)).join('')}), ПЗУ не тронуто`);
}
console.log(fails ? `codemap: ${fails} FAIL` : 'codemap: ok');
process.exit(fails ? 1 : 0);
