// Форматы SkoolKit: разбор .skool и .ctl, запись .skool и .ctl, круговой шаг экспорт → импорт, очистка макросов в комментариях.
// С настоящим SkoolKit (skool2asm.py, skool2bin.py, skool2html.py, sna2skool.py в окружении) файлы проверяются им самим;
// без него эти проверки пропускаются. Скрипты запускаются из временного каталога, куда экспортируются файлы фикстуры.
//   node test/skool_test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Spectrum } from '../js/machine.js';
import { analyze } from '../js/analyze.js';
import { Annotations } from '../js/annotations.js';
import { Program } from '../js/funcs.js';
import { detectFormat, parsePOK } from '../js/formats.js';
import { PAGE } from '../js/consts.js';
import { parseSkool, parseCtl, skoolAnnotations, cleanComment, skoolLost, refToPok, skInt, buildBlocks, writeSkool, writeCtl, skoolInstr } from '../js/skool.js';
import { exportHtml } from '../js/htmlexport.js';
import { ROM128, SNA, sym, skip, fixture } from './lib/res.mjs';
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const PM = PAGE - 1;

// ручной пример в грамматике SkoolKit 10.1: заголовок секциями, @label, точка входа `*`, {…}, банки, $hex, подстановки
const SAMPLE = [
  '@start', '@org',
  "; THE 'DEMO' ROUTINE", ';', '; Draws the table.', '; .', '; Second paragraph.', ';',
  '; I:HL Points at the table', '; . and one byte past it', '; O:A The result', ';', '; Start comment here',
  '@label=DEMO', 'c49152 LD A,1           ; load one', ' 49154 CALL 49160       ; {This comment covers', ' 49157 ADD HL,BC        ; two instructions}',
  '; Mid-block comment', '*49158 LD B,(HL)', '@label=DEMO_LOOP', ' 49159 JR 49158', ' 49161 RET', '; End comment', '',
  '; Data table', '@label=TABLE', 'b49162 DEFB 1,2,3', ' 49165 DEFW 32768', '',
  '; Message', 't49167 DEFM "Hello"', ' 49172 DEFB 13', '',
  '@bank=3', 'c$C000 NOP', ' $C001 JP $C000',
  '@isub+begin', 'c49162 DEFB 9', '@isub-end', '@keep', '@equ=TABLE_SIZE=3', '@nowarn=49154', '',
].join('\n');
// память для декодера: LD A,1 / CALL $C060 / ADD HL,BC / LD B,(HL) / JR / RET / JP $C000
const PROG = [0x3E, 0x01, 0xCD, 0x60, 0xC0, 0x09, 0x46, 0x18, 0xF7, 0xC9, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xC3, 0x00, 0xC0];
const rd = a => a >= 0xC000 && a < 0xC000 + PROG.length ? PROG[a - 0xC000] : 0;
const MAP = [8, 5, 2, 0];

// разбор .skool
{
  const doc = parseSkool(SAMPLE);
  const e = doc.entries;
  ok(e.length === 4 && e.map(x => x.type).join('') === 'cbtc', `записей ${e.length}, типы ${e.map(x => x.type).join('')}`);
  const d = e[0];
  ok(d.label === 'DEMO' && d.title === "THE 'DEMO' ROUTINE" && d.desc.join('|') === 'Draws the table.|Second paragraph.', `заголовок: титул «${d.title}», абзацы ${d.desc.length}`);
  ok(d.regs.length === 2 && d.regs[0].join('/') === 'HL/Points at the table and one byte past it/I' && d.regs[1].join('/') === 'A/The result/O' && d.start.join() === 'Start comment here' && d.endComment.join() === 'End comment',
    `регистры: ${d.regs.map(r => r.join(':')).join('  ')}; стартовый комментарий «${d.start.join()}», конечный «${d.endComment.join()}»`);
  const L = d.lines;
  ok(L.length === 6 && L.map(l => l.addr).join() === '49152,49154,49157,49158,49159,49161' && L.every(l => l.kind === 'code'), `строк инструкции ${L.length}`);
  ok(L[0].comment.join() === 'load one' && L[1].comment.join() === 'This comment covers two instructions' && !L[2].comment.length && !L[3].comment.length && L[3].mid.join() === 'Mid-block comment' && !L[5].comment.length,
    `комментарии: строка, {…} на две инструкции, середина блока → «${L[3].mid.join()}», после последней — в конец записи`);
  ok(d.endComment.join() === 'End comment' && L[3].entry === true && L[3].label === null && L[4].label === 'DEMO_LOOP' && L[4].entry === false && L.map(l => l.text).join(' | ') === 'LD A,1 | CALL 49160 | ADD HL,BC | LD B,(HL) | JR 49158 | RET',
    `точка входа * на ${L[3].addr}, метка DEMO_LOOP на ${L[4].addr}; текст: ${L[4].text}`);
  ok(e[1].type === 'b' && e[1].label === 'TABLE' && e[1].lines.map(l => l.kind).join() === 'data,data' && e[2].type === 't' && e[2].lines[0].text === 'DEFM "Hello"', `данные: b ${e[1].lines.length} строки, t ${e[2].lines.length}`);
  ok(e[3].bank === 3 && e[3].lines.map(l => l.addr.toString(16)).join() === 'c000,c001' && e[3].lines[1].text === 'JP $C000' && e[2].bank === null, `банк 3 у последней записи, адреса $hex: ${e[3].lines.map(l => l.addr.toString(16)).join()}`);
  ok(doc.equs.length === 1 && doc.equs[0].join('=') === 'TABLE_SIZE=3' && skoolLost(doc) === '' && doc.warnings.length === 0, `@equ: ${doc.equs.map(x => x.join('=')).join()} ; пропущено существенного: «${skoolLost(doc)}»`);
  ok(skInt('$0D6B') === 0x0D6B && skInt('49152') === 49152 && skInt('%101') === 5 && skInt('"A"') === 65 && Number.isNaN(skInt('x')), 'skInt: десятичное, $hex, %bin, "c"');
}
// модель → аннотации: адреса → физические по карте, $C000 — текущий @bank или окно 3
{
  const doc0 = parseSkool(SAMPLE);
  const doc0End = () => doc0.entries[0].endComment.join() === 'End comment';
  const A = skoolAnnotations(doc0, { map: MAP, rd });
  const lbl = Object.fromEntries(A.labels.map(([p, n]) => [n, p]));
  ok(lbl.DEMO === 0 && lbl.DEMO_LOOP === 7 && lbl.TABLE === 10, `метки: DEMO→${lbl.DEMO}, DEMO_LOOP→${lbl.DEMO_LOOP}, TABLE→${lbl.TABLE} (банк 0)`);
  ok(A.functions.length === 1 && A.functions[0].phys === 0 && A.functions[0].name === 'DEMO' && A.functions[0].source === 'skool' && A.functions[0].summary === 'Draws the table.\nSecond paragraph.' && A.functions[0].inputs.HL === 'Points at the table and one byte past it' && A.functions[0].outputs.A === 'The result' && A.functions[0].accepted,
    `описание процедуры: ${A.functions[0]?.title} / IN ${Object.keys(A.functions[0]?.inputs || {})} / OUT ${Object.keys(A.functions[0]?.outputs || {})}`);
  ok(A.comments.map(c => c.join('=')).join(';') === '0=load one — Start comment here;2=This comment covers two instructions;6=Mid-block comment;10=Data table', `комментарии: ${A.comments.map(c => c.join('=')).join(';')}`);
  ok(A.comments.every(c => !/End comment/.test(c[1])) && doc0End(), 'конечный комментарий записи не попадает в комментарии адресов');
  ok(A.code.join() === '0,6,7,9,49152', `точки входа кода: ${A.code.join()} (начало, *, метка, после JR; банк 3)`);
  ok(A.data.length === 11 && A.data[0] === 10 && A.data[10] === 20 && A.data.every((x, i) => x === 10 + i), `данных байт ${A.data.length}: ${A.data[0]}..${A.data[A.data.length - 1]}`);
  ok(A.stats.entries === 4 && A.stats.code === 2 && A.stats.data === 2 && A.stats.titles === 1 && A.code[A.code.length - 1] === 3 * PAGE, `статистика: записей ${A.stats.entries}, код ${A.stats.code}, данные ${A.stats.data}; код банка 3 → phys ${A.code[A.code.length - 1]}`);
  const B = skoolAnnotations(parseSkool('@bank=5\nc49152 NOP\n'), { map: MAP, rd });
  ok(B.code.join() === String(5 * PAGE) && B.labels.length === 0, `@bank=5: адрес $C000 → банк 5 (phys ${B.code[0]})`);
}
// очистка макросов и сущностей SkoolKit
{
  const cl = (t, ctx) => cleanComment(t, ctx);
  ok(cl('#REGa=#PEEK #REGhl') === 'A=PEEK HL' && cl('#REGhl=#N(48384,4,,1)($),#REGix') === 'HL=$BD00,IX', `#REG/#PEEK: «${cl('#REGa=#PEEK #REGhl')}», «${cl('#REGhl=#N(48384,4,,1)($),#REGix')}»`);
  ok(cl('#N(189,2,,1)($) и #N(189,2,,1)()') === '$BD и BD', `#N: «${cl('#N(189,2,,1)($) и #N(189,2,,1)()')}»`);
  ok(cl('Jump to #R49152 or #R$0D6B', { label: a => a === 49152 ? 'DEMO' : null }) === 'Jump to DEMO or $0D6B' && cl('#R32768', {}) === '$8000', `#R: «${cl('Jump to #R49152 or #R$0D6B', { label: a => a === 49152 ? 'DEMO' : null })}»`);
  ok(cl('#UDG(32768) и #FONT(5C00) и #CHR(65)', { ch: () => 'A' }) === '[графика] и [графика] и \'A\'', `графика и #CHR: «${cl('#UDG(32768) и #FONT(5C00) и #CHR(65)', { ch: () => 'A' })}»`);
  ok(cl('&amp; &lt;b&gt; *it* `c` #VERSION #SYSVAR(5C78)') === '& <b> it c 5C78', `сущности и разметка: «${cl('&amp; &lt;b&gt; *it* `c` #VERSION #SYSVAR(5C78)')}»`);
  ok(cl('#UDG(32768,"a)b") tail', {}) === '[графика] tail' && cl('') === '' && cl('#CALL(#R32768)') === '', `скобки в кавычках, пусто, неизвестный макрос: «${cl('#UDG(32768,"a)b") tail', {})}»`);
}
// разбор .ctl (в стиле skool2ctl): блоки, субблоки, D/R/N, метки, L-циклы, банк
{
  const CTL = ['; comments', 'c 49152 Demo routine', 'D 49152 Draws the table.', ': 49152 Second paragraph.', 'R 49152 I:HL Points at the table', 'R 49152 O:A The result', 'N 49158 Mid-block comment',
    'C 49152,2', 'C 49154,3 comment on call', 'b 49162 Data table', 'B 49162,5', 't 49167 Message', 'T 49167,5', 'u 49172 Unused', 'B 49172,1', '@ 49152 label=DEMO', '@ 49159 label=DEMO_LOOP'].join('\n');
  const doc = parseCtl(CTL, { rd });
  const e = doc.entries;
  ok(e.length === 4 && e.map(x => x.type).join('') === 'cbtu' && e.map(x => x.addr).join() === '49152,49162,49167,49172' && e[0].end === 49162 && e[3].end === null, `блоки: ${e.map(x => x.type + '@' + x.addr).join(' ')}`);
  ok(e[0].label === 'DEMO' && e[0].title === 'Demo routine' && e[0].desc.join('|') === 'Draws the table.|Second paragraph.' && e[0].regs.map(r => r.join(':')).join(' ') === 'HL:Points at the table:I A:The result:O' && e[0].start.length === 0,
    `титул «${e[0].title}», абзацы ${e[0].desc.length}, регистры: ${e[0].regs.map(r => r.join(':')).join(' ')}`);
  const L = e[0].lines;
  ok(L.length === 6 && L.map(l => l.addr + '+' + l.len).join() === '49152+2,49154+3,49157+1,49158+1,49159+2,49161+1', `инструкции (длины из C и декодера): ${L.map(l => l.addr + '+' + l.len).join()}`);
  ok(L[1].comment.join() === 'comment on call' && L[3].mid.join() === 'Mid-block comment' && L[4].label === 'DEMO_LOOP' && L[4].entry === false && L[0].entry === true, `комментарии C и N, метка DEMO_LOOP на ${L[4].addr}`);
  ok(e[1].lines.length === 1 && e[1].lines[0].len === 5 && e[1].lines[0].kind === 'data' && e[1].title === 'Data table' && e[2].lines[0].len === 5 && e[3].lines[0].len === 1, `данные: b ${e[1].lines[0].len} байт, t ${e[2].lines[0].len}, u ${e[3].lines[0].len}`);
  const A = skoolAnnotations(doc, { map: MAP, rd });
  ok(A.labels.map(l => l.join('=')).join() === '0=DEMO,7=DEMO_LOOP' && A.data.length === 11 && A.code.join() === '0,2,7', `аннотации из ctl: ${A.labels.map(l => l.join('=')).join()}, данных ${A.data.length}, код ${A.code.join()}`);
  ok(A.functions[0].summary === 'Draws the table.\nSecond paragraph.' && A.functions[0].inputs.HL === 'Points at the table' && A.comments.some(c => c[0] === 2 && c[1] === 'comment on call') && A.comments.some(c => c[0] === 6 && c[1] === 'Mid-block comment'), 'описание, регистры и комментарии из ctl');
  const loop = parseCtl('c 40000\nB 40000,4\nL 40000,8,3\n', { rd: () => 0 });
  ok(loop.entries[0].lines.filter(l => l.kind === 'data').map(l => l.addr).join() === '40000,40008,40016', `цикл L: данные на ${loop.entries[0].lines.filter(l => l.kind === 'data').map(l => l.addr).join()}`);
  const bank = parseCtl('@ 49152 bank=3\nc 49152\n', { rd });
  ok(bank.entries[0].bank === 3 && skoolAnnotations(bank, { map: MAP, rd }).code[0] === 3 * PAGE, '@ addr bank=3: блок в банке 3');
  ok(skoolLost(parseSkool('@defb=49162:9,9\nc49152 NOP\n')) === '@defb: 1', `счётчик потерянного: «${skoolLost(parseSkool('@defb=49162:9,9\nc49152 NOP\n'))}»`);
}
// .ref → POK
{
  const pok = refToPok('[Config]\nGameDir=rom\n[Poke:1:Lives]\n40000,0\n>40001,300\n[Poke:2:Time]\n&5,40002\n!50000,1\n40010,1,2\n[Game]\n');
  const r = parsePOK(pok);
  ok(r.pokes.map(p => p.addr + '=' + p.val).join(' ') === '40000=0 40001=44 40002=1 40002=5 40010=1 40011=2', `ref → POK: ${r.pokes.map(p => p.addr + '=' + p.val).join(' ')} (> — двухбайтовое, & — наоборот, ! — пропуск)`);
  ok(refToPok('[Game]\nRelease=1\n') === '', 'ref без поков → пусто');
}
// распознавание
{
  const enc = s => new TextEncoder().encode(s);
  ok(detectFormat('', enc(SAMPLE)) === 'skool' && detectFormat('', enc(' 32769 LD SP,49104\n 32772 IM 2\n')) === 'skool' && detectFormat('', enc('*$0296 IN A,(C)\n')) === 'skool', 'detectFormat: skool (десятичный, продолжение, $hex, *)');
  ok(detectFormat('', enc('c 49152 Do stuff\nb 49162 Data\n')) === 'ctl' && detectFormat('', enc('@ 32768 label=LOOP\n')) === 'ctl' && detectFormat('game.ctl', enc('whatever')) === 'ctl', 'detectFormat: ctl');
  ok(detectFormat('', enc('[Config]\nGameDir=rom\n')) === 'ref' && detectFormat('x.skool', null) === 'skool' && detectFormat('x.ref', enc('abc')) === 'ref', 'detectFormat: ref и по расширению');
  ok(detectFormat('', enc('FOO: EQU 0x1234\n')) === 'sym' && detectFormat('', enc('1  0000 3E 01     ld a,1\n2  0002 C9        ret\n')) === 'lst', 'detectFormat: sym и lst не спутались с skool');
}
// изображение инструкции в записи SkoolKit
{
  const { decode } = await import('../js/disasm.js');
  const at = (bytes, o) => skoolInstr(decode(0x8000, x => bytes[x - 0x8000]), o);
  ok(at([0x21, 0x00, 0xC0]) === 'LD HL,49152' && at([0x18, 0xFE]) === 'JR 32768' && at([0x10, 0x05]) === 'DJNZ 32775' && at([0xF7]) === 'RST 48' && at([0xCB, 0x7F]) === 'BIT 7,A'
    && at([0xDD, 0xCB, 0x01, 0xC6]) === 'SET 0,(IX+1)' && at([0xDD, 0x7E, 0xFF]) === 'LD A,(IX-1)' && at([0xE9]) === 'JP (HL)' && at([0x08]) === "EX AF,AF'" && at([0xE3]) === 'EX (SP),HL' && at([0xD3, 0xFE]) === 'OUT (254),A',
    `skoolInstr: ${at([0xDD, 0xCB, 0x01, 0xC6])}, ${at([0xDD, 0x7E, 0xFF])}, ${at([0x08])}, ${at([0xD3, 0xFE])}`);
  ok(at([0x21, 0x00, 0xC0], { hex: true }) === 'LD HL,$C000' && at([0x3E, 0x05], { hex: true }) === 'LD A,$05' && at([0xFF], { hex: true }) === 'RST $38', 'skoolInstr с hex');
  ok(at([0xED, 0x4C]) === null && at([0xED, 0x64]) === null && at([0xDD, 0x64]) === null && at([0xCB, 0x30]) === 'SLL B', `недокументированные: ED 4C → ${at([0xED, 0x4C])}, DD 64 (IXH) → ${at([0xDD, 0x64])}, SLL → «${at([0xCB, 0x30])}»`);
  ok(at([0xDD, 0xCB, 0x01, 0x00]) === 'RLC (IX+1),B' && at([0xDD, 0xCB, 0x01, 0x46]) === 'BIT 0,(IX+1)', `RLC (IX+d),B → «${at([0xDD, 0xCB, 0x01, 0x00])}», BIT 0,(IX+1) → ${at([0xDD, 0xCB, 0x01, 0x46])}`);
}
// ==========================================================================================
// экспорт фикстуры zxtest: записи → .skool/.ctl → разбор обратно; настоящий SkoolKit
// ==========================================================================================
const A = sym();
const m = new Spectrum('s128', ROM128());
m.loadSNA(SNA());
const c = m.cpu;
const exec = new Uint8Array(8 * PAGE / 8);
for (let f = 0; f < 600; f++) { const fr = c.frame; do { const ph = m.phys(c.pc); exec[ph >> 3] |= 1 << (ph & 7); c.step(); } while (c.frame === fr); }
const map = Array.from(m.map);
const r23 = analyze(m.mem, map, { seeds: [c.pc], executed: exec, romBase: 8 });
const pageCode = new Map(), pageData = new Map();
for (let p = 0; p < 8; p++) {
  if (p === 2) { pageCode.set(p, r23.code.subarray(2 * 2048, 3 * 2048)); pageData.set(p, r23.data.subarray(2 * 2048, 3 * 2048)); }
  else if (p === 5) { pageCode.set(p, r23.code.subarray(1 * 2048, 2 * 2048)); pageData.set(p, r23.data.subarray(1 * 2048, 2 * 2048)); }
  else {
    const r = p === map[3] ? r23 : analyze(m.mem, [8, 5, 2, p], { seeds: [c.pc], executed: exec, romBase: 8 });
    pageCode.set(p, r.code.subarray(3 * 2048, 4 * 2048)); pageData.set(p, r.data.subarray(3 * 2048, 4 * 2048));
  }
}
const ann = new Annotations();
const beatPh = 2 * PAGE + (A.BEAT & 0x3FFF);
ann.setLabel(beatPh, 'beat.routine'); ann.setComment(beatPh, 'обновление каждый кадр');
ann.setFunction(beatPh, { name: 'beat.routine', source: 'ai', title: 'frame tick', summary: 'Считает кадры и рисует.', model: 'test' });
const label = (p, off) => ann.labels.get(p * PAGE + off) || null;
const prog = new Program({ mem: m.mem, romBase: 8, ramPages: 8, map: () => map, label });
for (const p of [5, 2, 3, 0, 1, 4, 6, 7]) prog.setCode(p, pageCode.get(p));
const ctx = { name: 'zxtest.sna', mem: m.mem, romBase: 8, ramPages: 8, pageCode, pageData, label, comment: ph => ann.comments.get(ph) || null, fnInfo: ph => ann.fnInfo(ph), vars: ann.vars, userData: ann.data,
  romLabel: a => a === 0x0D6B ? 'CLS-LOWER' : null,
  allLabels: () => [...ann.labels], userLabelsIn: p => [...ann.labels].filter(([ph]) => ph >> 14 === p).map(([ph]) => ph & 0x3FFF),
  fnEntriesIn: p => { const pg = prog.page(p); return pg.funcs.map(f => f.off); } };
const blocks = buildBlocks(ctx, prog, {});
const skool = writeSkool(blocks, {});
// HTML-дизасемблирование того же списка записей: автономный файл, ссылки внутри файла ведут на существующие id, всё экранировано
{
  const xPh = 2 * PAGE + (A.MAIN & 0x3FFF);
  ann.setComment(xPh, '<b>жирно</b> & "кавычки"');
  const bl = buildBlocks(ctx, prog, {});
  const r = exportHtml(bl, { name: 'zxtest', mem: m.mem, romPage: 8, date: new Date(2026, 11, 20), version: 'test' });
  const h = r.html, ids = new Set([...h.matchAll(/ id="([^"]+)"/g)].map(x => x[1])), hrefs = [...h.matchAll(/href="#([^"]+)"/g)].map(x => x[1]);
  ok(h.startsWith('<!doctype html>\n<html lang="ru">') && /<title>Дизасемблирование: zxtest<\/title>/.test(h) && h.includes('2026-12-20') && h.trimEnd().endsWith('</html>'), 'HTML: документ целиком, титул, дата');
  ok(r.stats.pages === new Set(bl.map(b => b.page)).size && r.stats.blocks === bl.length && r.stats.lines === bl.reduce((n, b) => n + b.lines.length, 0) && h.includes('zxdbg test'), `HTML: статистика ${JSON.stringify(r.stats)}`);
  ok(h.includes('frame tick') && h.includes('Считает кадры и рисует.') && h.includes('beat_routine') && /IN: /.test(h) && /OUT: /.test(h) && /Вызывает: <a href="#/.test(h) && /Вызывают: <a href="#/.test(h), 'HTML: титул, описание, регистры, «вызывает/вызывают» со ссылками');
  ok(hrefs.length > 10 && hrefs.every(x => ids.has(x)) && /<span class="m">call<\/span> <a href="#l[0-9a-f]+">/.test(h) && /<td class="b">cd c3 80<\/td><td class="c"><span class="m">call<\/span> <a href="#l80c3">/.test(h), `HTML: ссылок ${hrefs.length}, все цели существуют; CALL — ссылкой`);
  ok(h.includes('&lt;b&gt;жирно&lt;/b&gt; &amp; &quot;кавычки&quot;') && !h.includes('<b>жирно') && h.split('<script').length === 2 && h.split('</script>').length === 2, 'HTML: комментарии экранированы, один встроенный скрипт');
  const dl = exportHtml(bl, { name: 'x"y', mem: m.mem, romPage: 8 });
  ok(dl.html.includes('<title>Дизасемблирование: x&quot;y</title>'), 'HTML: имя файла экранировано');
}
{
  const pages = [...new Set(blocks.map(b => b.page))];
  ok(blocks.length > 10 && pages.join() === '5,2,0,1,3,4' && blocks.filter(b => b.type === 'c').length > 5 && blocks.every(b => b.lines.length), `записей ${blocks.length}, страницы ${pages.join()}, кода ${blocks.filter(b => b.type === 'c').length}`);
  // каждый байт каждой страницы покрыт ровно один раз, адреса внутри записи растут
  let cover = true;
  for (const p of pages) { let n = 0; for (const b of blocks.filter(x => x.page === p)) for (const l of b.lines) n += l.len; if (n !== PAGE) cover = false; }
  ok(cover, 'каждый банк покрыт записями целиком, без дыр и наложений');
  ok(blocks.filter(b => b.type === 'c').every(b => b.lines[0].addr === b.addr && b.label) && blocks.every(b => b.lines.every((l, i, L) => !i || l.addr > L[i - 1].addr)), 'у записи кода есть имя, адреса строк растут');
  ok(/@label=beat_routine$/m.test(skool) && /^; frame tick$/m.test(skool) && /^; Считает кадры и рисует\.$/m.test(skool) && /^; O:/m.test(skool) && /обновление каждый кадр/.test(skool), 'метка (санитизирована), титул, описание, регистры и комментарий — в файле');
  ok(skool.startsWith('@start\n@org\n') && /^@bank=\d\n@org$/m.test(skool) && skool.split('\n').every(l => !l || /^[;@*cbgistuw ]/.test(l)), '@start/@org, @bank+@org; посторонних строк нет');
  { // вызов ПЗУ — именем рутины через @equ (санитизированным)
    const mem = new Uint8Array(8 * PAGE);
    mem.set([0xCD, 0x6B, 0x0D, 0xC3, 0x00, 0xC0], 0);
    const bm = new Uint8Array(2048); bm[0] = 0x3F;
    const one = buildBlocks({ mem, ramPages: 8, pageCode: new Map([[0, bm]]), romLabel: a => a === 0x0D6B ? 'CLS-LOWER' : null }, { page: () => ({ owner: new Map(), byEntry: new Map() }) }, { pages: [0, 6] });
    ok(one.length === 2 && one[0].equs && one[0].equs[0].join('=') === '3435=CLS_LOWER' && /^c49152 CALL 3435$/m.test(writeSkool(one)) && /^@equ=CLS_LOWER=3435$/m.test(writeSkool(one)), `@equ: ${one[0].equs?.map(x => x.join('=')).join()} → ${/^c49152 .*$/m.exec(writeSkool(one))?.[0]}`);
  }
  ok(skool.split('\n').filter(l => /^[ *][0-9$]/.test(l)).every(l => /^.[0-9$]{4,5} /.test(l)), 'адрес — ровно 4–5 символов в колонках 1–5');
  // круговой шаг: экспорт → импорт = те же метки, комментарии и карта кода
  const doc = parseSkool(skool);
  const imp = skoolAnnotations(doc, { map, rd: la => m.mem[(map[la >> 14] << 14) | (la & PM)] });
  ok(doc.entries.length === blocks.length && doc.warnings.length === 0, `обратно: записей ${doc.entries.length}, предупреждений ${doc.warnings.length}`);
  ok(imp.labels.some(l => l[0] === beatPh && l[1] === 'beat_routine') && imp.comments.some(l => l[0] === beatPh && l[1] === 'обновление каждый кадр') && imp.functions.some(f => f.phys === beatPh && f.title === 'frame tick' && f.summary === 'Считает кадры и рисует.'),
    'обратно: метка, комментарий и описание процедуры совпали');
  const codeSet = new Set(imp.code), dataOK = imp.data.every(ph => !(pageCode.get(ph >> 14)[(ph & PM) >> 3] >> (ph & 7) & 1));
  ok(codeSet.has(beatPh) && dataOK && imp.stats.entries === blocks.length, `обратно: точек входа кода ${imp.code.length}, данных ${imp.data.length} (все вне кода)`);
  ok(blocks.filter(b => b.type === 'c').every(b => codeSet.has(((b.page << 14) | (b.addr & 0x3FFF)))), 'начало каждой записи кода — точка входа при импорте');
}
{
  const ctl = writeCtl(blocks, { bank: map[3] });
  ok(/^@ 16384 start\n@ 16384 org\n/.test(ctl) && /^c 32768$/m.test(ctl) && /^R 32768 O:BC$/m.test(ctl) && /^C \d+,\d+ обновление каждый кадр$/m.test(ctl) && !/^@ \d+ bank=/m.test(ctl) && ctl.split('\n').every(l => !l || /^[@bcstu ] /.test(l) || /^[DRBCSTWC] /.test(l)),
    `ctl: ${ctl.split('\n').length} строк, текущее окно 64K (банк ${map[3]})`);
  const doc = parseCtl(ctl, { rd: la => m.mem[(map[la >> 14] << 14) | (la & PM)] });
  const mine = blocks.filter(b => b.bank === null || b.bank === map[3]);
  ok(doc.entries.length === mine.length && doc.entries.every((e, i) => e.type === mine[i].type && e.addr === mine[i].addr) && doc.entries.some(e => e.title === 'frame tick'), `ctl обратно: записей ${doc.entries.length} из ${mine.length}, типы и адреса совпали`);
}
// настоящий SkoolKit: каждая страница отдельно собирается бит-в-бит; skool2asm и skool2html принимают весь файл; sna2skool применяет ctl
let SK = null, SKPY = 'python3';                        // папка скриптов и интерпретатор, в котором есть skoolkit
{
  // скрипты SkoolKit лежат в <префикс Python>/bin (для user-site — ~/Library/Python/X.Y/bin) либо рядом с интерпретатором
  for (const py of ['python3', '/usr/bin/python3', '/opt/homebrew/bin/python3', 'python3.9', 'python']) {
    const r = spawnSync(py, ['-c', 'import skoolkit, sys, os; print(os.path.dirname(skoolkit.__file__)); print(sys.executable)'], { encoding: 'utf8' });
    if (r.status !== 0) continue;
    const [pkg, exe] = r.stdout.trim().split('\n');
    for (const d of [path.resolve(pkg, '..', '..', '..', '..', 'bin'), path.join(path.dirname(exe), 'Scripts'), path.dirname(exe)]) if (fs.existsSync(path.join(d, 'skool2asm.py'))) { SK = d; break; }
    if (SK) { SKPY = py; break; }
  }
}
if (!SK) skip('настоящий SkoolKit не найден (python3 -m "import skoolkit")');
else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zxdbg-skool-'));
  const run = (tool, args) => spawnSync(SKPY, [path.join(SK, tool), ...args], { encoding: 'utf8', cwd: dir, maxBuffer: 64 << 20 });
  let bad = 0, err = '';
  for (const p of [0, 1, 2, 3, 4, 5]) {
    fs.writeFileSync(path.join(dir, 'p.skool'), writeSkool(buildBlocks(ctx, prog, { pages: [p] }), {}));
    const r = run('skool2bin.py', ['-B', 'p.skool', 'p.bin']);
    if (r.status !== 0) { err = String(r.stderr).slice(0, 300); bad++; continue; }
    const b = fs.readFileSync(path.join(dir, 'p.bin'));
    const fixed = p === 5 || p === 2, off = fixed ? 0 : p * PAGE;           // страницы 5 и 2 — своим окном ($4000/$8000), остальные — банк в 128K-файле
    if (b.length !== (fixed ? 16384 : 131072)) { bad++; err ||= `страница ${p}: размер ${b.length}`; continue; }
    for (let i = 0; i < PAGE; i++) if (b[off + i] !== m.mem[p * PAGE + i]) { bad++; break; }
  }
  ok(bad === 0, `skool2bin.py: 6 страниц собраны и совпали бит-в-бит${err ? ' — ' + err : ''}`);
  fs.writeFileSync(path.join(dir, 'all.skool'), skool);
  const asm = run('skool2asm.py', ['all.skool']);
  ok(asm.status === 0 && /ORG 16384/.test(asm.stdout) && asm.stdout.length > 5000 && !/ERROR|Traceback/i.test(asm.stderr), `skool2asm.py: ${asm.stdout.split('\n').length} строк ассемблера${/WARNING/.test(asm.stderr) ? ', предупреждения: ' + asm.stderr.trim().split('\n').filter(l => /WARNING/.test(l)).length : ''}`);
  const html = run('skool2html.py', ['all.skool']);
  ok(html.status === 0 && fs.existsSync(path.join(dir, 'all', 'index.html')) && fs.existsSync(path.join(dir, 'all', 'maps', 'routines.html')), `skool2html.py: index.html ${fs.existsSync(path.join(dir, 'all', 'index.html')) ? 'есть' : 'НЕТ'}${html.status ? ' — ' + String(html.stderr).slice(0, 200) : ''}`);
  fs.writeFileSync(path.join(dir, 'zxtest.ctl'), writeCtl(blocks, { bank: 3 }));
  const fromCtl = run('sna2skool.py', ['-p', '3', '-c', 'zxtest.ctl', fixture('zxtest.sna')]);
  ok(fromCtl.status === 0 && /; Routine at 32768/.test(fromCtl.stdout) && /^u16384 DEFB/m.test(fromCtl.stdout) && /; O:BC/.test(fromCtl.stdout), `sna2skool.py с нашим ctl: ${fromCtl.stdout.split('\n').length} строк${fromCtl.status ? ' — ' + String(fromCtl.stderr).slice(0, 200) : ''}`);
  const gen = run('sna2skool.py', ['-C', fixture('zxtest.sna')]);
  if (gen.status === 0) {
    const d = parseSkool(gen.stdout);
    const n = gen.stdout.split('\n').filter(l => /^.[0-9]/.test(l)).length;              // строки инструкций: тип/пробел/* и адрес
    ok(d.entries.length === 1 && d.entries[0].lines.length === n && d.warnings.length === 0 && d.skipped.start === 1 && d.skipped.org === 1, `файл sna2skool: записей ${d.entries.length}, строк ${d.entries[0].lines.length} из ${n}, без предупреждений`);
  } else skip('sna2skool.py без ctl');
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(fails ? `skool: ${fails} FAIL` : 'skool: ok');
process.exit(fails ? 1 : 0);
