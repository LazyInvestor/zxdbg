// Символы sjasmplus на тестовой фикстуре: .sym, .lst, привязка строк листинга и меток к банкам по памяти.
// Регрессы: банк строки с нулями или одним байтом (ds, db 0) определялся по первому попавшемуся банку,
// метка с комментарием в той же строке не получала банк.
import { Symbols, parseLst } from '../js/symbols.js';
import { Spectrum } from '../js/machine.js';
import { PAGE } from '../js/consts.js';
import { ROM128, SNA, SYM, LST, sym } from './lib/res.mjs';
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const A = sym();
const m = new Spectrum('s128', ROM128());
m.loadSNA(SNA());
const S = new Symbols();
const nSym = S.loadSym(SYM());
ok(nSym >= 30, `sym: ${nSym} меток`);
for (const n of ['START', 'MAIN', 'mix8', 'FRAME_WAIT', 'FAR_CALL', 'SETBANK3', 'AY_REG', 'BEAT', 'IM2HANDLER', 'B0_TITLE', 'B3_NOISE', 'VECTORS', 'framectr', 'tick', 'curbank3']) {
  const s = S.resolve(n);
  ok(!!s && s.value === A[n], `${n} = $${s ? s.value.toString(16) : '?'} (ожидалось $${A[n].toString(16)})`);
}
ok(S.resolve('KSTATE')?.value === 0x5C00 && S.resolve('KSTATE').sys, 'системные переменные: KSTATE = $5C00');
const nLst = S.loadLst(LST(), m.mem);
ok(nLst > 2000, `lst: ${nLst} строк`);
const withBytes = S.lst.filter(l => l.bytes.length);
const noPage = withBytes.filter(l => l.page < 0);
ok(withBytes.length > 2000 && noPage.length === 0, `строк с байтами ${withBytes.length}, без банка ${noPage.length}`);
const hist = {}; for (const l of withBytes) hist[l.page] = (hist[l.page] || 0) + 1;
ok([0, 1, 2, 3, 4].every(p => hist[p] > 0) && [5, 6, 7].every(p => !hist[p]), `строки по банкам ${JSON.stringify(hist)} (код и таблицы в банках 0-4)`);
const want = { START: [2], mix8: [2], BEAT: [2], IM2HANDLER: [2], VECTORS: [2], framectr: [2], LINE_TAB: [2], BYTES_TAB: [2], B0_TITLE: [0], B1_TAB: [1], B3_NOISE: [3], B4_TAB: [4] };
for (const [n, pg] of Object.entries(want)) { const s = S.resolve(n); ok(!!s && !!s.pages && s.pages.join() === pg.join(), `банк метки ${n}: ${s && s.pages}`); }
ok(S.label(2, A.BEAT) === 'BEAT' && S.label(0, 0xC000) === 'B0_TITLE' && S.label(3, 0xC000) === 'B3_NOISE' && S.label(1, 0xC000) === 'B1_TAB' && S.label(4, 0xC000) === 'B4_TAB', 'label(): BEAT в банке 2; по $C000 в банках 0/1/3/4 — четыре разных метки');
ok(S.resolve('STACK').pages === null && S.resolve('ATTRS').pages[0] === 5, 'константы: STACK без банка, ATTRS — банк 5 (окно $4000)');
// строка листинга по физическому адресу: файл, номер строки, байты
const l = S.srcAt.get(2 * PAGE + (A.mix8 & 0x3FFF));
ok(!!l && l.file === 'zxtest.asm' && l.bytes[0] === 0x01 && /ld bc, \$0800/.test(l.text) && l.page === 2, `srcAt(mix8): ${l && l.file}:${l && l.line} «${l && l.text.trim().slice(0, 30)}»`);
ok(S.lstFiles.join() === 'zxtest.asm' && S.haveLst, `файлы листинга: ${S.lstFiles.join()}`);
// строки, чьи байты совпали с памятью в текущей карте [rom, 5, 2, 3]
const ml = [...S.matchedLines([8, 5, 2, 3], m.mem)];
ok(ml.length > 600 && ml.some(([a, x]) => a === A.mix8 && x.bytes.length === 3), `matchedLines: ${ml.length} строк карты`);
// после правки памяти строка перестаёт совпадать
const ph = m.phys(0x80E3), save = m.mem[ph];
m.mem[ph] ^= 0xFF;
ok(![...S.matchedLines([8, 5, 2, 3], m.mem)].some(([a]) => a === A.mix8), 'изменённый байт: строка mix8 больше не совпадает с памятью');
m.mem[ph] = save;
// v1.0.2: разворот макро/DUP помечен «>» в начале колонки текста (sjasmplus) — macro = true, маркер не попадает в текст
{ const L = parseLst('196   9000 00 40       >        dw $4000\n1970+ 9002 20 40                ld a,1\n10    8000 3E 01                ld a,1\n');
  ok(L.length === 3 && L[0].macro === true && L[0].text === '        dw $4000' && L[0].bytes.join() === '0,64' && L[1].macro === true && L[1].text === '         ld a,1' && L[2].macro === false, `parseLst: маркер макро «>»: ${JSON.stringify(L.map(l => [l.macro, l.text]))}`); }
// имя процедуры ПЗУ → страница и адрес (строки «перейти»); индекс пересобирается при смене страниц
{
  const R = new Symbols();
  R.setRomPages(new Map([[8, { 0x0D6B: 'CLS', 0x0D4D: 'CLS-LOWER' }], [11, { 0x3D2F: 'PAD' }]]));
  const a = R.romFind('cls'), b = R.romFind('CLS-lower'), c = R.romFind('pad');
  ok(a && a.page === 8 && a.addr === 0x0D6B && b && b.addr === 0x0D4D && c && c.page === 11 && c.addr === 0x3D2F && R.romFind('нет-такой') === undefined,
    `имя процедуры ПЗУ: CLS → ${a && a.page}:${a && a.addr.toString(16)}, CLS-lower → ${b && b.addr.toString(16)}, pad → ${c && c.page}:${c && c.addr.toString(16)}`);
  R.setRomPages(new Map());
  ok(R.romFind('cls') === undefined, 'страницы ПЗУ сменились — старых имён больше нет');
}
console.log(fails ? `symbols: ${fails} FAIL` : 'symbols: ok');
process.exit(fails ? 1 : 0);
