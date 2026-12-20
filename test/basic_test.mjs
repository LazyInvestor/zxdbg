// Листинг BASIC (js/basic.js): числа в 5-байтовой форме, токены, строки (заголовок, $0E после числа, REM, кавычки),
// строки с неверной длиной в заголовке, REM с текстом и с кодом,
// все виды переменных, блок ленты; с настоящим ПЗУ 48K — таблица токенов из ПЗУ и сверка с тем, что набирает
// и выполняет сам ZX Spectrum. Фикстуры — байты, снятые с настоящего ПЗУ (test/basic_test.mjs печатает их же).
import fs from 'node:fs';
import { TOKENS, decodeFloat, formatNum, lineText, listProgram, listVars, listBlock, basicAreas } from '../js/basic.js';
import { tapeFromTAP } from '../js/formats.js';
import { Spectrum } from '../js/machine.js';
import { HAS_REAL_ROM, REAL_ROM_PATH, ROM48, EXAMPLE, skip } from './lib/res.mjs';

let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const H = s => s.split(/\s+/).filter(Boolean).map(x => +('0x' + x));
const LINE = (num, body) => [num >> 8, num & 255, (body.length + 1) & 255, (body.length + 1) >> 8, ...body, 0x0D];
const N = v => [0x0E, 0, 0, v & 255, v >> 8, 0];    // целое после числа: $0E, экспонента $00, знак, мл., ст., $00

// ---- числа: формат ПЗУ (целое — знак, мл., ст.; плавающее — экспонента и мантисса с неявным старшим битом, знак — бит 7 первого байта)
{
  const f = (...b) => decodeFloat(b);
  ok(f(0, 0, 1, 0, 0) === 1 && f(0, 0, 0xFF, 0xFF, 0) === 65535 && f(0, 0xFF, 0xFD, 0xFF, 0) === -3 && f(0, 0, 0, 0, 0) === 0, `целые: 1, 65535, -3, 0 → ${[1, 65535, -3, 0].map((_, i) => [f(0, 0, 1, 0, 0), f(0, 0, 0xFF, 0xFF, 0), f(0, 0xFF, 0xFD, 0xFF, 0), f(0, 0, 0, 0, 0)][i]).join(' ')}`);
  ok(f(0x81, 0x40, 0, 0, 0) === 1.5 && f(0x7F, 0x7F, 0xFF, 0xFF, 0xFF) < 0.5 && f(0x7D, 0x4C, 0xCC, 0xCC, 0xCC) > 0.099 && f(0x98, 0x3C, 0x61, 0x4E, 0x30) > 12345677 && f(0x81, 0xC0, 0, 0, 0) === -1.5,
    `плавающие: 1.5, .5≈${f(0x7F, 0x7F, 0xFF, 0xFF, 0xFF)}, .1≈${f(0x7D, 0x4C, 0xCC, 0xCC, 0xCC)}, 12345678≈${f(0x98, 0x3C, 0x61, 0x4E, 0x30)}, -1.5 → ${f(0x81, 0xC0, 0, 0, 0)}`);
  ok(formatNum(1.5) === '1.5' && formatNum(f(0x7F, 0x7F, 0xFF, 0xFF, 0xFF)) === '0.5' && formatNum(f(0x7D, 0x4C, 0xCC, 0xCC, 0xCC)) === '0.1' && formatNum(f(0x98, 0x3C, 0x61, 0x4E, 0x30)) === '12345678' && formatNum(1e-7) === '0.0000001' && formatNum(-3) === '-3' && formatNum(65536) === '65536',
    `formatNum: ${[1.5, f(0x7F, 0x7F, 0xFF, 0xFF, 0xFF), f(0x7D, 0x4C, 0xCC, 0xCC, 0xCC), f(0x98, 0x3C, 0x61, 0x4E, 0x30), 1e-7, -3, 65536].map(formatNum).join(' | ')}`);
}

// ---- токены и текст строки
{
  ok(TOKENS.length === 91 && TOKENS[0] === 'RND' && TOKENS[0xF5 - 0xA5] === 'PRINT' && TOKENS[0xF1 - 0xA5] === 'LET' && TOKENS[90] === 'COPY', `таблица токенов: ${TOKENS.length} слов, $A5 = ${TOKENS[0]}, $F5 = ${TOKENS[0xF5 - 0xA5]}, $FF = ${TOKENS[90]}`);
  ok(lineText([0xF5, 0x20, 0x31, ...N(1)]) === 'PRINT 1' && lineText([0xF5, 0x20, 0x2E, 0x35, 0x0E, 0x7F, 0x7F, 0xFF, 0xFF, 0xFF]) === 'PRINT .5', `числа: «${lineText([0xF5, 0x20, 0x31, ...N(1)])}», «${lineText([0xF5, 0x20, 0x2E, 0x35, 0x0E, 0x7F, 0x7F, 0xFF, 0xFF, 0xFF])}»`);
  ok(lineText([0xEA, 0x20, 0x31, 0x32, 0x20, 0x22, 0x70, 0x22, 0x20, 0x33, 0x34]) === 'REM 12 "p" 34' && lineText([0xEA, 0x0E, 0x22, 0xEA, 0xF5]) === 'REM{0E}"{EA}{F5}', `REM — как есть: «${lineText([0xEA, 0x0E, 0x22, 0xEA, 0xF5])}»`);
  ok(lineText([0xF5, 0x20, 0x22, 0x61, 0x31, 0x22]) === 'PRINT "a1"' && lineText([0xF5, 0x20, 0x31, ...N(1), 0x2B, 0x32, ...N(2)]) === 'PRINT 1+2', `кавычки и два числа: «${lineText([0xF5, 0x20, 0x22, 0x61, 0x31, 0x22])}» / «${lineText([0xF5, 0x20, 0x31, ...N(1), 0x2B, 0x32, ...N(2)])}»`);
  ok(lineText([0xF1, 0x61, 0x3D, 0x33, 0x30, 0x30, 0x30, 0x30, 0x0E, 0, 0, 0x9C, 0x40]) === 'LET a=30000 {16540}' && lineText([0xF5, 0x0E, 0x91, 0x43, 0x50, 0, 0]) === 'PRINT 100000' && lineText([0xF5, 0x20, 0x31, 0x36, 0x37, 0x37, 0x37, 0x32, 0x31, 0x35, 0x0E, 0x98, 0x7F, 0xFF, 0xFF, 0x00]) === 'PRINT 16777215',
    `скрытое значение ≠ тексту: «${lineText([0xF1, 0x61, 0x3D, 0x33, 0x30, 0x30, 0x30, 0x30, 0x0E, 0, 0, 0x9C, 0x40])}»; скрытое = тексту: «${lineText([0xF5, 0x20, 0x31, 0x36, 0x37, 0x37, 0x37, 0x32, 0x31, 0x35, 0x0E, 0x98, 0x7F, 0xFF, 0xFF, 0x00])}»; без текста: «${lineText([0xF5, 0x0E, 0x91, 0x43, 0x50, 0, 0])}»`);
  ok(lineText([0xEF, 0x22, 0x22, 0xAF, 0x3A, 0xF9, 0xC0, 0x33, 0x32, 0x37, 0x36, 0x38, ...N(32768)]) === 'LOAD "" CODE:RANDOMIZE USR 32768' && lineText([0xD3, 0x32, 0x3A, 0xF3, 0x69]) === 'OPEN #2:NEXT i', `пробелы вокруг слов: «${lineText([0xEF, 0x22, 0x22, 0xAF, 0x3A, 0xF9, 0xC0, 0x33, 0x32, 0x37, 0x36, 0x38, ...N(32768)])}»`);
  ok(lineText([0xF5, 0x10, 0x02, 0x11, 0x00, 0x01, 0x22, 0x61, 0x22, 0x16, 0x0A, 0x05]) === 'PRINT {10 02}{11 00}{01}"a"{16 0A 05}' && lineText([0xF5, 0x91, 0x92]) === 'PRINT ▗▖', `управляющие коды с параметрами и блоки ПЗУ: «${lineText([0xF5, 0x10, 0x02, 0x11, 0x00, 0x01, 0x22, 0x61, 0x22, 0x16, 0x0A, 0x05])}»`);
}

// ---- (1.1.3) REM с текстом и с кодом; $0D внутри строки — разделитель; «защищённые» строки с длиной $FFFF (настоящие загрузчики TR-DOS)
{
  const t = lineText([0xEA, 0x3A, 0xEF, 0x22, 0x78, 0x22, 0xAF, 0x22, 0x39, 0x39, 0x39, 0x39, 0x22]);
  ok(t === 'REM:LOAD "x" CODE "9999"' && lineText([0xF9, 0xC0, ...H('31 35 36 31 39 0e 00 00 03 3d 00 3a ea 3a f7 22 74 22')]) === 'RANDOMIZE USR 15619:REM:RUN "t"',
    `REM: только печатные символы — слова раскрываются: «${t}», «${lineText([0xF9, 0xC0, ...H('31 35 36 31 39 0e 00 00 03 3d 00 3a ea 3a f7 22 74 22')])}»`);
  const c = lineText([0xEA, 0x3A, 0xF3, 0xAF, 0x21, 0x00, 0x40]);
  ok(c === 'REM:{F3}{AF}!{00}@', `REM с машинным кодом — как есть: «${c}»`);
  ok(lineText([0xF1, 0x61, 0x3D, 0x35, ...N(5), 0x0D, 0xF5, 0x61]) === 'LET a=5:PRINT a' && lineText([0xF5, 0x20, 0x31, ...N(1), 0x0D, 0xF3, 0x69]) === 'PRINT 1:NEXT i',
    `$0D внутри строки — разделитель: «${lineText([0xF1, 0x61, 0x3D, 0x35, ...N(5), 0x0D, 0xF5, 0x61])}», «${lineText([0xF5, 0x20, 0x31, ...N(1), 0x0D, 0xF3, 0x69])}»`);
  const P = H('00 01 ff ff fd 30 0e 00 00 a7 61 00 3a f9 c0 30 0e 00 00 53 5d 00 3a ea f3 af ed 4f 11 6a 5d 21 6a 5d 0d 80 b0 22 31 35 36 31 39');   // так начинается защищённый загрузчик демо: длина $FFFF, код после REM
  const L1 = listProgram(a => P[a], 0, P.length);
  ok(L1.length === 1 && L1[0].line === 1 && L1[0].cut === true && L1[0].declared === 65535 && L1[0].text === 'CLEAR 0 {24999}:RANDOMIZE USR 0 {23891}:REM{F3}{AF}{ED}O{11}j]!j]' && L1[0].len === 31,
    `длина $FFFF: строка до первого $0D (${L1.length} строк, len ${L1[0] && L1[0].len}): «${L1[0] && L1[0].text}»`);
  const B = H('00 00 c0 00 21 12 00 00 0a 0f 0b 06 28 0d 00 0a c0 00 f9 c0 31 35 36 31 39 0e 00 00 03 3d 00 0d 80');      // испорченные длины, строки настоящие
  const L2 = listProgram(a => B[a], 0, B.length);
  ok(L2.map(l => l.line + ' ' + l.text).join('|') === '0 !{12 00}{00}{0A}{0F}{0B}{06}(|10 RANDOMIZE USR 15619' && L2[1].cut === true && L2[1].len === 14,
    `длины не сходятся, строки настоящие: ${L2.map(l => l.line + ' [' + l.len + '] ' + l.text).join(' | ')}`);
  const G = H('3d 31 0e 00 00 01 00 00 cc 35 0e 00 00 05 00 00 0d 00 14 02 00 e2 0d');                            // PROG в середине строки: номер 15665 восстановлению не подлежит
  ok(listProgram(a => G[a], 0, G.length).length === 0, 'мусор с номером строки > 9999 и без $0D на месте не разбирается');
  const W = H('37 00 11 00 f9 c0 30 0e 00 00 48 5d 00 3a ea 20 74 65 73 74 0d 00 05 03 00 e2 0d 28 10 04 00 f5 31 0d');
  const L3 = listProgram(a => W[a], 0, W.length);
  ok(L3.map(l => l.line).join() === '14080,5', `первая строка может быть с любым номером, дальше — ≤ 9999: ${L3.map(l => l.line).join()}`);
  ok(listBlock(Uint8Array.from(P), 0).vars.length === 0, 'за восстановленной строкой — $80, переменных нет');
}

// ---- программа: заголовок [номер ст., мл.][длина мл., ст. — без заголовка]; конец — переменные, $80 или обрыв
const PROG = H('00 0a 13 00 eb 69 3d 31 0e 00 00 01 00 00 cc 35 0e 00 00 05 00 00 0d 00 14 02 00 e2 0d ' +   // FOR i=1 TO 5 / STOP: как записал тест в память перед запуском
  '00 05 0a 00 f5 20 31 0e 00 00 01 00 00 0d');                                                   // 5 PRINT 1
const VARS = H('61 81 40 00 00 00 53 02 00 61 62 6e 00 00 ff ff 00 6d 91 00 00 00 00 66 00 ff fd ff 00 7a 00 00 00 00 00 a2 69 e7 00 00 01 00 00 a1 b1 00 00 02 00 00 ' +
  '84 23 00 02 02 00 03 00 81 40 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ff fe ff 00 00 00 00 00 00 00 00 00 00 00 d4 06 00 01 03 00 20 78 20 ' +
  'c5 0b 00 02 02 00 03 00 61 20 20 20 20 20 b0 e9 7f 7f ff ff ff e9 00 00 01 00 00 00 00 05 00 00 00 00 01 00 00 0a 00 02 80');
// (переменные — то, что создало ПЗУ: a=1.5, s$="ab", n=65535, m=65536, f=-3, z=0, big=1, a1=2, d(2,3) с d(1,1)=1.5 и d(2,1)=-2, t$(3), e$(2,3), pi, счётчик i)
const mem = new Uint8Array(0x10000), rd = a => mem[a];
mem.set(PROG, 0x5CCB); mem.set(VARS, 0x5CCB + PROG.length);
const w = (a, v) => { mem[a] = v & 255; mem[a + 1] = v >> 8; };
w(0x5C53, 0x5CCB); w(0x5C4B, 0x5CCB + PROG.length); w(0x5C59, 0x5CCB + PROG.length + VARS.length);   // E-LINE — сразу за завершающим $80
{
  const A = basicAreas(rd), L = listProgram(rd, A.prog, A.progTo), V = listVars(rd, A.vars, A.varsTo);
  ok(A.prog === 0x5CCB && A.vars === 0x5CCB + PROG.length && L.map(l => l.text).join('|') === 'FOR i=1 TO 5|STOP|PRINT 1' && L[0].addr === 0x5CCB && L[1].addr === 0x5CCB + 23 && L[2].addr === 0x5CCB + 29 && L[2].len === 10,
    `строки (${L.length}): ${L.map(l => l.text).join(' | ')}`);
  ok(V.map(v => v.text).join('|') === 'a=1.5|s$="ab"|n=65535|m=65536|f=-3|z=0|big=1|a1=2|d(2,3)=1.5 0 0 -2 0 0|t$(3)=" x "|e$(2,3)="a  " "   "|pi=0.5|i=1 (limit=5, step=1, line=10, statement=1)' && V[12].kind === 'for' && V[8].kind === 'arr' && V[8].dims.join() === '2,3' && V[10].kind === 'sarr' && V[7].name === 'a1' && V[6].name === 'big',
    `переменные (${V.length}): ${V.map(v => v.text).join(' | ')}`);
  w(0x5C53, 0x5CCB + 6);                                                            // PROG указывает в середину строки — мусор не разбирается
  const B = basicAreas(rd);
  ok(listProgram(rd, B.prog, B.progTo).length === 0 && listVars(rd, 0x5D00, 0x5D00).length === 0, 'повреждённые указатели: пустой список без исключения');
}

// ---- блок ленты и BASIC-файл диска: данные блока — как область программы
{
  const T = tapeFromTAP(new Uint8Array(fs.readFileSync(EXAMPLE('rainbow/build/rainbow.tap'))));
  const r = listBlock(T.blocks[1].data, 0);
  ok(r.lines.length === 1 && r.lines[0].line === 1 && r.lines[0].text === 'LOAD "" CODE:RANDOMIZE USR 32768' && r.vars.length === 0, `лента «loader»: ${r.lines.map(l => l.line + ' ' + l.text).join('; ')}`);
  const arr = listBlock(new Uint8Array([...H('12 00 01 03 00'), ...N(1).slice(1), ...N(2).slice(1), ...N(3).slice(1)]), 1, 0x80 | 1);   // массив a(3) без байта имени
  ok(arr.vars.length === 1 && arr.vars[0].text === 'a(3)=1 2 3' && arr.lines.length === 0, `блок массива: ${arr.vars.map(v => v.text).join('; ')}`);
  const sarr = listBlock(new Uint8Array([...H('0b 00 02 02 00 03 00'), ...[...'ab xyz '].map(c => c.charCodeAt(0))]), 2, 0xC0 | 5);
  ok(sarr.vars[0].text === 'e$(2,3)="ab " "xyz"', `блок массива строк: ${sarr.vars[0].text}`);
}

// ---- настоящее ПЗУ 48K: таблица токенов по $0096 (первая буква обычная, у последней бит 7) и то, что набирает и выполняет ПЗУ
if (HAS_REAL_ROM[48]) {
  const rom = ROM48();
  const toks = [];
  for (let a = 0x96, s = ''; a < 0x4000 && toks.length < 100;) { const b = rom[a++]; s += String.fromCharCode(b & 0x7F); if (b & 0x80) { toks.push(s); s = ''; } }
  const diff = TOKENS.filter((t, i) => toks[i] !== t);
  ok(diff.length === 0 && toks[91] !== undefined && !/^[A-Z]+$/.test(toks[91]), `таблица ПЗУ $0096: расхождений ${diff.length} из ${TOKENS.length}${diff.length ? ' (' + diff.join(',') + ')' : ''}, после COPY — не токены`);

  const m = new Spectrum('s48', null); m.setRomImage('48', rom); m.reset(true); m.autoRender = false;
  const run = n => { for (let i = 0; i < n; i++) m.runFrame(); };
  const tap = (rows, hold = 4, gap = 9) => { for (const [r, b] of rows) m.keys[r] &= ~(1 << b) & 255; run(hold); for (const [r, b] of rows) m.keys[r] |= 1 << b; run(gap); };
  const K = { '1': [[3, 0]], '2': [[3, 1]], '3': [[3, 2]], '0': [[4, 0]], '5': [[3, 4]], '6': [[4, 4]], 'P': [[5, 0]], 'D': [[1, 2]], 'G': [[1, 4]], '4': [[3, 5]], '7': [[4, 3]], '8': [[4, 2]], '9': [[4, 1]], 'L': [[6, 1]], 'A': [[1, 0]], 'I': [[5, 2]], ' ': [[7, 0]], 'E': [[6, 0]],
    '.': [[7, 1], [7, 2]], '-': [[7, 1], [6, 3]], '=': [[7, 1], [6, 1]], ',': [[7, 1], [7, 3]], '(': [[7, 1], [4, 2]], ')': [[7, 1], [4, 1]] };
  const type = s => { for (const c of s) { tap(K[c.toUpperCase()]); run(6); } };
  const cmd = s => { type(s); tap(K.E, 4, 10); run(80); };
  const wr = (a, v) => { m.mem[m.map[a >> 14] * 16384 + (a & 0x3FFF)] = v; }, w16 = (a, v) => { wr(a, v); wr(a + 1, v >> 8); };
  run(120); tap(K.E);
  let a = 0x5CCB;
  for (const b of [...LINE(10, [0xEB, 0x69, 0x3D, 0x31, ...N(1), 0xCC, 0x35, ...N(5)]), ...LINE(20, [0xE2])]) wr(a++, b);   // FOR i=1 TO 5 / STOP — «TO» с клавиатуры не набрать
  w16(0x5C4B, a); w16(0x5C59, a + 1); wr(a, 0x80); wr(a + 1, 0x0D); wr(a + 2, 0x80);
  tap(K.E); run(20);
  cmd('5P 1'); cmd('1P 65535'); cmd('2P 77777'); cmd('LA=1.5'); cmd('Dd(2,3)'); cmd('Ld(2,1)=-2'); cmd('G 10');          // GO TO 10 → STOP на 20: счётчик цикла остаётся в переменных
  const rdm = x => m.cpu.bus.rd(x), A = basicAreas(rdm), L = listProgram(rdm, A.prog, A.progTo), V = listVars(rdm, A.vars, A.varsTo);
  ok(L.map(l => l.text).join('|') === 'PRINT 65535|PRINT 77777|PRINT 1|FOR i=1 TO 5|STOP' && L.map(l => l.line).join() === '1,2,5,10,20', `набрано на ПЗУ, программа: ${L.map(l => l.line + ' ' + l.text).join(' | ')}`);
  const numAt = (l, off) => decodeFloat(Array.from({ length: 5 }, (_, i) => rdm(l.addr + 4 + off + i)));
  ok(rdm(L[0].addr + 11) === 0x0E && numAt(L[0], 8) === 65535 && rdm(L[1].addr + 11) === 0x0E && numAt(L[1], 8) === 77777,
    `числа записал сам редактор 48K: $0E и 5 байтов → ${numAt(L[0], 8)}, ${numAt(L[1], 8)} (порядок байтов — как у ПЗУ)`);
  ok(V.map(v => v.text).join('|') === 'a=1.5|d(2,3)=0 0 0 -2 0 0|i=1 (limit=5, step=1, line=10, statement=1)', `создано ПЗУ, переменные: ${V.map(v => v.text).join(' | ')}`);
} else skip('настоящее 48.rom не найдено — таблица токенов ПЗУ и набор на клавиатуре не проверяются');

console.log(fails ? `basic: ${fails} FAIL` : 'basic: ok');
process.exit(fails ? 1 : 0);
