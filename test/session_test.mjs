// Сессия (ядро worker'а) на тестовой фикстуре: протокол сообщений, статический анализ функций, граф блоков,
// экспорт, поиск, слоты, модели, лента, снапшоты, консоль.
import { Session, SENT } from '../js/session.js';
import { T } from '../js/i18n.js';
import { PAGE } from '../js/consts.js';
import { ROM48, ROM128, SNA, SNA48, SYM, LST, sym, HAS_REAL_ROM, HAS_TRDOS, TRDOS, skip } from './lib/res.mjs';
const rom = ROM128().buffer;
const sna = SNA().buffer;
const symText = SYM();
const A = sym();
let fails = 0, n = 0;
const ok = (c, msg) => { n++; console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const msgs = [];
// post как в worker: перенесённые буферы отсоединяются у отправителя (structuredClone с transfer) — ловит повторное использование
const S = new Session((msg, tr) => msgs.push({ msg: tr && tr.length ? structuredClone(msg, { transfer: tr }) : msg, tr }));
const last = type => [...msgs].reverse().find(x => x.msg.type === type);
const lastId = () => [...msgs].reverse().find(x => x.msg.type === 'id');
let id = 0;
const call = async (m) => { msgs.length = 0; await S.dispatch({ rid: ++id, ...m }); const x = lastId(); if (!x) throw new Error('нет ответа id на ' + JSON.stringify(m).slice(0, 80)); return 'result' in x.msg ? x.msg.result : x.msg; };
const m = S.m, dbg = S.dbg;

// init + load
let r = await call({ type: 'init', roms: { 128: rom }, profile: 's128' });
ok(r.hasRom === true && r.profile.id === 's128' && r.profile.romBase === 8, `init: hasRom, профиль ${r.profile.id}, romBase ${r.profile.romBase}`);
r = await call({ type: 'load', name: 'zxtest.sna', data: sna, sym: symText });
const st = last('state').msg;
ok(st && st.memPages && st.memPages.length === 8 && st.romPages && st.romPages.length === S.m.mem.length / 16384 - 8 && st.romPages.length >= 2 && st.profile.id === 's128' && last('frame').msg.img.byteLength === 320 * 240 * 4,   // страниц ПЗУ 2, либо 3, если найден trdos.rom
  `load: состояние с ${st.memPages.length} страницами ОЗУ, ПЗУ ${st.romPages.join(',')}, кадр ${last('frame').msg.img.byteLength} байт, меток ${st.bps.length}`);
// ROM0 у 128K — редактор (там CLS на $21EF, а не на $0D6B), ROM1 — 48K BASIC; метки приходят в состоянии (st.romLabels)
const romLabels = st.romLabels && st.romLabels.pages;
ok(S.dbg.symbols.list.some(s => s.name === 'BEAT') && S.dbg.symbols.resolve('KSTATE')?.value === 0x5C00 &&
  (HAS_REAL_ROM[128]
    ? S.dbg.symbols.label(9, 0x0D6B) === 'CLS' && S.dbg.symbols.label(8, 0x21EF) === 'CLS' && S.dbg.symbols.label(8, 0x0D6B) === null && romLabels && Object.keys(romLabels[8]).length > 300 && Object.keys(romLabels[9]).length > 250
    : S.dbg.symbols.label(8, 0x0D6B) === null),
  `load: символы ${S.dbg.symbols.list.length}, метки ПЗУ ${romLabels ? [8, 9].map(p => p + ':' + Object.keys(romLabels[p] || {}).length).join(' ') : 'нет'}, системные переменные (KSTATE) на месте`);
r = await call({ type: 'state', mem: true });
ok(r && Array.isArray(r.memPages) && r.profile && r.profile.id === 's128' && r.regs && r.map, `state: ответ на запрос состояния — модель ${r && r.profile && r.profile.id}, изменённых страниц: ${r && r.memPages && r.memPages.length}, регистры ${!!(r && r.regs)}`);
r = await call({ type: 'bp', op: 'add', page: 2, addr: A.BEAT & 0x3FFF });
ok(r.bp && r.bp.id >= 1 && r.bps.length === 1, `bp: #${r.bp.id}, всего ${r.bps.length}`);
r = await call({ type: 'run' });
dbg.run(Infinity, 3000);
S.stoppedAll();
ok(dbg.reason === 'bp' && m.cpu.pc === A.BEAT, `run до bp: reason=${dbg.reason} pc=${m.cpu.pc.toString(16)}`);
// анализ + функции
r = await call({ type: 'analyze', map: Array.from(m.map) });
ok(r.code instanceof Uint8Array && r.hits instanceof Uint16Array && r.heat instanceof Uint8Array && r.xrTo instanceof Int32Array && r.cdVersion >= 0, `analyze: code ${r.code.length} Б, xrTo ${r.xrTo.length}, hits ${r.hits.length}`);
// повторный анализ: смена карты и обратно — карта кода каждого окна из свежего анализа, а не из кеша прошлого
{
  const w3 = b => b.subarray(3 * 2048, 4 * 2048);
  const ra = await call({ type: 'analyze', map: [8, 5, 2, 0] });                 // банк 0 в окне $C000: там B0_TITLE
  const rb = await call({ type: 'analyze', map: [8, 5, 2, 3] });                 // банк 3: там B3_NOISE
  const rc = await call({ type: 'analyze', map: [8, 5, 2, 0] });
  ok(rc.code.every((v, i) => v === ra.code[i]) && w3(ra.code).some((v, i) => v !== w3(rb.code)[i]), 'analyze: смена карты даёт свежий анализ (не карту прошлой карты)');
  const fa = (await call({ type: 'funcs', op: 'list', pages: [0] })).funcs;
  ok(fa.some(f => f.name === 'B0_TITLE') && fa.every(f => f.page === 0), `банк 0 после возврата карты: функции ${fa.length}, B0_TITLE на месте`);
  await call({ type: 'analyze', map: [8, 5, 2, 3] });
}
r = await call({ type: 'funcs', op: 'list', pages: [2] });
const fl = r.funcs;
ok(fl.length >= 14 && fl.every(f => f.page === 2 && f.end > f.entry), `funcs list: ${fl.length} функций в банке 2, с именами ${fl.filter(f => f.name).length}, догадки ${fl.filter(f => f.guess.length).length}`);
ok(fl.some(f => f.name === 'BEAT') && fl.some(f => f.name === 'FAR_CALL') && fl.some(f => f.off === 0), `funcs list: имена из меток (BEAT, FAR_CALL), START со смещением 0`);
const fn = fl.find(f => f.insns > 12 && f.calls > 0) || fl[0];
r = await call({ type: 'funcs', op: 'info', phys: fn.entry });
ok(r.asm.length === fn.insns && r.regs && r.features.length > 0 && Array.isArray(r.callees), `funcs info ${fn.name || hex(fn.off)}: asm ${r.asm.length}, IN ${r.regs.in.join(',') || '-'} OUT ${r.regs.out.join(',') || '-'}, callees ${r.callees.length}, features ${r.features.length}`);
r = await call({ type: 'funcs', op: 'lift', phys: fn.entry });
ok(typeof r.text === 'string' && r.text.includes('//') && r.body.length > 3, `lift: ${r.body.length} строк псевдокода`);
// контекст для ИИ: род кода, начала базовых блоков (по ним режется крупный листинг), карта памяти; адрес внутри функции — та же функция
{
  const c = await call({ type: 'context', phys: fn.entry });
  const inside = await call({ type: 'context', phys: fn.entry + 3 });
  const la0 = 0x8000 + (fn.entry & 0x3FFF);
  ok(!c.error && c.entry === fn.entry && c.kind === fn.kind && Array.isArray(c.leaders) && c.leaders.length >= 1 && c.leaders[0] === la0 && Array.isArray(c.map) && c.map.join() === m.map.join() &&
    typeof c.asm === 'string' && c.addrs.length === fn.insns && c.addrs[0] === la0 && typeof c.pseudo === 'string' && typeof c.hits === 'number' && Array.isArray(c.callees) && Array.isArray(c.callers),
    `context: ${c.name || hex(fn.off)} ${c.kind}, блоков ${c.leaders.length}, команд ${c.addrs.length}, вызовов ${c.callees.length}`);
  ok(!inside.error && inside.entry === fn.entry, 'context: адрес внутри функции даёт ту же функцию');
  const free = [...Array(m.ramPages).keys()].find(p => !m.map.includes(p) && !S.pageCode(p));
  if (free !== undefined) { const bad = await call({ type: 'context', phys: (free << 14) | 0x100 }); ok(!!bad.error && !bad.asm, `context: банк ${free} без кода — «${bad.error}»`); }
  else skip('context без кода: все банки с кодом');
  const facts = await call({ type: 'aifacts' });
  ok(facts && typeof facts.machine === 'string' && typeof facts.hasAy === 'boolean' && Array.isArray(facts.blocks) && facts.ramPages === 8 && !!facts.name && !!facts.entry && Number.isInteger(facts.entry.page),
    `aifacts: «${facts.name}», ${facts.machine}, AY ${facts.hasAy}, блоков ${facts.blocks.length}, вход ${facts.entry && facts.entry.page}:${hex(facts.entry && facts.entry.addr)} (${facts.entry && facts.entry.why})`);
}
// второй проход анализа («метка сразу после ret/jp/halt — вероятный вход») — только метки пользователя: встроенные имена
// $5B00–$5CB5 (рутины редактора 128K в ОЗУ, системные переменные) — по большей части данные, и от них обход расходился
// по экрану и системным переменным как по коду (в 128K-демо 31 «функция» из 49 была таким мусором)
{
  const b2 = 5 * PAGE + 0x1BFE, saved = [m.mem[b2], m.mem[b2 + 1]];
  m.mem[b2] = 0xAF; m.mem[b2 + 1] = 0xC9;                     // xor a ; ret — прямо перед KSTATE ($5C00)
  dbg.hits[b2] = 1; dbg.hits[b2 + 1] = 1;
  const isC = (r, a) => r.code[a >> 3] >> (a & 7) & 1;
  const r1 = dbg.analysis([...m.map], {});
  const junk = isC(r1, 0x5C00) || isC(r1, 0x5C78);
  dbg.symbols.list.push({ name: 'MY_ENTRY', value: 0x5C00, pages: [5], user: true });
  const r2 = dbg.analysis([...m.map], {});
  const user = isC(r2, 0x5C00);
  dbg.symbols.list.pop(); dbg.symbols.list.push({ name: 'FROM_SYM', value: 0x5C00, pages: null });
  const r3 = dbg.analysis([...m.map], {});
  dbg.symbols.list.pop();
  dbg.hits[b2] = 0; dbg.hits[b2 + 1] = 0; m.mem[b2] = saved[0]; m.mem[b2 + 1] = saved[1];
  ok(isC(r1, 0x5BFF) && !junk, 'анализ: встроенная метка (KSTATE) сразу после ret не превращает системные переменные в код');
  ok(user && isC(r3, 0x5C00), 'анализ: метка пользователя и из .sym сразу после ret — вероятный вход, разбирается');
  { const pr = S.program(), named = pr.page(2).funcs.map(f => S.fnSummary(f, pr)).filter(x => x.name);
    ok(named.length > 0 && named.every(x => x.sys === false), `fnSummary: имена из .sym (${named.slice(0, 3).map(x => x.name).join(', ')}…) — не служебный код (sys=false)`); }
}
// граф базовых блоков для вида «Граф»: блоки функции покрывают код без перекрытий, цикл на блоке и halt на месте;
// адрес внутри инструкции относится к той же функции; ПЗУ (анализ не выделил функцию) — обход потока; явный local-обход
const hex4 = a => a.toString(16).padStart(4, '0');
{
  const start = fl.find(f => f.off === 0) || fl[0], map = Array.from(m.map);
  r = await call({ type: 'funcs', op: 'graph', phys: start.entry, map });
  const gb = r.blocks, contiguous = gb.every((b, i) => i === 0 || b.start >= gb[i - 1].end), terms = new Set([null, 'jmp', 'ijmp', 'jcc', 'ret', 'retcc', 'halt']);
  ok(r.entry === start.entry && r.page === 2 && !r.local && gb.length >= 2 && gb[0].start === start.entry && contiguous && gb.every(b => b.end > b.start && terms.has(b.term)),
    `graph ${r.name || hex4(start.off)}: ${gb.length} блоков, ${gb.reduce((a, b) => a + b.end - b.start, 0)} байт, без перекрытий`);
  ok(gb.some(b => b.term === 'jcc' && b.tgt !== null && ((b.tgt & (PAGE - 1)) === (b.start & (PAGE - 1)))) && gb.some(b => b.term === 'halt'),
    `graph: цикл на самом блоке (jr c, $) и halt в конце: ${gb.filter(b => b.term === 'jcc' && (b.tgt & (PAGE - 1)) === (b.start & (PAGE - 1))).length}, halt ${gb.filter(b => b.term === 'halt').length}`);
  r = await call({ type: 'funcs', op: 'graph', phys: start.entry + 0x1f, map });           // внутри инструкции ld ($b9ff),a (3 байта с +0x1d)
  ok(r.entry === start.entry && !r.local && r.blocks.length === gb.length, `graph от адреса внутри инструкции: та же функция от ${hex4(r.entry & (PAGE - 1))}`);
  r = await call({ type: 'funcs', op: 'graph', phys: start.entry, map, local: true });
  ok(r.local === true && r.entry === start.entry && r.blocks.length >= 2 && r.blocks[0].start === start.entry && r.blocks.every((b, i) => i === 0 || b.start >= r.blocks[i - 1].end) && r.blocks.some(b => b.term === 'halt'),
    `graph явным обходом потока: ${r.blocks.length} блоков от ${hex4(r.entry & (PAGE - 1))}, имя ${r.name}`);
  if (HAS_REAL_ROM[128]) {                                                               // CLS в настоящем ПЗУ: 48K BASIC — ROM1
    r = await call({ type: 'funcs', op: 'graph', phys: ((m.romBase + 1) << 14) | 0x0d6b, map });
    ok(r.local === true && r.page === m.romBase + 1 && (r.entry & (PAGE - 1)) === 0x0d6b && r.name === 'CLS' && r.blocks.length >= 1 && r.blocks.some(b => b.start <= r.entry && r.entry < b.end),
      `graph ПЗУ ${r.name}: обход потока, ${r.blocks.length} блоков`);
  } else skip('graph ПЗУ (CLS): нужно настоящее ПЗУ 128K');
  r = await call({ type: 'funcs', op: 'graph', phys: (2 << 14) | ((A.BYTES_TAB + 5) & 0x3FFF), map });   // данные в проанализированном банке: не код и без метки
  ok(!!r.error && !r.blocks, `graph для адреса данных в ОЗУ: ${r.error} (в интерфейсе — фрагмент)`);
}
r = await call({ type: 'context', phys: fn.entry });
ok(typeof r.pseudo === 'string' && typeof r.asm === 'string' && Array.isArray(r.callees) && r.where, `context: ${r.asm.split('\n').length} строк листинга, псевдокод ${r.pseudo.split('\n').length} строк`);
// регресс: адреса листинга для ИИ — логические (окно функции) в виде 0x8000, как требует схема ответа модели.
// Раньше печатались физические без 0x (08000, а для банка 0 в окне $C000 — 000xx): модель теряла окно,
// и её комментарии попадали в другой банк. Проверяем и формат, и банк вне «своего» окна (страница 0 в $C000)
{
  await call({ type: 'analyze', map: [8, 5, 2, 0] });          // банк 0 в окне $C000: физический адрес ≠ логическому
  const f0 = (await call({ type: 'funcs', op: 'list', pages: [0] })).funcs.find(f => f.insns >= 2);
  await call({ type: 'analyze', map: [8, 5, 2, 3] });          // вернуть исходную карту
  ok(!!f0 && f0.entry < PAGE, `context: для проверки адресов есть функция в странице 0${f0 ? ' (' + (f0.name || hex(f0.off)) + ', ' + f0.insns + ' инстр.)' : ' — НЕТ'}`);
  for (const f of [fn, ...(f0 ? [f0] : [])]) {
    const c = await call({ type: 'context', phys: f.entry });
    const lines = c.asm.split('\n'), lo = (c.win * PAGE) | c.off, hi = (c.win * PAGE) | (c.end & (PAGE - 1));
    const listed = lines.map(l => /^  0x([0-9a-f]{4}): /.exec(l)).map(m => m && parseInt(m[1], 16));
    ok(lines.length === f.insns && Number.isInteger(lo) && listed.every(a => a !== null) && Array.isArray(c.addrs) && c.addrs.length === listed.length && c.addrs.every((a, i) => a === listed[i]) &&
       listed[0] === lo && listed.every(a => a >= lo && a < hi),
       `context ${f.name || hex(f.off)}: ${lines.length} адресов листинга 0x${lo.toString(16)}…0x${(hi - 1).toString(16)} — логические, окно $${(c.win * PAGE).toString(16)}, страница ${f.page}`);
  }
}
r = await call({ type: 'export', kind: 'asm', pages: [2], name: 'test' });
const ex = r;
ok(typeof ex.text === 'string' && ex.text.includes('device zxspectrum48') && ex.bins.length === 1 && ex.bins[0].page === 2, `export asm: ${ex.text.split('\n').length} строк, bins ${JSON.stringify(ex.bins)}`);
{ // SkoolKit-форматы и HTML — через ту же команду экспорта
  const h = await call({ type: 'export', kind: 'html', pages: [2], name: 'test' });
  const sk = await call({ type: 'export', kind: 'skool', pages: [2], name: 'test' });
  const ct = await call({ type: 'export', kind: 'ctl', pages: [2], name: 'test' });
  ok(h.text.startsWith('<!doctype html>') && h.stats.pages === 1 && h.stats.lines > 0 && h.text.includes('export: ') === false, `export html: страниц ${h.stats.pages}, записей ${h.stats.blocks}, строк ${h.stats.lines}`);
  ok(sk.text.startsWith('@start') && sk.stats.blocks > 0 && ct.text.split('\n').slice(0, 3).join(' | ').startsWith('@') && ct.stats.blocks > 0, `export skool/ctl: записей ${sk.stats.blocks} / ${ct.stats.blocks}`);
}
r = await call({ type: 'search', spec: { type: 'u8', value: 0xC3, pages: [2] } });
ok(r.results.length > 0 && r.results.every(e => (e.phys >> 14) === 2), `search: ${r.total} совпадений`);
r = await call({ type: 'mark' }); m.mem[dbg.physOf(0x9000)] ^= 0x55; r = await call({ type: 'diff' });
ok(r.total === 1, `mark/diff: ${r.total} байт`);
r = await call({ type: 'slots', op: 'save', i: 3 });
dbg.resume(); dbg.run(5, 5000); dbg.pause();
r = await call({ type: 'slots', op: 'load', i: 3 });
ok(dbg.reason === 'slot', `slots: save/load → ${dbg.reason}`);
r = await call({ type: 'machine', model: 'list' });
ok(r.models.length === 8, `machine list: ${r.models.map(x => x.id).join(',')}`);
r = await call({ type: 'machine', model: 'pentagon' });
ok(m.prof.id === 'pentagon' && r.profile.frameT === 71680 && last('state').msg.romPages.length === 3, `machine pentagon: frameT ${r.profile.frameT}, страниц ПЗУ ${last('state').msg.romPages.join(',')}`);
r = await call({ type: 'machine', model: 's128' });
// лента: TAP из двух блоков
const name = 'test';
const hdr = [3, ...[...name].map(c => c.charCodeAt(0)), ...Array(10 - name.length).fill(32), 4, 0, 0, 0x80, 0, 0];   // тип, имя ×10, длина, старт, param2
const crc = b => b.reduce((a, x) => a ^ x, 0);
const blk = (flag, d) => { const b = [flag, ...d]; return [b.length + 1 & 255, (b.length + 1) >> 8, ...b, crc(b)]; };   // длина = флаг + данные + КС
const tap = new Uint8Array([...blk(0, hdr), ...blk(255, [0xDE, 0xAD, 0xBE, 0xEF])]);
r = await call({ type: 'load', name: 'test.tap', data: tap.buffer });
ok(r.kind === 'tap' && r.tapeInfo.blocks.length === 2 && r.tape.blocks === 2 && r.tapeInfo.blocks[0].name.trim() === 'test', `tape load: ${r.tapeInfo.blocks.length} блоков, «${r.tapeInfo.blocks[0].name}», всего ${r.tape.totalMs} мс`);
{ const tn = S.tapeNow(); ok(tn.totalMs === r.tape.totalMs && tn.name === 'test.tap' && tn.blocks === 2 && tn.totalMs > 0, `tape state: в кадре/состоянии имя «${tn.name}», блоков ${tn.blocks}, длительность ${tn.totalMs} мс (не NaN)`); }
dbg.clearBps();
r = await call({ type: 'tape', op: 'play' });
ok(r.tape.playing && !dbg.running, 'tape play: лента играет, машина остаётся на паузе (запуск — отдельно)');
let ear = 0;
for (let i = 0; i < 200; i++) { const f = m.cpu.frame; do { m.cpu.step(); } while (m.cpu.frame === f); ear |= m.readUla(0xFE) & 0x40; }
dbg.pause();
ok(ear === 0x40, `tape: EAR на порту #FE = ${ear.toString(16)} (пилот — чередование)`);
r = await call({ type: 'tape', op: 'block', i: 1 });
ok(r.tape.block === 1 && r.tape.playing, `tape block 1: позиция ${r.tape.block}`);
dbg.pause();
r = await call({ type: 'tape', op: 'eject' });
ok(r.tape === null && m.tape === null, 'tape eject');
// листинг BASIC: программа и переменные в памяти машины (PROG…VARS, банк 5), блок ленты, ошибки
{
  const w5 = (addr, v) => { m.mem[5 * PAGE | (addr & 0x3FFF)] = v & 255; m.mem[5 * PAGE | (addr + 1 & 0x3FFF)] = v >> 8; };
  const NUM = v => [0x0E, 0, 0, v & 255, v >> 8, 0];
  const body = [0x00, 0x0A, 0x0A, 0x00, 0xF5, 0x20, 0x31, ...NUM(1), 0x0D];                          // 10 PRINT 1 (длина — текст с $0D, без заголовка)
  const vars = [0x61, 0x81, 0x40, 0, 0, 0, 0x80];                                                      // a = 1.5
  body.forEach((b, i) => m.mem[5 * PAGE | ((0x5CCB + i) & 0x3FFF)] = b);
  vars.forEach((b, i) => m.mem[5 * PAGE | ((0x5CCB + body.length + i) & 0x3FFF)] = b);
  w5(0x5C53, 0x5CCB); w5(0x5C4B, 0x5CCB + body.length); w5(0x5C59, 0x5CCB + body.length + vars.length);
  r = await call({ type: 'basic' });
  ok(r.kind === 'mem' && r.lines.length === 1 && r.lines[0].text === 'PRINT 1' && r.vars.length === 1 && r.vars[0].text === 'a=1.5' && r.prog === 0x5CCB && r.varsAddr === 0x5CCB + body.length && r.vars[0].addr === 0x5CCB + body.length,
    `basic: снимок — ${r.lines.map(l => l.line + ' ' + l.text).join('; ')} / ${r.vars.map(v => v.text).join('; ')}`);
  const line = (n, t) => [n >> 8, n & 255, t.length + 1 & 255, (t.length + 1) >> 8, ...t, 0x0D];
  const prog = [...line(1, [0xEF, 0x22, 0x22, ...NUM(40000)]), 0x80];                                   // 1 LOAD "" 40000
  const arr = [0x0D, 0x00, 0x01, 0x02, 0x00, ...NUM(5).slice(1), ...NUM(7).slice(1)];                  // массив b(2): объём (от байта измерений до конца), 1 измерение, 2, элементы
  const head = (type, nm, len, p1, p2) => [type, ...[...nm].map(c => c.charCodeAt(0)), ...Array(10 - nm.length).fill(32), len & 255, len >> 8, p1 & 255, p1 >> 8, p2 & 255, p2 >> 8];
  const tap2 = new Uint8Array([...blk(0, head(0, 'loader', prog.length, 1, 0)), ...blk(255, prog), ...blk(0, head(1, 'data', arr.length, 0x80 | 2, 0)), ...blk(255, arr), ...blk(0, head(3, 'code', 4, 0, 0))]);
  r = await call({ type: 'load', name: 'basic.tap', data: tap2.buffer });
  ok(r.tapeInfo.blocks.length === 5 && r.tapeInfo.blocks[0].typeCode === 0 && r.tapeInfo.blocks[2].typeCode === 1, `basic: лента из ${r.tapeInfo.blocks.length} блоков, typeCode в описании: ${r.tapeInfo.blocks[0].typeCode}/${r.tapeInfo.blocks[2].typeCode}`);
  r = await call({ type: 'basic', tape: 0 });
  ok(r.kind === 'tape' && r.name === 'loader' && r.lines.length === 1 && r.lines[0].text === 'LOAD ""40000' && r.vars.length === 0, `basic: блок ленты «${r.name}» — ${r.lines.map(l => l.text).join('; ')}`);
  r = await call({ type: 'basic', tape: 2 });
  ok(r.lines.length === 0 && r.vars.length === 1 && r.vars[0].text === 'b(2)=5 7', `basic: блок массива — ${r.vars.map(v => v.text).join('; ')}`);
  r = await call({ type: 'basic', tape: 4 }); const e1 = r.error;
  r = await call({ type: 'basic', tape: 9 }); const e2 = r.error;
  ok(e1 === T('за этим заголовком нет блока с данными') && e2, `basic: заголовок без данных → «${e1}», чужой индекс → «${e2}»`);
  await call({ type: 'tape', op: 'eject' });
  r = await call({ type: 'basic', tape: 0 }); const e3 = r.error;
  r = await call({ type: 'basic', disk: 0 }); const e4 = r.error;
  ok(e3 === T('лента не вставлена') && e4 === T('диск не вставлен'), `basic: без ленты → «${e3}», без диска → «${e4}»`);
}
// .z80 экспорт/импорт через сессию
const memBefore = m.mem.slice(), mapBefore = Array.from(m.map);
r = await call({ type: 'savez80' });
const z = new Uint8Array(r.data);
ok(z.length > 1000 && z.length < 140000, `z80: файл ${z.length} байт`);
r = await call({ type: 'load', name: 'out.z80', data: z.buffer, sym: symText });   // снимок без .sym меток не сохраняет — как в интерфейсе, .sym передаётся с ним
ok(r.kind === 'z80' && r.machine === 's128' && m.mem.every((v, i) => v === memBefore[i]) && m.map.every((v, i) => v === mapBefore[i]), `z80: сохранён ${z.length} байт, загружен как ${r.machine}; память и карта совпадают`);
// консоль
r = await call({ type: 'cmd', text: 'bp beat' });
ok(r.lines[0].startsWith('bp #'), `cmd: ${r.lines[0]}`);
r = await call({ type: 'cmd', text: 'callargs beat' });
ok(r.lines.length >= 1, `cmd callargs: ${r.lines[0]}`);
r = await call({ type: 'cmd', text: 'trace on 2' });
r = await call({ type: 'step', kind: 'into' });
r = await call({ type: 'traceGet', from: 0 });
ok(Array.isArray(r.lines), `trace: ${r.lines.length} строк`);
// модель по снимку, пока пользователь не выбрал её сам: 48K .sna на 128K → Spectrum 48K (обработчик IM 1 ПЗУ 128K уходит
// в $5B00, где в 48K-памяти снимка его нет — пример rainbow «зависал»), 128K .sna на 48K → Spectrum 128K
{
  const out = [];
  const T2 = new Session(msg => out.push(msg));
  let rid = 5000;
  const call2 = async (m) => { out.length = 0; await T2.dispatch({ rid: ++rid, ...m }); const x = [...out].reverse().find(y => y.type === 'id'); return 'result' in x ? x.result : x; };
  await call2({ type: 'init', roms: { 128: rom.buffer }, profile: 's128', autoModel: true });
  let r2 = await call2({ type: 'load', name: 'rainbow.sna', data: SNA48().buffer });
  ok(r2.switched === true && r2.profile.id === 's48', `модель по снимку: 48K .sna → ${r2.profile.id} (переключена: ${r2.switched})`);
  r2 = await call2({ type: 'load', name: 'zxtest.sna', data: SNA().buffer });
  ok(r2.switched === true && r2.profile.id === 's128', `модель по снимку: 128K .sna → ${r2.profile.id}`);
  r2 = await call2({ type: 'load', name: 'rainbow.sna', data: SNA48().buffer });
  ok(r2.switched === true && r2.profile.id === 's48', `снова 48K .sna → ${r2.profile.id}`);
  await call2({ type: 'machine', model: 'pentagon' });
  r2 = await call2({ type: 'load', name: 'rainbow.sna', data: SNA48().buffer });
  ok(r2.switched === false && r2.profile.id === 'pentagon', `после явного выбора модели (pentagon) снимок её не меняет: ${r2.profile.id}`);
  await call2({ type: 'cmd', text: 'machine s48' });
  r2 = await call2({ type: 'load', name: 'zxtest.sna', data: SNA().buffer });
  ok(r2.switched === false && r2.profile.id === 's48', `после консольной machine: ${r2.profile.id} — снимок её не меняет`);
  await call2({ type: 'init', roms: { 128: rom.buffer }, profile: 's128', autoModel: false });            // сохранённый в настройках выбор
  r2 = await call2({ type: 'load', name: 'rainbow.sna', data: SNA48().buffer });
  ok(r2.switched === false && r2.profile.id === 's128', `сохранённая модель из настроек: 48K .sna не переключает (${r2.profile.id})`);
}
// v1.0.2: «machine list» и опечатка в имени модели — не выбор пользователя: модель по-прежнему выбирается по снимку;
// условия брейкпоинтов проверяются при создании; portbp 16-битного порта — точное совпадение
{
  const out = [];
  const T3 = new Session(msg => out.push(msg));
  let rid = 7000;
  const call3 = async (m) => { out.length = 0; await T3.dispatch({ rid: ++rid, ...m }); const x = [...out].reverse().find(y => y.type === 'id'); return 'result' in x ? x.result : x; };
  await call3({ type: 'init', roms: { 128: rom.buffer }, profile: 's128', autoModel: true });
  let r3 = await call3({ type: 'cmd', text: 'machine list' });
  ok(r3.lines.length >= 8, `machine list: ${r3.lines.length} строк`);
  r3 = await call3({ type: 'load', name: 'rainbow.sna', data: SNA48().buffer });
  ok(r3.switched === true && r3.profile.id === 's48', `после «machine list» снимок всё ещё выбирает модель: ${r3.profile.id}`);
  r3 = await call3({ type: 'load', name: 'zxtest.sna', data: SNA().buffer });
  ok(r3.profile.id === 's128', `128K .sna → ${r3.profile.id}`);
  r3 = await call3({ type: 'cmd', text: 'machine nosuchmodel' });
  ok(/неизвестная модель/.test(r3.lines.join(' ')), `machine с опечаткой: ${r3.lines.join(' ')}`);
  r3 = await call3({ type: 'load', name: 'rainbow.sna', data: SNA48().buffer });
  ok(r3.switched === true && r3.profile.id === 's48', `после опечатки в machine снимок всё ещё выбирает модель: ${r3.profile.id}`);
  const errOf = async (m) => { const r = await call3(m); return r && r.error ? String(r.error) : ''; };      // ошибка приходит ответом с тем же rid
  const e1 = await errOf({ type: 'bp', op: 'add', page: 2, addr: 0x8000, cond: 'a ==' });
  ok(/неожиданный конец/.test(e1) && (await call3({ type: 'bp', op: 'list' })).bps.length === 0, `bp с неверным условием отклонён: «${e1}»`);
  r3 = await call3({ type: 'bp', op: 'add', page: 2, addr: 0x8000, cond: 'a == 3' });
  ok(r3.bps.length === 1 && r3.bps[0].cond === 'a == 3', `bp с условием добавлен: ${JSON.stringify(r3.bps[0] && r3.bps[0].cond)}`);
  const e2 = await errOf({ type: 'bp', op: 'update', id: r3.bps[0].id, patch: { cond: 'hl ==' } });
  ok(/неожиданный/.test(e2), `bp update с неверным условием отклонён: «${e2}»`);
  const e3 = await errOf({ type: 'wp', op: 'add', page: 2, addr: 0x8000, len: 1, rw: 'w', cond: 'hl ==' });
  ok(/неожиданный конец/.test(e3), `wp с неверным условием отклонён: «${e3}»`);
  const e4 = await errOf({ type: 'portbp', op: 'add', port: 0xFFFD, rw: 'w', cond: '(' });
  ok(/неожиданный/.test(e4), `portbp с неверным условием отклонён: «${e4}»`);
  r3 = await call3({ type: 'portbp', op: 'add', port: 0xFFFD, rw: 'w' });
  ok(r3.portBps.length === 1 && r3.portBps[0].mask === 0xFFFF, `portbp $fffd: маска ${r3.portBps[0] && r3.portBps[0].mask.toString(16)} (точное совпадение)`);
  r3 = await call3({ type: 'portbp', op: 'add', port: 0xFE, rw: 'r' });
  ok(r3.portBps[1].mask === 0xFF, `portbp $fe: маска ${r3.portBps[1].mask.toString(16)} (любой старший байт — как у ULA)`);
}
// v1.0.3: NMI из интерфейса и предупреждение о .sna на машине с большим ОЗУ
{
  dbg.pause(); m.cpu.pc = 0x8000;
  const rn = await call({ type: 'nmi' });
  const stn = last('state').msg;
  ok(rn.nmi === 'taken' && m.cpu.pc === 0x66 && stn.reason === 'nmi' && stn.regs && stn.regs.pc === 0x66 && last('frame'), `nmi (128K без TR-DOS): ${rn.nmi}, pc=${hex(m.cpu.pc)}, причина ${stn.reason}`);
  ok(/NMI: ok/.test(dbg.command('nmi').join(' ')) && m.cpu.pc === 0x66, `консоль: nmi → pc=${hex(m.cpu.pc)}`);
  const rsv = await call({ type: 'save' });
  ok(rsv.data && rsv.data.byteLength > 131000 && !rsv.warning, `save на 128K: ${rsv.data.byteLength} байт, без предупреждения`);
  await call({ type: 'machine', model: 'pentagon512' });
  const rsv2 = await call({ type: 'save' });
  ok(rsv2.data && /банки 8–31/.test(rsv2.warning || ''), `save на Pentagon 512K: предупреждение «${rsv2.warning}»`);
  await call({ type: 'machine', model: 's128' });
}
// мастер открытия (1.5.0): описание файла (peek), доступность ПЗУ по моделям, явная модель снимка, явное решение
// по загрузке ленты, прогон N кадров
{
  const pk = async (name, data) => { const r = await S.peek(name, data); return r; };
  let r = await pk('zxtest.sna', SNA());
  ok(r.kind === 'sna' && r.group === 'snapshot' && r.ramKb === 128 && r.modelHint === null && r.size === SNA().length, `peek sna-128: группа ${r.group}, ОЗУ ${r.ramKb}, модель «${r.modelHint}» (128K/+2/Pentagon по файлу не различить), PC ${hex(r.pc)}`);
  r = await pk('rainbow.sna', SNA48());
  ok(r.kind === 'sna' && r.ramKb === 48 && r.modelHint === 's48' && r.pc === 0x8000, `peek sna-48: модель ${r.modelHint}, PC ${hex(r.pc)}`);
  const D = t => [...t].map(c => c.charCodeAt(0)), NUM = v => [0x0E, 0, 0, v & 255, v >> 8, 0];
  const body = [0xF4, ...D('16384'), ...NUM(16384), 0x2C, ...D('170'), ...NUM(170)];
  const prog = [0, 10, (body.length + 1) & 255, (body.length + 1) >> 8, ...body, 0x0D];
  const name = [...'loadtest'].map(c => c.charCodeAt(0)).concat(Array(2).fill(32));
  const blk = (flag, d) => { const b = [flag, ...d]; return [b.length + 1 & 255, (b.length + 1) >> 8, ...b, b.reduce((a, x) => a ^ x, 0)]; };
  const tapU8 = new Uint8Array([...blk(0, [0, ...name, prog.length & 255, prog.length >> 8, 10, 0, prog.length & 255, prog.length >> 8]), ...blk(255, prog)]);
  r = await pk('loadtest.tap', tapU8);
  ok(r.kind === 'tap' && r.group === 'tape' && r.blocks === 2 && r.programs === 1 && r.headers[0].name === 'loadtest' && r.headers[0].param1 === 10 && r.headers[0].start === 0, `peek tap: ${r.blocks} блока, программ ${r.programs}, заголовок «${r.headers[0].name}» строка ${r.headers[0].param1}`);
  const sclBody = [...D('SINCLAIR'), 2, ...[...'boot    '].map(c => c.charCodeAt(0)), 0x42, 10, 0, 5, 0, 1, ...[...'screen  '].map(c => c.charCodeAt(0)), 0x43, 0, 0x40, 0, 8, 8, ...new Uint8Array(256 + 8 * 256).fill(0)];
  const sclSum = sclBody.reduce((a, x) => a + x, 0) >>> 0;                            // контрольная сумма: 32-битная сумма всего файла, в его конце
  const scl = new Uint8Array([...sclBody, sclSum & 255, sclSum >> 8 & 255, sclSum >> 16 & 255, sclSum >>> 24]);
  r = await pk('disk.scl', scl);
  ok(r.kind === 'scl' && r.group === 'disk' && r.files.length === 2 && r.files[0].name === 'boot' && r.files[0].type === 'B' && r.files[1].start === 0x4000 && r.files[1].length === 8 * 256 && r.checksumOk === true, `peek scl: файлов ${r.files.length}, «${r.files[0].name}» (${r.files[0].type}), второй ${r.files[1].start.toString(16)}/${r.files[1].length}, КС ${r.checksumOk}`);
  r = await pk('48.rom', ROM48());
  ok(r.kind === 'rom' && r.group === 'rom' && r.slot === '48' && r.size === ROM48().length, `peek rom: слот «${r.slot}», ${r.size} байт`);
  r = await pk('code.bin', new Uint8Array(300).fill(0x76));
  ok(r.kind === 'bin' && r.group === 'bin' && r.size === 300, `peek bin: группа ${r.group}, ${r.size} байт`);
  r = await pk('labels.sym', new TextEncoder().encode('START EQU $8000'));
  ok(r.kind === 'sym' && r.group === null, `peek sym: группа ${r.group} — мастеру нечего спрашивать`);
  r = await call({ type: 'machine', model: 'list' });
  const by = Object.fromEntries(r.models.map(x => [x.id, x]));
  ok(r.models.every(x => Array.isArray(x.missing) && Array.isArray(x.standIn) && typeof x.trdos === 'boolean'), `machine list: у каждой модели есть missing, standIn, trdos`);
  ok(by.s128.missing.length === 0 && by.s48.missing.length === 0 && by.s48.standIn.length === 1 && by.plus3.missing.length === 0 && by.plus3.standIn.length >= 2 && r.models.every(x => !x.trdos), `доступность ПЗУ: 128K цел, 48K — 48K BASIC из заменителя (${by.s48.standIn.join(', ')}), +3 целиком на заменителях (${by.plus3.standIn.join(', ')}), TR-DOS нет ни у кого`);
  // модель снимка — выбор мастера: 'auto' по файлу на один раз, id — модель пользователя (автовыбор выключается)
  dbg.pause();
  r = await call({ type: 'load', name: 'rainbow.sna', data: SNA48().buffer, model: 's48' });
  ok(r.switched === true && r.profile.id === 's48' && S.autoModel === false, `load с моделью s48: переключилась (${r.switched}), профиль ${r.profile.id}, автовыбор выключен`);
  r = await call({ type: 'load', name: 'rainbow.sna', data: SNA48().buffer, model: 'auto' });
  ok(r.switched === false && r.profile.id === 's48' && S.autoModel === false, `load «по файлу» 48K-снимка на 48K: без переключения, автовыбор остаётся выключенным`);
  r = await call({ type: 'load', name: 'zxtest.sna', data: SNA().buffer });
  ok(r.switched === false && r.profile.id === 's48', `128K-снимок без указания модели: машина осталась ${r.profile.id} — выбор пользователя не трогается`);
  r = await call({ type: 'load', name: 'zxtest.sna', data: SNA().buffer, model: 'auto' });
  ok(r.switched === true && r.profile.id === 's128', `тот же снимок «по файлу»: переключилась на ${r.profile.id}`);
  // лента: явное «только вставить» не грузит даже на свежей машине, явное «грузить» грузит и на несвежей
  dbg.pause();
  r = await call({ type: 'load', name: 'loadtest.tap', data: tapU8.slice().buffer, tapeLoad: false });
  ok(r.auto === undefined && r.tape && r.tape.playing === false && r.tape.blocks === 2 && r.tape.loadWhy === null, `load ленты «только вставить»: блоков ${r.tape.blocks}, не играет`);
  r = await call({ type: 'tape', op: 'eject' });
  r = await call({ type: 'load', name: 'loadtest.tap', data: tapU8.slice().buffer, tapeLoad: true });
  ok(r.auto === true && dbg.running === true && m.tape.playing === true, `load ленты «грузить»: авто (${r.auto}), машина идёт, лента играет`);
  dbg.pause();
  await call({ type: 'tape', op: 'eject' });
  // учёт загрузки: что машина прочитала с ленты и куда записала. Лента: программа «progtest» (LOAD ""CODE: RANDOMIZE USR 32768)
  // и код-блок «cblock» (8 байт на $8000: ld bc,123; ret). Заголовок первой программы читает редактор 128K своей рутиной —
  // имя всё равно берётся из описания ленты; вход USR ловится зондом. Число в строке — как в ПЗУ: набранный текст и следом
  // $0E + 5 байт; разделитель операторов «:» = $3A, конец строки — $0D
  {
    const D = t => [...t].map(c => c.charCodeAt(0)), crc = b => b.reduce((a, x) => a ^ x, 0);
    const tblk = (flag, d) => { const b = [flag, ...d]; return [b.length + 1 & 255, (b.length + 1) >> 8, ...b, crc(b)]; };
    const body = [0xEF, 0x22, 0x22, 0xAF, 0x3A, 0xF9, 0xC0, ...D('32768'), 0x0E, 0, 0, 0, 0x80, 0];   // LOAD ""CODE: RANDOMIZE USR 32768
    const prog = [0, 1, (body.length + 1) & 255, (body.length + 1) >> 8, ...body, 0x0D];
    const hname = n => [...n].map(c => c.charCodeAt(0)).concat(Array(10 - n.length).fill(32));
    const code = [1, 123, 0, 0xC9, 0, 0, 0, 0];
    const tape4 = new Uint8Array([...tblk(0, [0, ...hname('progtest'), prog.length & 255, prog.length >> 8, 1, 0, prog.length & 255, prog.length >> 8]), ...tblk(255, prog),
      ...tblk(0, [3, ...hname('cblock'), 8, 0, 0, 0x80, 0, 0]), ...tblk(255, code)]);
    const tail = async () => { dbg.pause(); await call({ type: 'runfor', frames: 60 }); const t = Date.now(); while (dbg.running && Date.now() - t < 3000) dbg.run(Infinity, 50); dbg.pause(); };   // после конца ленты — ещё 60 кадров: последний блок дописывается, USR работает, редактор отчитывается
    r = await call({ type: 'load', name: 'track.tap', data: tape4.slice().buffer, tapeLoad: false });
    ok(r.tapeInfo.loaded && typeof r.tapeInfo.loaded.data === 'object' && r.tapeInfo.loaded.headers.length === 0 && dbg.probes.length === 3, 'учёт ленты: зонды стоят (LD-BYTES, USR, конец блока), список пуст');
    await call({ type: 'reset' });
    const lrT = S.landRev;
    r = await call({ type: 'tape', op: 'load' });
    if (!HAS_REAL_ROM[128]) { skip('учёт ленты: нужно настоящее ПЗУ 128K (LOAD "" через редактор)'); dbg.pause(); await call({ type: 'tape', op: 'eject' }); }
    else {
      const f0 = m.cpu.frame; dbg.fast = true;
      while (m.tape.playing && m.cpu.frame - f0 < 6000) dbg.run(Infinity, 100);
      await tail();
      const L = S.tapeInfo.loaded, d = Object.values(L.data).sort((a, b) => a.start - b.start), cd = d.find(x => x.name === 'cblock');
      ok(!m.tape.playing && d.length === 2 && d[0].name === 'progtest' && d[0].typeCode === 0 && d[0].length === prog.length && d[0].page === 5 && d[0].start >= 0x5CB0 && d[0].start < 0x6000,
        `учёт ленты: программа «${d[0] && d[0].name}» → банк ${d[0] && d[0].page}:$${(d[0] && d[0].start || 0).toString(16)} (${d[0] && d[0].length} байт)`);
      ok(cd && cd.page === 2 && cd.start === 0x8000 && cd.length === 8 && cd.declared === 0x8000 && m.mem[2 * 16384] === 1 && m.mem[2 * 16384 + 3] === 0xC9,
        `учёт ленты: код «${cd && cd.name}» → банк ${cd && cd.page}:$${(cd && cd.start || 0).toString(16)}, ${cd && cd.length} байт`);
      ok(L.headers.join() === '0,2' && L.entries.length === 1 && L.entries[0].page === 2 && L.entries[0].addr === 0x8000 && L.entries[0].n === 1,
        `учёт ленты: заголовки ${L.headers.join(',')} · USR → ${L.entries.map(e => e.page + ':$' + e.addr.toString(16)).join(' ')}`);
      const se = last('state') && last('state').msg;           // v1.8.0: что загружено и точка старта — от ядра, в каждом state
      ok(S.loaded && S.loaded.kind === 'tape' && S.loaded.name === 'track.tap' && S.entry && S.entry.page === 2 && S.entry.addr === 0x8000 && (S.entry.why === 'tape' || S.entry.why === 'usr') && S.landRev > lrT
        && !!se && !!se.entry && se.entry.addr === 0x8000 && !!se.loaded && se.loaded.kind === 'tape',
        `точка старта: загружено «${S.loaded && S.loaded.name}» (${S.loaded && S.loaded.kind}), вход ${S.entry && (S.entry.page + ':$' + S.entry.addr.toString(16))} (${S.entry && S.entry.why})`);
      ok(m.map[m.cpu.pc >> 14] >= m.romBase && m.mem[5 * 16384 + 0x1C3A] === 0xFF, `учёт ленты: после USR программа закончилась — машина в редакторе без ошибки (ERR_NR $${m.mem[5 * 16384 + 0x1C3A].toString(16)})`);
      // вторая часть многочастной ленты: LOAD "" с выбранного блока (#4 «part2»: другой загрузчик и код на $9C40) — учёт начинается заново
      const body2 = [0xEF, 0x22, 0x22, 0xAF, 0x3A, 0xF9, 0xC0, ...D('40000'), 0x0E, 0, 0, 0x40, 0x9C, 0], prog2 = [0, 1, (body2.length + 1) & 255, (body2.length + 1) >> 8, ...body2, 0x0D];
      const tape6 = new Uint8Array([...tape4, ...tblk(0, [0, ...hname('part2'), prog2.length & 255, prog2.length >> 8, 1, 0, prog2.length & 255, prog2.length >> 8]), ...tblk(255, prog2),
        ...tblk(0, [3, ...hname('dblock2'), 8, 0, 0x40, 0x9C, 0, 0]), ...tblk(255, code)]);
      await call({ type: 'tape', op: 'eject' });
      await call({ type: 'load', name: 'track2.tap', data: tape6.slice().buffer, tapeLoad: false });
      const f2 = m.cpu.frame;
      r = await call({ type: 'tape', op: 'load', i: 4 });
      dbg.fast = true;
      while (m.tape.playing && m.cpu.frame - f2 < 6000) dbg.run(Infinity, 100);
      await tail();
      const L2 = S.tapeInfo.loaded;
      ok(!!r.tape && m.mem[2 * 16384 + 0x1C40] === 1 && m.mem[2 * 16384 + 0x1C43] === 0xC9 && Object.keys(L2.data).join() === '5,7' && L2.headers.join() === '4,6'
        && L2.entries.length === 1 && L2.entries[0].page === 2 && L2.entries[0].addr === 0x9C40 && L2.data[7].start === 0x9C40,
        `LOAD "" с блока #4: прочитаны ${Object.keys(L2.data).join(',')} (заголовки ${L2.headers.join(',')}), USR → ${L2.entries.map(e => e.page + ':$' + e.addr.toString(16)).join(' ')}`);
      await call({ type: 'tape', op: 'eject' });
      ok(dbg.probes.length === 0 && S.tapeInfo === null, 'учёт ленты: извлечение снимает зонды');
    }
  }
  r = await call({ type: 'load', name: 'zxtest.sna', data: SNA().buffer, sym: symText });
  dbg.bps.clear(); dbg.rebuildMasks();                                             // от прежних тестов остались брейкпоинты в памяти снимка
  const f0 = m.cpu.frame;
  r = await call({ type: 'runfor', frames: 25 });
  const t0 = Date.now();
  while (dbg.running && Date.now() - t0 < 3000) dbg.run(Infinity, 50);
  ok(!dbg.running && m.cpu.frame - f0 === 25 && dbg.reason === 'frame', `runfor 25: ${m.cpu.frame - f0} кадров, остановка «${dbg.reason}»`);
  await call({ type: 'machine', model: 's128' });
  r = await call({ type: 'load', name: 'zxtest.sna', data: SNA().buffer, sym: symText });
}
// v1.8.0: что записано в память и с чего программа начинается — знает только ядро (state.loaded, state.entry, landRev): после
// перезагрузки страницы машина пустая, а по экрану и регистрам этого не видно. Свежая машина — null; снимок — его PC; сброс память
// сохраняет — отметка остаётся; бинарник (UI пишет его порциями через poke и сообщает «loaded»); слот возвращает отметку на момент
// сохранения; сеанс (session save/restore) переносит машину, отметку и точку старта в другой worker с другой моделью; «новый сеанс» чистит ОЗУ
{
  r = await call({ type: 'session', op: 'new' });
  ok(r && r.cleared === true && S.loaded === null && S.entry === null && !m.mem.subarray(0, m.ramPages * PAGE).some(v => v) && m.tape === null && S.disk === null && dbg.reason === 'new',
    `новый сеанс: ОЗУ нулями (${m.ramPages} банков), загружено ${S.loaded}, лента ${m.tape === null ? '—' : 'есть'}, диск ${S.disk === null ? '—' : 'есть'}`);
  const st0 = last('state').msg;
  ok(!!st0 && st0.loaded === null && st0.entry === null && typeof st0.landRev === 'number', 'свежая машина: state.loaded и state.entry — null (память пуста)');
  r = await call({ type: 'load', name: 'zxtest.sna', data: SNA().buffer, sym: symText });
  const st = last('state').msg, lr = S.landRev;
  ok(S.loaded && S.loaded.kind === 'snap' && S.loaded.name === 'zxtest.sna' && S.entry && S.entry.page === 2 && S.entry.addr === 0x8000 && S.entry.why === 'pc' && lr >= 1
    && !!st && !!st.loaded && st.loaded.kind === 'snap' && !!st.entry && st.entry.addr === 0x8000 && st.landRev === lr,
    `снимок: загружено ${JSON.stringify(S.loaded)}, точка старта ${S.entry && (S.entry.page + ':$' + S.entry.addr.toString(16))} (${S.entry && S.entry.why}), landRev ${lr}; в state: ${!!(st && st.loaded)}/${!!(st && st.entry)}`);
  await call({ type: 'reset' });
  ok(S.loaded && S.loaded.kind === 'snap' && S.entry && S.entry.addr === 0x8000 && S.landRev === lr, 'сброс: память на месте — «загружено» и точка старта остаются');
  await call({ type: 'slots', op: 'save', i: 1 });                                 // слот снят, когда был загружен снимок
  r = await call({ type: 'loaded', kind: 'bin', name: 'code.bin', page: 3, addr: 0xC000 });
  ok(!!r && !!r.loaded && r.loaded.kind === 'bin' && S.loaded.name === 'code.bin' && S.entry && S.entry.page === 3 && S.entry.addr === 0xC000 && S.entry.why === 'bin' && S.landRev === lr + 1
    && !!last('state') && !!last('state').msg.loaded,
    `бинарник: загружено ${S.loaded && S.loaded.kind} «${S.loaded && S.loaded.name}», точка старта 3:$${(S.entry && S.entry.addr || 0).toString(16)} (${S.entry && S.entry.why})`);
  await call({ type: 'slots', op: 'load', i: 1 });
  ok(S.loaded && S.loaded.kind === 'snap' && S.loaded.name === 'zxtest.sna' && S.entry && S.entry.page === 2 && S.entry.addr === 0x8000 && S.landRev === lr + 2,
    `слот: «загружено» (${S.loaded && S.loaded.kind}) и точка старта ($${(S.entry && S.entry.addr || 0).toString(16)}) — как на момент сохранения`);
  // сеанс: снять состояние и восстановить в новом worker с другой моделью (снимок 128K, новый worker — 48K)
  const nSnaps = S.dbg.snaps.length;
  const w = await call({ type: 'session', op: 'save' });
  ok(!!w && w.v === 1 && w.profile === m.prof.id && !!w.loaded && w.loaded.kind === 'snap' && !!w.entry && w.entry.addr === 0x8000 && !!w.snap && w.snap.ram.length === m.ramPages * PAGE
    && w.snap.ram.buffer !== m.mem.buffer && S.dbg.snaps.length === nSnaps && w.tape === null && w.disk === null,
    `session save: профиль ${w.profile}, ОЗУ ${w.snap && w.snap.ram.length} байт (копия), загружено ${w.loaded && w.loaded.kind}, без записи в историю (${nSnaps} → ${S.dbg.snaps.length})`);
  const out2 = [], T2 = new Session(msg => out2.push(msg));
  let rid2 = 9000;
  const call2 = async (m2) => { out2.length = 0; await T2.dispatch({ rid: ++rid2, ...m2 }); const x = [...out2].reverse().find(y => y.type === 'id'); return x && ('result' in x ? x.result : x); };
  await call2({ type: 'init', roms: { 128: rom, 48: ROM48().buffer, trdos: TRDOS() ? TRDOS().buffer : undefined }, profile: 's48', autoModel: false });
  const wasProfile = T2.m.prof.id;
  T2.m.mem[5 * PAGE] ^= 0xFF;                                 // мусор в памяти нового worker'а — восстановление должно его затереть
  r = await call2({ type: 'session', op: 'restore', snap: w.snap, profile: w.profile, loaded: w.loaded, entry: w.entry, snapName: 'zxtest.sna' });
  const st2 = [...out2].reverse().find(y => y.type === 'state'), same = w.snap.ram.every((v, i) => v === T2.m.mem[i]);
  ok(!!r && r.restored === true && wasProfile !== w.profile && T2.m.prof.id === w.profile && T2.loaded && T2.loaded.kind === 'snap' && T2.entry && T2.entry.addr === 0x8000 && T2.landRev === 1
    && T2.dbg.reason === 'session' && !T2.dbg.running && same && w.snap.regs.pc === T2.m.cpu.pc && T2.loadedName === 'zxtest.sna' && !!st2 && !!st2.loaded && !!st2.entry && st2.entry.addr === 0x8000,
    `session restore: модель ${wasProfile} → ${T2.m.prof.id}, память совпадает (${same}), PC $${T2.m.cpu.pc.toString(16)}, загружено ${T2.loaded && T2.loaded.kind}, точка старта $${(T2.entry && T2.entry.addr || 0).toString(16)}, причина «${T2.dbg.reason}»`);
  // сеанс с лентой: восстановленная точка старта — уже найденная; пересчёт по ленте при сохранении сеанса не заменяет её текущим PC
  {
    const crc = b => b.reduce((a, x) => a ^ x, 0), tb = (flag, d) => { const b = [flag, ...d]; return [b.length + 1 & 255, (b.length + 1) >> 8, ...b, crc(b)]; };
    const nm = [...'p        '].map(c => c.charCodeAt(0)), prg = [0, 1, 2, 0, 0xF9, 0xC0, 0, 0x80, 0x0D];          // «RANDOMIZE USR 32768» без числа после USR — лента не играет
    const tp = new Uint8Array([...tb(0, [0, ...nm, prg.length & 255, prg.length >> 8, 1, 0, prg.length & 255, prg.length >> 8]), ...tb(255, prg)]);
    await call2({ type: 'load', name: 't.tap', data: tp.slice().buffer, tapeLoad: false, tapeLoaded: { data: { 1: { name: 'p', start: 0x5CB0, length: prg.length, page: 5 } }, headers: [0], entries: [{ page: 2, addr: 0x8042, n: 1 }] } });
    r = await call2({ type: 'session', op: 'restore', snap: w.snap, profile: w.profile, loaded: { kind: 'tape', name: 't.tap' }, entry: { page: 2, addr: 0x8042, why: 'usr' }, snapName: '' });
    const w2 = await call2({ type: 'session', op: 'save' });
    ok(!!w2 && !!w2.entry && w2.entry.addr === 0x8042 && w2.entry.why === 'usr' && T2.landRev === 2 && !!w2.tape && !!w2.tape.loaded && !!w2.tape.loaded.data[1] && w2.loaded.kind === 'tape',
      `сеанс с лентой: точка старта ${w2 && w2.entry && (w2.entry.page + ':$' + w2.entry.addr.toString(16))} (${w2 && w2.entry && w2.entry.why}) осталась как была, а не текущим PC $${T2.m.cpu.pc.toString(16)}; прочитанное с ленты — в записи`);
    await call2({ type: 'tape', op: 'eject' });
  }
  await call2({ type: 'bp', op: 'add', page: 2, addr: 0x8000 });
  r = await call2({ type: 'session', op: 'new' });
  ok(!!r && r.cleared === true && T2.loaded === null && T2.entry === null && T2.dbg.bps.size === 0 && T2.m.tape === null && T2.disk === null && T2.loadedName === ''
    && !T2.m.mem.subarray(0, T2.m.ramPages * PAGE).some(v => v) && T2.dbg.reason === 'new' && !T2.dbg.running,
    `новый сеанс (второй worker): ОЗУ чистое, загружено ${T2.loaded}, брейкпоинтов ${T2.dbg.bps.size}, причина «${T2.dbg.reason}»`);
}
// загрузка с дискеты: «загружено: диск», точка старта код-файла boot — его старт; с настоящим TR-DOS первая команда в ОЗУ — после
// его системных заглушек в $5C92/$5F10 (банк 5), они точкой старта не считаются
if (HAS_REAL_ROM[48] && HAS_TRDOS) {
  const out3 = [], T3 = new Session(msg => out3.push(msg)); let rid3 = 12000;
  const call3 = async (m3) => { out3.length = 0; await T3.dispatch({ rid: ++rid3, ...m3 }); const x = [...out3].reverse().find(y => y.type === 'id'); return x && ('result' in x ? x.result : x); };
  await call3({ type: 'init', roms: { 48: ROM48().buffer, 128: rom, trdos: TRDOS().buffer }, profile: 's48' });
  const D = t => [...t].map(c => c.charCodeAt(0)), ent = (name, type, p1, p2, nsec) => [...[...name.padEnd(8)].slice(0, 8)].map(c => c.charCodeAt(0)).concat(type, p1 & 255, p1 >> 8, p2 & 255, p2 >> 8, nsec);
  const sec = new Uint8Array(256); sec.set([0x3E, 0x02, 0xD3, 0xFE, 0x18, 0xFE]);             // ld a,2; out ($fe),a; jr $
  const scl = new Uint8Array([...D('SINCLAIR'), 1, ...ent('boot', 0x43, 0xC000, 6, 1), ...sec]);
  await call3({ type: 'load', name: 'boot.scl', data: scl.slice().buffer, boot: false });
  await call3({ type: 'disk', op: 'boot' });
  ok(T3.loaded && T3.loaded.kind === 'disk' && T3.loaded.name === 'boot.scl' && T3.entry && T3.entry.page === 0 && T3.entry.addr === 0xC000 && T3.entry.why === 'boot' && T3.landRev === 1,
    `загрузка с дискеты: загружено «${T3.loaded && T3.loaded.name}», точка старта ${T3.entry && (T3.entry.page + ':$' + T3.entry.addr.toString(16))} (${T3.entry && T3.entry.why})`);
  T3.dbg.pause();
} else skip('загрузка с дискеты: нужны настоящие 48.rom и trdos.rom');
// метки и листинг прежней программы не переходят на новую: снимок с .sym/.lst, затем снимок без них — в ядре остаются только
// встроенные (системные) метки, у функций новой программы нет имён от символов прежней
{
  r = await call({ type: 'load', name: 'zxtest.sna', data: SNA().buffer, sym: symText, lst: LST() });
  ok(S.dbg.symbols.list.some(s => s.name === 'BEAT') && S.dbg.symbols.haveLst && S.dbg.symbols.lst.length > 0 && r.symCount === S.dbg.symbols.list.length && r.lstLines === S.dbg.symbols.lst.length,
    `снимок с .sym/.lst: меток ${S.dbg.symbols.list.length}, строк листинга ${S.dbg.symbols.lst.length} (в ответе load: ${r.symCount} и ${r.lstLines})`);
  const nSys = S.dbg.symbols.list.filter(s => s.sys).length;
  r = await call({ type: 'load', name: 'rainbow.sna', data: SNA48().buffer });
  await call({ type: 'analyze', map: [8, 5, 2, 0] });
  const fa = (await call({ type: 'funcs', op: 'list' })).funcs;
  ok(!S.dbg.symbols.list.some(s => s.name === 'BEAT') && S.dbg.symbols.list.length === nSys && S.dbg.symbols.list.every(s => s.sys) && r.symCount === nSys && !S.dbg.symbols.haveLst && S.dbg.symbols.lst.length === 0 && S.dbg.symbols.lstFiles.length === 0 && fa.length > 0 && fa.every(f => !f.name),
    `снимок без .sym/.lst: меток ${S.dbg.symbols.list.length} (встроенных ${nSys}), меток прежней программы нет, листинг пуст, функций ${fa.length}, с именем ${fa.filter(f => f.name).length}`);
}
// неизвестное сообщение → ошибка
let threw = false;
try { await S.handle({ type: 'nope' }); } catch (e) { threw = true; }
ok(threw, 'неизвестное сообщение → исключение (worker шлёт error)');
console.log(`\n${n - fails}/${n}`);
process.exit(fails ? 1 : 0);
function hex(v) { return '$' + v.toString(16).padStart(4, '0'); }
