// Тест движка отладчика на тестовой фикстуре (test/fixtures/zxtest.asm): шаги, брейкпоинты,
// обратная отладка, журнал, консоль, портовые/растровые остановки, CD-лог, трассировка, поиск, слоты, модели.
import { Spectrum } from '../js/machine.js';
import { Debugger } from '../js/debug.js';
import { T } from '../js/i18n.js';
import { PAGE } from '../js/consts.js';
import { ROM128, SNA, SYM, LST, sym } from './lib/res.mjs';
const A = sym();                                        // адреса фикстуры по меткам (закреплены ASSERT'ами в исходнике)
const rom = ROM128();
const m = new Spectrum('s128', rom);
const dbg = new Debugger(m);
m.loadSNA(SNA());
dbg.symbols.loadSym(SYM());
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const c = m.cpu;
const h4 = v => '$' + v.toString(16).padStart(4, '0');

// 1. шаги: START — di (1 байт), затем ld sp,nn
const pc0 = c.pc;
ok(pc0 === A.START, `снапшот: PC=${h4(c.pc)}`);
dbg.stepInto();
ok(c.pc === pc0 + 1 && dbg.seq === 1 && dbg.reason === 'step', `stepInto: pc=${h4(c.pc)} seq=${dbg.seq} reason=${dbg.reason}`);
ok(dbg.jcount === 1 && dbg.jget(0).pc === pc0, 'журнал: запись #0 = первая инструкция');
// 2. step over через call mix8
for (let i = 0; i < 20 && c.pc !== 0x8026; i++) dbg.stepInto();
ok(c.pc === 0x8026, `дошли до call: pc=${h4(c.pc)}`);
const spBefore = c.sp;
dbg.stepOver();
ok(dbg.running, 'stepOver запустил выполнение');
dbg.run(1000, 1000);
ok(!dbg.running && c.pc === 0x8029 && c.sp === spBefore, `stepOver вернулся: pc=${h4(c.pc)} sp=${h4(c.sp)} reason=${dbg.reason} detail=${dbg.detail}`);
ok(dbg.tempBp === null || dbg.tempBp === undefined, `stepOver: временный брейкпоинт снят (${dbg.tempBp})`);
// 3. step into + step out
dbg.stepInto();
ok(c.pc === A.mix8, `stepInto вошёл в call: pc=${h4(c.pc)}`);
dbg.stepOut();
ok(dbg.running && dbg.stopMode && dbg.stopMode.kind === 'out', 'stepOut: запущен до выхода из подпрограммы');
dbg.run(1000, 1000);
ok(!dbg.running && c.pc === 0x802c, `stepOut: pc=${h4(c.pc)} detail=${dbg.detail}`);
// 4. назад: предпоследительная инструкция mix8 — pop bc ($80F0), прерывания ещё запрещены
const seqNow = dbg.seq;
ok(dbg.stepBack(1) && dbg.seq === seqNow - 1 && c.pc === 0x80f0, `stepBack: seq=${dbg.seq} pc=${h4(c.pc)} (${dbg.detail})`);
ok(dbg.stepInto() === undefined && c.pc === 0x802c, `вперёд снова: pc=${h4(c.pc)}`);
ok(dbg.stepBackOver() && c.pc === 0x8029, `stepBackOver → позиция, из которой over-шаг привёл сюда: pc=${h4(c.pc)} seq=${dbg.seq}`);
dbg.stepOver(); dbg.run(1000, 1000);
ok(!dbg.running && c.pc === 0x802c, `снова stepOver: pc=${h4(c.pc)}`);
// 5. брейкпоинт по метке и run: beat вызывается каждый кадр
dbg.command('bp beat');
dbg.resume(); dbg.run(Infinity, 2000);
ok(!dbg.running, `run остановился: reason=${dbg.reason} detail=${dbg.detail} pc=${h4(c.pc)} frames=${c.frame}`);
ok(c.pc === A.BEAT && dbg.reason === 'bp', `pc на beat: ${h4(c.pc)}`);
const f1 = c.frame, s1 = dbg.seq;
// 6. много кадров: журнал/снапшоты/профайлер
dbg.clearBps(); dbg.resume();
const t0 = performance.now();
dbg.run(600, 100000);
const dt = performance.now() - t0;
console.log(`  600 кадров: ${dt.toFixed(0)} мс → ${(600 / dt * 1000).toFixed(0)} fps, ${(dbg.seq - s1) / dt * 1000 / 1e6} млн инстр/с; журнал ${dbg.jcount}, снапшотов ${dbg.snaps.length}, всего тактов ${dbg.totalTs}`);
ok(c.frame - f1 === 600, `открутилось ровно 600 кадров (${c.frame - f1})`);
ok(dbg.jcount > 100000 && dbg.snaps.length > 30, 'журнал и снапшоты ведутся');
// 7. обратный run по bp: обработчик IM 2 есть в журнале каждого кадра
dbg.command('bp ' + h4(A.IM2HANDLER));
dbg.reverseRun();
ok(!dbg.running && c.pc === A.IM2HANDLER, `reverseRun: pc=${h4(c.pc)} detail=${dbg.detail}`);
ok(c.frame < f1 + 600 && c.frame >= f1, `откатился назад: frame=${c.frame} (${f1}..${f1 + 600})`);
// точность обратного состояния: повтор вперёд должен дать тот же seq-независимый хеш памяти
dbg.clearBps();                                          // иначе stepInto застрянет на bp в IM2-обработчике
const memB = m.mem.slice(), regsB = c.regs();
ok(dbg.stepBack(3000), `stepBack(3000): pc=${h4(c.pc)} frame=${c.frame}`);
for (let i = 0; i < 3000; i++) dbg.stepInto();
const r1 = c.regs();
const memDiff = memB.reduce((n, v, i) => n + (v !== m.mem[i] ? 1 : 0), 0);
const regDiff = Object.keys(regsB).filter(k => regsB[k] !== r1[k]);
ok(memDiff === 0 && regDiff.length === 0, `детерминированный повтор 3000 шагов: pc=${h4(c.pc)} отличий памяти ${memDiff}, регистров ${regDiff.join(',')}`);
// производительность с разными опциями
for (const [h, p] of [[true, true], [false, true], [true, false], [false, false]]) {
  dbg.history = h; dbg.profile = p; dbg.clearBps(); dbg.resume();
  const t = performance.now(); dbg.run(300, 100000); const d = performance.now() - t;
  console.log(`  history=${h} profile=${p}: ${(300 / d * 1000).toFixed(0)} fps`);
}
dbg.history = true; dbg.profile = true;
// 8. консоль
for (const cmd of ['regs', 'bl', 'sym beat', `peek ${h4(A.tick)} 4`, 'set a = $12', 'a $8000 "nop"', 'poke $8000 $f3', 'disasm $8000 3', 'profile top 3', 'history 3', 'speed max', 'help', 'foo']) {
  const out = dbg.command(cmd);
  console.log(`  > ${cmd}\n${out.map(l => '    ' + l).join('\n')}`);
}
ok(c.a === 0x12, 'set a = $12');
{ const save = m.mem[dbg.physOf(0x8000)]; ok(save === 0xF3, `a $8000 "nop" и poke: байт в $8000 = $${save.toString(16)} (di)`); }
ok(dbg.speed === 0, 'speed max');

// ===== v2: портовые bp, растровые остановки, CD-лог, трассировка, поиск, савстейты, модели =====
dbg.speed = 0;
dbg.wps.clear(); dbg.rebuildMasks();
// портовый брейкпоинт: запись в #FFFD (выбор регистра AY) — обработчик IM 2 делает это каждый кадр
dbg.clearBps(); dbg.clearPortBps();
const pb = dbg.addPortBp({ port: 0xFFFD, mask: 0xFFFF, rw: 'w' });
dbg.resume(); dbg.run(2, 5000);
ok(!dbg.running && dbg.reason === 'port' && dbg.stopDetail && dbg.stopDetail.port === 0xFFFD && !dbg.stopDetail.isRead, `portbp: reason=${dbg.reason} detail=${dbg.detail}`);
dbg.clearPortBps();
ok(dbg.command('portbp $fe')[0].startsWith('portbp #'), 'консоль: portbp $fe');
dbg.command('pbdc');
ok(dbg.portBps.length === 0, 'консоль: pbdc');
// растровая остановка: строка 100 следующего кадра
dbg.stepRaster(100, 16);
dbg.run(3, 5000);
ok(!dbg.running && dbg.reason === 'line' && c.t >= 100 * 224 + 16 && c.t < 100 * 224 + 16 + 60, `raster: reason=${dbg.reason} кадр=${c.frame} t=${c.t} (граница инструкции ≥ ${100 * 224 + 16})`);
dbg.stepToT(1000);
dbg.run(3, 5000);
ok(!dbg.running && dbg.reason === 'time' && c.t >= 1000 && c.t < 1030, `tbreak: reason=${dbg.reason} t=${c.t}`);
ok(dbg.command('raster 5')[0].startsWith('до строки'), 'консоль: raster 5');
dbg.pause();
// CD-лог + трассировка
dbg.setCdLog(true);
dbg.setTrace(true, { page: 2, from: 0x8000, to: 0xBFFF });
dbg.resume(); dbg.run(3, 5000); dbg.pause();
ok(dbg.cd.some(v => v === 1 || v === 3 || v === 5 || v === 7), 'cdlog: помечены исполнявшиеся байты');
ok(dbg.cd.some(v => v & 6), 'cdlog: помечены чтения/записи данных');
ok(dbg.trace.count > 0 && dbg.trace.lines.length > 0 && dbg.trace.lines.every(l => / 2:\$8/.test(l) || / 2:\$[9ab]/.test(l)), `trace: ${dbg.trace.count} строк по фильтру банк 2`);
const v2_an = dbg.analysis(Array.from(m.map));
ok(v2_an.cd && v2_an.cd.length === 65536 && v2_an.hits instanceof Uint16Array && v2_an.heat instanceof Uint8Array && v2_an.hits.some(v => v > 0), `analysis: hits/heat/cd (макс hits ${Math.max(...v2_an.hits)})`);
ok(v2_an.funcs.every(f => f < 0x10000), `analysis: цели call — логические адреса (${v2_an.funcs.length})`);
dbg.setCdLog(false); dbg.setTrace(false);
// поиск: значение младшего байта PC в банке 2 — в таблице BYTES_TAB есть любой байт
const v2_found = dbg.search({ type: 'u8', value: c.pc & 255, pages: [2], limit: 50 });
ok(v2_found.results.length > 0 && v2_found.results.every(e => (e.phys >> 14) === 2 && m.mem[e.phys] === (c.pc & 255)), `find u8: ${v2_found.total} совпадений в банке 2`);
ok(v2_found.results.some(e => (e.phys & 0x3FFF) === (0x9800 | (c.pc & 255)) - 0x8000), `find u8: таблица BYTES_TAB даёт адрес $${(0x8000 + ((0x9800 | (c.pc & 255)) - 0x8000)).toString(16)}`);
const fh = dbg.search({ type: 'bytes', value: [0xC3] });
ok(fh.total > 0, `find hex C3: ${fh.total}`);
const v2_prev = fh.results.slice(0, 5);
const v2_changed = dbg.search({ prev: v2_prev, compare: 'changed' });
ok(v2_changed.total === 0, `find changed: сразу после — 0 (память не менялась): ${v2_changed.total} ${JSON.stringify(v2_prev[0])} ${JSON.stringify(v2_changed.results[0])}`);
// снимок/дифф
dbg.memMark();
m.mem[dbg.physOf(0x8000)] ^= 0xFF;
const v2_md = dbg.memDiff();
ok(v2_md && v2_md.total >= 1 && v2_md.ranges[0].page === 2 && v2_md.ranges[0].from <= 0 && v2_md.ranges[0].to > 0, `diff: ${v2_md.total} байт, диапазон ${v2_md.ranges.length} (${v2_md.ranges[0].page}:${v2_md.ranges[0].from}-${v2_md.ranges[0].to})`);
m.mem[dbg.physOf(0x8000)] ^= 0xFF;
// савстейты
dbg.command('slot 0 save');
const v2_slotInfo = dbg.slots[0];
dbg.resume(); dbg.run(20, 5000); dbg.pause();
const v2_r1 = dbg.slotLoad(0);
ok(v2_r1 && c.frame === v2_slotInfo.frame && c.pc === v2_slotInfo.regs.pc, `slot: кадр ${c.frame} = ${v2_slotInfo.frame}, pc ${h4(c.pc)}`);
// состояние для UI: грязные страницы
let v2_st = dbg.state(true);
ok(v2_st.memPages && v2_st.memPages.length > 0 && v2_st.mem.byteLength === v2_st.memPages.length * 16384, `state: изменившиеся страницы ${v2_st.memPages.join(',')} (${v2_st.mem.byteLength} байт)`);
v2_st = dbg.state(true);
ok(v2_st.mem === null, 'state: без изменений — память не пересылается');
ok(v2_st.profile && v2_st.profile.id === 's128' && v2_st.profile.ramPages === 8 && v2_st.profile.romBase === 8, `state.profile: ${v2_st.profile.id} ramPages=${v2_st.profile.ramPages} romBase=${v2_st.profile.romBase}`);
// смена модели: Pentagon → 71680 тактов, экран со строки 80; затем 48K → 69888, без 7FFD; обратно
dbg.command('bp beat');
dbg.command('machine pentagon');
ok(m.prof.id === 'pentagon' && m.frameT === 71680 && m.lines === 320 && m.screenLine === 80, `machine pentagon: frameT=${m.frameT} lines=${m.lines} screenLine=${m.screenLine}`);
ok([...dbg.bps.values()].some(b => b.addr === A.BEAT && b.page === 2), 'machine: брейкпоинт в ОЗУ перенесён');
{                                        // с брейкпоинтом: Pentagon — те же адреса, остановка на месте
  dbg.resume(); dbg.run(20, 20000);
  ok(!dbg.running && c.pc === A.BEAT, `pentagon: run до bp beat: reason=${dbg.reason} pc=${h4(c.pc)}`);
}
ok(dbg.command('bc')[0] === T('все bp удалены') && dbg.bps.size === 0, 'консоль: bc — все брейкпоинты удалены');
dbg.setBp({ page: 2, addr: A.MAIN & 0x3FFF, cond: null, log: null, hits: 0, enabled: true });
ok(dbg.command('bpc')[0] === T('все bp удалены') && dbg.bps.size === 0, 'консоль: bpc (как в справке) — все брейкпоинты удалены');
const pf0 = c.frame, pmt0 = dbg.mt;
dbg.resume(); dbg.run(10, 5000); dbg.pause();
ok(c.frame - pf0 === 10 && Math.abs(dbg.mt - pmt0 - 10 * 71680) < 71680, `pentagon: 10 кадров = ${dbg.mt - pmt0} тактов (ожидалось ~${10 * 71680})`);
dbg.command('machine s48');
ok(m.prof.id === 's48' && !m.has7ffd && m.frameT === 69888 && m.romBase === 8 && dbg.needSlow(), `machine s48: has7ffd=${m.has7ffd} frameT=${m.frameT}`);
ok(/нет порта 7FFD/.test(dbg.command('bank 3')[0]), 's48: команда bank отказывает');
dbg.command('machine s128');
ok(m.prof.id === 's128' && m.mem.length === (m.totalPages + 1) * 16384, `machine s128: обратно (страниц ${m.mem.length / 16384}, из них одна — под ПЗУ TR-DOS)`);
dbg.clearBps();
dbg.command('help');
ok(dbg.consoleOut.length > 0, 'консоль: help');

// ===== v3: регрессии ревью =====
// консоль: poke нескольких байт, fill, asm — пишут в память своей страницы и помечают её изменённой
{
  m.dirty.fill(0);
  dbg.command('poke $9800 $11 $22 $33');
  ok(m.mem[dbg.physOf(0x9800)] === 0x11 && m.mem[dbg.physOf(0x9801)] === 0x22 && m.mem[dbg.physOf(0x9802)] === 0x33 && m.dirty[2] === 1, 'консоль: poke трёх байт в банк 2');
  dbg.command('fill $9810 4 $aa');
  ok([0x9810, 0x9811, 0x9812, 0x9813].every(a => m.mem[dbg.physOf(a)] === 0xAA) && m.mem[dbg.physOf(0x9814)] !== 0xAA, 'консоль: fill 4 байта');
  dbg.command('a $8100 "ld hl,$1234"');
  ok(m.mem[dbg.physOf(0x8100)] === 0x21 && m.mem[dbg.physOf(0x8101)] === 0x34 && m.mem[dbg.physOf(0x8102)] === 0x12, 'консоль: a — ассемблирование в память');
  ok(/1 байт|2 байт|3 байт/.test(dbg.command('poke $9800 1 2')[0]), `консоль poke: «${dbg.command('poke $9800 1 2')[0]}»`);
}
// поиск текста у конца страницы (регресс: выход за границу банка) и в самом конце
{
  const put = (addr, str) => { for (let i = 0; i < str.length; i++) m.mem[dbg.physOf(addr + i)] = str.charCodeAt(i); };
  put(0xBFF6, 'hello'); put(0xBFFB, 'world');
  const f1 = dbg.search({ type: 'text', value: 'hello', pages: [2] }), f2 = dbg.search({ type: 'text', value: 'world', pages: [2] });
  ok(f1.total === 1 && f1.results[0].phys === dbg.physOf(0xBFF6), `find text «hello» у конца банка: ${f1.total}`);
  ok(f2.total === 1 && f2.results[0].phys === dbg.physOf(0xBFFB), `find text «world» в последнем байте банка: ${f2.total}`);
  const f3 = dbg.search({ type: 'text', value: 'WORLD', pages: [2] });
  ok(f3.total === 1, 'find text без учёта регистра');
}
// точка останова по записи с ошибочным условием: остановка с сообщением об ошибке, а не тихое пропускание
{
  const wid = dbg.addWp(2, A.tick & 0x3FFF, 1, 'w', 'nosuchname > 1');
  dbg.clearBps(); dbg.resume(); dbg.run(3, 5000);
  ok(!dbg.running && dbg.reason === 'wp' && /ошибка условия/.test(dbg.detail), `wp с ошибкой в условии: reason=${dbg.reason} detail=${dbg.detail}`);
  dbg.delWp(wid);
}
// слоты: сохранён на машине с большим ОЗУ — при смене модели не ломает загрузку
{
  dbg.command('machine pentagon512');
  dbg.command('slot 1 save');
  ok(dbg.slots[1] && dbg.slots[1].ram.length === 32 * 16384, 'pentagon512: слот сохранён (32 банка)');
  dbg.command('machine s128');
  let threw = false, loaded = false;
  try { loaded = !!dbg.slotLoad(1); } catch (e) { threw = true; }
  ok(threw || !loaded, `s128: слот от 512K не применяется (исключение: ${threw}, загружен: ${loaded})`);
  ok(dbg.slots[1] === null || dbg.slots[1] === undefined, 's128: слот от машины с большим ОЗУ отброшен при смене модели');
  dbg.command('slot 2 save'); dbg.command('slot 2 load');
  ok(dbg.reason === 'slot', 's128: свой слот сохраняется и загружается');
}
// анализ с листингом sjasmplus: строка «метка + команда» (метка в своей колонке, без двоеточия) — код, а не данные.
// Регресс: «START   di», «.sync   call», «MAIN   call» помечались данными → в дизасемблере db вместо инструкций
{
  const m2 = new Spectrum('s128', ROM128());
  const d2 = new Debugger(m2);
  m2.loadSNA(SNA());
  d2.symbols.loadSym(SYM());
  d2.symbols.loadLst(LST(), m2.mem);
  const r0 = d2.analysis([8, 5, 2, 3]);                       // без листинга
  d2.symbols.lst = []; d2.symbols.haveLst = false;
  const r1 = d2.analysis([8, 5, 2, 3]);                       // то же без листинга
  d2.symbols.loadLst(LST(), m2.mem);
  const bit = (bm, la) => bm[la >> 3] >> (la & 7) & 1;
  const la = addr => (2 << 14) | (addr & 0x3FFF);
  for (const [name, a] of [['START (di)', A.START], ['call AY_INIT', A.START + 0x26], ['.sync (call)', A.START + 0x33], ['MAIN', A.MAIN], ['mix8', A.mix8]]) {
    ok(bit(r0.code, la(a)) && !bit(r0.data, la(a)) && bit(r1.code, la(a)), `${name} $${a.toString(16)}: код и с листингом (${bit(r0.code, la(a))}), и без (${bit(r1.code, la(a))})`);
  }
  ok(bit(r0.code, la(A.IM2HANDLER)) && !bit(r1.code, la(A.IM2HANDLER)), `IM2HANDLER $${A.IM2HANDLER.toString(16)}: с листингом — код (обработчик достигается только через таблицу векторов)`);
  for (const [name, a, n] of [['VECTORS', A.VECTORS, 257], ['BYTES_TAB', A.BYTES_TAB, 8]]) {
    let nd = 0;
    for (let i = 0; i < n; i++) if (bit(r0.data, la(a + i))) nd++;
    ok(nd === n && !bit(r0.code, la(a)), `${name}: с листингом ${nd}/${n} байтов — данные`);
  }
}
// ===== v1.0.2: регрессы повторного ревью =====
{
  const at = (a) => dbg.m.mem[(dbg.pageOf(a) << 14) | (a & 0x3FFF)];
  dbg.pause(); dbg.clearBps(); dbg.wps.clear(); dbg.clearPortBps(); dbg.rebuildMasks();
  dbg.setWatches([]);
  // брошенный «шаг через»: пауза снимает временный bp, следующий запуск останавливается по своему условию
  c.pc = 0x8026; c.sp = 0xBE00;
  dbg.stepOver();
  ok(dbg.running && !!dbg.tempBp, 'stepOver: идёт с временным bp');
  dbg.pause();
  ok(!dbg.tempBp && ![...dbg.bps.values()].some(b => b.temp) && dbg.detail === '', 'pause снимает временный bp шага через');
  c.pc = 0x8026; c.sp = 0xBE00;
  dbg.stepOver(); dbg.stepRaster(5, 0);
  ok(!dbg.tempBp, 'stepRaster при идущем «шаге через»: временный bp снят');
  dbg.run(4, 5000);
  ok(!dbg.running && dbg.reason === 'line', `остановка по строке растра, а не по чужому «шагу через»: ${dbg.reason} / ${dbg.detail}`);
  dbg.resume();
  ok(dbg.detail === '', `resume очищает деталь прошлой остановки («${dbg.detail}»)`);
  dbg.pause();
  // «каждый N-й» с N = 0 — bp срабатывает
  dbg.clearBps();
  dbg.setBp({ page: 2, addr: 0x9000 & 0x3FFF, cond: null, hits: 0, enabled: true, countMode: 'mod', countN: 0 });
  dbg.pokeBytes(2, 0x1000, [0x00]);
  c.pc = 0x9000; dbg.stepInto();
  ok(dbg.reason === 'bp', `bp «каждый 0-й» срабатывает: ${dbg.reason}`);
  dbg.clearBps();
  // portbp: 16-битный порт — точное совпадение, 8-битный — по младшему байту; эхо показывает порт целиком
  const pb = dbg.addPortBp({ port: 0xFFFD, rw: 'w' }), p8 = dbg.addPortBp({ port: 0xFE, rw: 'r' });
  ok(pb.mask === 0xFFFF && p8.mask === 0xFF, `маска portbp: $fffd → ${pb.mask.toString(16)}, $fe → ${p8.mask.toString(16)}`);
  dbg.clearPortBps();
  const pl = dbg.command('portbp $fffd w')[0];
  ok(/порт #\$fffd w$/.test(pl) && /порт #\$fffd маска \$ffff/.test(dbg.command('pbl')[0]), `portbp/pbl из консоли: ${pl}`);
  dbg.pokeBytes(2, 0x1000, [0x3E, 0xFF, 0xD3, 0xFD, 0x18, 0xFE]);      // ld a,$ff; out ($fd),a; jr $
  c.pc = 0x9000; dbg.cpu.sp = 0xBE00; dbg.resume(); dbg.run(2, 3000);
  ok(!dbg.running && dbg.reason === 'port', `portbp $fffd из консоли срабатывает на записи в AY: ${dbg.reason} / ${dbg.detail}`);
  // ошибочное условие портового bp видно в причине остановки
  dbg.clearPortBps(); dbg.addPortBp({ port: 0xFFFD, mask: 0xFFFF, rw: 'w', cond: 'nosuchname > 1' });
  c.pc = 0x9000; dbg.resume(); dbg.run(2, 3000);
  ok(dbg.reason === 'port' && /ошибка условия/.test(dbg.detail), `ошибка условия порт. bp в причине остановки: ${dbg.detail}`);
  dbg.clearPortBps();
  // выражения: in(порт) читает порт без побочных эффектов; <(выражение) — младший байт
  const k = dbg.eval('in($fe)');
  ok(k >= 0xA0 && k <= 0xFF, `in($fe) = ${k}`);
  ok(dbg.eval('<($1234 + 1)') === 0x35 && dbg.eval('>($1234)') === 0x12, `<(выражение) = ${dbg.eval('<($1234 + 1)').toString(16)}, >(выражение) = ${dbg.eval('>($1234)').toString(16)}`);
  // условия проверяются при создании; find/sym без аргументов/без результата; fill с отрицательной длиной
  dbg.clearBps();
  ok(/ошибка/.test(dbg.command('bp $8000 a ==')[0]) && dbg.bps.size === 0, 'bp с неверным условием отклоняется');
  dbg.command('bp $8000 hl == 2');
  ok(dbg.bps.size === 1 && /если hl == 2/.test(dbg.command('bl')[0]), 'bp с условием добавляется');
  ok(/ошибка/.test(dbg.command('bp $start')[0]) && /ошибка/.test(dbg.command('watch (')[0]) && /ошибка/.test(dbg.command('wp $8000 1 w (')[0]) && dbg.watches.length === 0, 'bp $start, watch (, wp … ( — ошибки, а не зависание');
  ok(/формат: find/.test(dbg.command('find')[0]) && /не найдено/.test(dbg.command('sym zzzz')[0]), `find без значения / sym без совпадений: ${dbg.command('sym zzzz')[0]}`);
  ok(/неотрицательное/.test(dbg.command('fill $9000 -1 0')[0]) && /нужен аргумент/.test(dbg.command('fill $9000 4')[0]), `fill: ${dbg.command('fill $9000 -1 0')[0]} / ${dbg.command('fill $9000 4')[0]}`);
  dbg.clearBps();
  // смена модели: банк ОЗУ, которого в новой модели нет, — bp удаляется; phys пересчитывается; вотчи сохраняют id и enabled
  dbg.setMachine('scorpion');
  dbg.setBp({ page: 9, addr: 0x8000, cond: null, hits: 0, enabled: true });
  dbg.setBp({ page: 2, addr: 0x9000, cond: null, hits: 0, enabled: true });
  const wid = dbg.addWp(2, 0xA000, 2, 'w', null, false);
  dbg.setMachine('s128');
  const bl = [...dbg.bps.values()], wl = [...dbg.wps.values()];
  ok(bl.length === 1 && bl[0].page === 2 && bl[0].phys === 2 * PAGE + 0x1000, `после смены модели: bp только в общем ОЗУ, phys пересчитан (${bl.map(b => b.page + ':' + b.phys.toString(16)).join(' ')})`);
  ok(wl.length === 2 && wl[0].id === wid && wl[0].enabled === false, `вотчпоинт после смены модели: id ${wl[0] && wl[0].id} (был ${wid}), enabled ${wl[0] && wl[0].enabled}`);
  dbg.clearBps(); dbg.wps.clear(); dbg.rebuildMasks();
  ok(at(0x8026) === 0xCD, 'фикстура не изменена: call в $8026 на месте');
}
console.log(fails ? `debug: ${fails} FAIL` : 'debug: ok');
process.exit(fails ? 1 : 0);
