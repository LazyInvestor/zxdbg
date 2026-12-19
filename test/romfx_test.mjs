// Эффекты регистров рутин ПЗУ (js/romfx.js) и анализ регистров (js/funcs.js): взаимная рекурсия, хвостовые вызовы
// и падение на чужой вход, вход в середину чужой функции, литералы калькулятора после RST $28, обмен банков EXX,
// сохранение push/pop. С настоящим ПЗУ: таблица строится по подписи и сверяется с исполнением в эмуляторе
// (нагрузка регистров по одному). Без ПЗУ — таблицы, синтетика и ветка «нет совпадений».
import fs from 'node:fs';
import { Spectrum } from '../js/machine.js';
import { analyze } from '../js/analyze.js';
import { calcEnd, decode, text } from '../js/disasm.js';
import { Program } from '../js/funcs.js';
import { ROM48_FX, ROM128_FX, fxAtoms, atomPairs, romFxHint, romFxPages } from '../js/romfx.js';
import { ROM48_SIG, ROM128_SIG } from '../js/romlabels.js';
import { HAS_REAL_ROM, REAL_ROM_PATH, skip } from './lib/res.mjs';

let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const PAGE = 16384, B2 = 2 * PAGE;
const ATOMS = /^(a|f|b|c|d|e|h|l|ix|iy|i|r|a\*|f\*|b\*|c\*|d\*|e\*|h\*|l\*)$/;

// ---- таблицы
{
  const bad = [];
  for (const [name, T, SIG] of [['48', ROM48_FX, ROM48_SIG], ['ed', ROM128_FX, ROM128_SIG]]) {
    for (const [a, s] of Object.entries(T)) {
      const [i, o, k] = s.split('|').map(x => x ? x.split(' ') : []);
      if (+a >= 0x4000 || !SIG[a] || ![...i, ...o, ...k].every(x => ATOMS.test(x)) || o.some(x => k.includes(x))) bad.push(name + ':' + a);
    }
  }
  ok(bad.length === 0 && Object.keys(ROM48_FX).length > 120 && Object.keys(ROM128_FX).length > 50 && ROM48_FX[0x0D6B] && ROM48_FX[0x0010] && ROM48_FX[0x03F8],
    `таблицы: 48K ${Object.keys(ROM48_FX).length} рутин, редактор 128K ${Object.keys(ROM128_FX).length}; ошибки записи: ${bad.join(' ') || '-'}`);
  const fx = fxAtoms('a b*|d e|c');
  ok(fx.in.join() === "a,b'" && fx.out.join() === 'd,e' && fx.keep.join() === 'c' && fxAtoms('a b*|d e|c') === fx, `fxAtoms: ${JSON.stringify(fx)}`);
  ok(atomPairs(['l', 'b', 'h', 'a', 'ix']).join() === 'A,B,HL,IX', `atomPairs: ${atomPairs(['l', 'b', 'h', 'a', 'ix']).join(' ')}`);
  ok(romFxHint(fxAtoms(ROM48_FX[0x0D4D])) === 'IN A → MOD AF HL' && romFxHint(fxAtoms(ROM48_FX[0x2F8B])).includes('сохраняет') && romFxHint(fxAtoms(ROM48_FX[0x0010])).endsWith(', альтернативные'),
    `romFxHint: ${romFxHint(fxAtoms(ROM48_FX[0x0D4D]))} | ${romFxHint(fxAtoms(ROM48_FX[0x2F8B]))} | ${romFxHint(fxAtoms(ROM48_FX[0x0010]))}`);
}

// ---- страница ПЗУ → эффекты: только по подписи; синтетика/чужое ПЗУ — пусто
{
  const m = new Spectrum('s128', null);                                   // слоты заполнены нулями
  const none = romFxPages(m.prof, m.mem, m.romBase, [{ id: 'x', role: 'ed' }, { id: 'y', role: 'b48' }]);
  ok(none.size === 0, `чужое ПЗУ: эффектов нет (${none.size})`);
  if (HAS_REAL_ROM[48]) {
    const r48 = new Uint8Array(fs.readFileSync(REAL_ROM_PATH[48]));
    const a = new Spectrum('s48', null); a.setRomImage('48', r48);
    const p = romFxPages(a.prof, a.mem, a.romBase, a.romSrc), t = p.get(a.romBase);
    const cls = t && t[0x0D6B];
    const b = new Spectrum('s48', null); b.setRomImage('48', r48.slice()); b.mem[b.romBase * PAGE + 0x0D6B + 1] ^= 0xFF;   // подпорчен байт CLS
    const t2 = romFxPages(b.prof, b.mem, b.romBase, b.romSrc).get(b.romBase);
    ok(t && Object.keys(t).length === Object.keys(ROM48_FX).length && !p.has(a.romBase + 1) && cls && cls.out.includes('a') && !('0x0D6B' in t2 && t2[0x0D6B]) && Object.keys(t2).length === Object.keys(ROM48_FX).length - 1,
      `48K: ${t && Object.keys(t).length} эффектов, CLS = '${cls && [cls.in.join(' '), cls.out.join(' '), cls.keep.join(' ')].join('|')}'; испорченный байт → CLS нет (${t2 && Object.keys(t2).length})`);
  } else skip('настоящее 48.rom не найдено — карта эффектов ПЗУ не проверяется');
  if (HAS_REAL_ROM[128]) {
    const c = new Spectrum('s128', null); c.setRomImage('128', new Uint8Array(fs.readFileSync(REAL_ROM_PATH[128])));
    const p = romFxPages(c.prof, c.mem, c.romBase, c.romSrc);
    const n = [...p].map(([pg, t]) => `${pg}:${Object.keys(t).length}`).join(' ');
    ok(p.size === 2 && [...p][0][0] === c.romBase && [...p][1][0] === c.romBase + 1 && [...p][1][1][0x0D6B], `128.rom: страница → эффекты ${n} (редактор + 48K BASIC)`);
  } else skip('настоящее 128.rom не найдено — карта эффектов редактора не проверяется');
}

// ---- синтетические программы в банке 2: код с $8000, всё остальное — точки входа по вызовам
const mk = (bytes, env = {}) => {
  const m = new Spectrum('s48', null);
  m.mem.set(bytes, B2);
  const map = [m.romBase, 5, 2, 0];
  const A = analyze(m.mem, map, { seeds: [0x8000], romBase: m.romBase, forceCode: env.forceCode || [], calc28: env.calc28 });
  const prog = new Program({ mem: m.mem, romBase: m.romBase, ramPages: 8, map: () => map, label: () => null, fx: env.fx || null, calc28: env.calc28 instanceof Set ? env.calc28 : undefined });
  prog.setCode(2, A.code.subarray(4096, 6144));
  if (env.entries) prog.entrySeeds.set(2, new Set(env.entries.map(a => a & 0x3FFF)));
  const f = off => { const fn = prog.page(2).funcs.find(x => x.off === (off & 0x3FFF)); if (fn && !fn.regs) fn.regs = () => prog.regs(fn); return fn; };   // fn.regs() — эффекты
  return { m, A, prog, f };
};
// строка эффектов: in / mod / keep (множества, без порядка); MOD показывает и частичные пары — BC(B)
const reg = f => f.regs();
const R = f => { const r = reg(f); return (r.unknown ? '?' : '') + ['in', 'mod', 'keep'].map(k => k + ':' + [...r[k]].sort().join(',')).join(' '); };
const A = f => `in:${reg(f).altIn.join(',')} mod:${reg(f).altMod.join(',')}`;
const asm = bytes => { const m = new Spectrum('s48', null); m.mem.set(bytes, B2); const out = []; for (let i = 0; i < bytes.length;) { const d = decode(0x8000 + i, x => m.mem[(x & 0x3FFF) + B2]); out.push(text(d)); i += d.len; } return out; };
{
  // A ⇄ B: взаимная рекурсия — раньше обе «портят всё», теперь точные эффекты (A меняет A, B — B, и каждая видит другую)
  const { f } = mk([0xCD, 0x06, 0x80, 0x3E, 0x01, 0xC9, 0xCD, 0x00, 0x80, 0x06, 0x02, 0xC9]);   // A: call B; ld a,1; ret / B: call A; ld b,2; ret
  ok(R(f(0)) === 'in: mod:A,BC(B) keep:' && R(f(6)) === 'in: mod:A,BC(B) keep:', `взаимная рекурсия: A ${R(f(0))} | B ${R(f(6))}`);
}
{
  // хвостовой вызов и падение на вход другой функции: эффект той рутины — эффект этой
  const { f } = mk([0x06, 0x03, 0xC3, 0x06, 0x80, 0x76, 0x3C, 0xC9, 0xCD, 0x06, 0x80, 0x06, 0x05, 0x06, 0x07, 0xC3, 0x06, 0x80], { forceCode: [0x8008, 0x800D], entries: [0x800D] });   // foo: ld b,3; jp bar / halt / bar: inc a; ret / caller: call bar; ld b,5 / baz: ld b,7; jp bar
  ok(R(f(0)) === 'in:A mod:A,BC(B),F keep:' && R(f(13)) === 'in:A mod:A,BC(B),F keep:', `хвостовой вызов: foo ${R(f(0))} | baz ${R(f(13))}`);
  const g = mk([0x06, 0x03, 0x3C, 0xC9, 0xCD, 0x02, 0x80]);                                                // foo: ld b,3; bar: inc a; ret / caller: call bar
  ok(R(g.f(0)) === 'in:A mod:A,BC(B),F keep:', `падение на вход другой функции: foo ${R(g.f(0))}`);
}
{
  // вход в середину чужой функции — функция-«хвост» с этого адреса, а не «неизвестно»
  const { f, prog } = mk([0x28, 0x05, 0x3E, 0x05, 0xC9, 0x06, 0x09, 0x0C, 0xC9, 0xCD, 0x05, 0x80], { forceCode: [0x8009] });   // foo: jr z,mid; ld a,5; ret / bar: ld b,9; mid: inc c; ret / caller: call bar
  const part = f(7);
  ok(part && R(f(0)) === 'in:BC(C),F mod:A,BC(C),F keep:' && R(part) === 'in:BC(C) mod:BC(C),F keep:', `вход в середину: foo ${R(f(0))} | хвост ${part && R(part)}`);
}
{
  // литералы калькулятора после RST $28: данные до $38, после $22 — ещё 5 байт; дальше код разбирается верно
  ok(calcEnd(1, a => [0x22, 0x80, 0, 0, 0, 0, 0xA1, 0x38, 0x3E][a - 1]) === 9 && calcEnd(0, () => 1) === null, `calcEnd: $22+5, $A1, $38 → 9; без $38 → null`);
  const bytes = [0xEF, 0x22, 0x80, 0, 0, 0, 0, 0x01, 0x38, 0x3C, 0xC9];                           // rst $28; defb $22,80,0,0,0,0,$01,$38; inc a; ret
  const s = mk(bytes), c = mk(bytes, { calc28: new Set([2]) });
  const lit = x => x.A.data[0x8001 >> 3] >> 1 & 1 && x.A.data[0x8008 >> 3] >> 0 & 1, code9 = x => x.A.code[0x8009 >> 3] >> 1 & 1;
  ok(!lit(s) && !code9(s) && lit(c) && code9(c), `RST $28: без флага литералы — код; с флагом — данные (линейный разбор без знания о литералах: ${asm(bytes).join(' | ')})`);
  ok(c.f(0) && c.f(0).insns.length === 3 && s.f(0) && s.f(0).insns.length !== 3, `обход функции: с флагом 3 инструкции, без — ${s.f(0) && s.f(0).insns.length}`);
}
{
  // EXX / EX AF,AF': сбалансированный обмен не трогает основные регистры; возврат с обменянными банками — всё
  const x = mk([0xD9, 0x06, 0x01, 0x08, 0x3D, 0x08, 0xD9, 0xC9]);                                  // exx; ld b,1; ex af,af'; dec a; ex af,af'; exx; ret
  ok(R(x.f(0)) === 'in: mod: keep:' && A(x.f(0)) === "in:AF'(A') mod:AF',BC'(B')", `EXX сбалансирован: ${R(x.f(0))} (альтернативные: ${A(x.f(0))})`);
  const y = mk([0xD9, 0x3E, 0x02, 0xD9, 0xC9]);                                                    // exx; ld a,2; exx; ret — A банками не меняется
  ok(R(y.f(0)) === 'in: mod:A keep:' && A(y.f(0)) === 'in: mod:', `EXX: A не меняется банками — ${R(y.f(0))} (alt ${A(y.f(0))})`);
  const v = mk([0xD9, 0x06, 0x01, 0xD9, 0xC9]);                                                    // exx; ld b,1; exx; ret — изменение в альтернативном банке
  ok(R(v.f(0)) === 'in: mod: keep:' && A(v.f(0)) === "in: mod:BC'(B')", `EXX: изменение в альтернативном банке — ${R(v.f(0))} (alt ${A(v.f(0))})`);
  const z = mk([0xD9, 0x3E, 0x02, 0xC9]);                                                          // exx; ld a,2; ret — возврат с обменом
  ok(R(z.f(0)) === 'in:A,BC,DE,F,HL mod:A,BC,DE,F,HL keep:', `возврат с обменянными банками: ${R(z.f(0))}`);
}
{
  // сохранение push/pop: восстановленный регистр не выход; изменённый после pop — выход; прочитанный после pop — вход
  const p = mk([0xC5, 0x01, 0xFD, 0xFF, 0xED, 0x79, 0xC1, 0xC9]);                                  // push bc; ld bc,$fffd; out (c),a; pop bc; ret
  ok(R(p.f(0)) === 'in:A mod:BC keep:BC', `push/pop: ${R(p.f(0))}`);
  const q = mk([0xE5, 0xE1, 0x21, 0x05, 0x00, 0xC9]);                                              // push hl; pop hl; ld hl,5; ret
  ok(R(q.f(0)) === 'in: mod:HL keep:', `запись после pop: ${R(q.f(0))}`);
  const w = mk([0xC5, 0x06, 0x01, 0xCD, 0x09, 0x80, 0xC1, 0x79, 0xC9, 0xC9]);                     // push bc; ld b,1; call x; pop bc; ld a,c; ret / x: ret
  ok(R(w.f(0)) === 'in:BC(C) mod:A,BC keep:BC', `чтение после pop — вход: ${R(w.f(0))}`);
}
{
  // рутина ПЗУ из таблицы: точно, без анализа страницы ПЗУ; без таблицы та же рутина — оценка «все регистры»
  const bytes = [0xCD, 0x6B, 0x0D, 0x06, 0x02, 0xC9];                                              // call $0D6B; ld b,2; ret
  const t = mk(bytes), fx = mk(bytes, { fx: phys => (phys & 0x3FFF) === 0x0D6B ? { in: ['iy'], out: ['a', 'h', 'l'], keep: ['b', 'c'] } : null });
  ok(R(t.f(0)) === '?in:A,BC,DE,F,HL mod:A,BC,DE,F,HL keep:' && R(fx.f(0)) === 'in:IY mod:A,BC(B),HL keep:' && fx.prog.regsAt(8 * PAGE + 0x0D6B).exact === true,
    `таблица ПЗУ: без неё ${R(t.f(0))}; с ней ${R(fx.f(0))}`);
}

// ---- настоящее ПЗУ: таблица против исполнения (нагрузка регистров по одному)
if (HAS_REAL_ROM[48]) {
  const m = new Spectrum('s48', null);
  m.setRomImage('48', new Uint8Array(fs.readFileSync(REAL_ROM_PATH[48])));
  for (let i = 0; i < 200; i++) m.runFrame();
  const c = m.cpu, SENT = 1, ram0 = m.mem.slice(0, m.ramPages * PAGE), map0 = m.map.slice(), port0 = m.port7ffd;
  const phys = a => a < 0x4000 ? (m.map[0] << 14) | a : (m.map[a >> 14] << 14) | (a & 0x3FFF);
  const PAT = { a: 0x11, b: 0x22, c: 0x33, d: 0x44, e: 0x55, h: 0x66, l: 0x77, ix: 0x5E00, iy: 0x5C3A }, FLIP = { a: 0x5A, b: 0x5A, c: 0x5A, d: 0x5A, e: 0x5A, h: 0x5A, l: 0x5A, ix: 0x0303 };
  const run = (addr, flip) => {
    m.mem.set(ram0); m.map.set(map0); m.port7ffd = port0;
    for (const k in PAT) c[k] = PAT[k];
    if (flip) c[flip] = (c[flip] + FLIP[flip]) & 0xFF;
    c.i = 0; c.im = 1; c.iff1 = c.iff2 = 0; c.halted = false; c.t = 0; c.frame = 0; c.sp = 0x7F00;
    const push = v => { c.sp = (c.sp - 1) & 0xFFFF; m.mem[phys(c.sp)] = v >> 8; c.sp = (c.sp - 1) & 0xFFFF; m.mem[phys(c.sp)] = v & 0xFF; };
    push(SENT); c.pc = addr;
    for (let s = 0; s < 400000 && c.pc !== SENT; s++) c.step();
    if (c.pc !== SENT) return null;
    for (let a = 0x7E00; a < 0x7F00; a++) m.mem[phys(a)] = 0;                // стек и FRAMES — от времени, не от регистров
    for (let a = 0x5C78; a < 0x5C7A; a++) m.mem[phys(a)] = 0;
    let h = 0x811C9DC5; for (let i = 0; i < m.ramPages * PAGE; i += 3) { h ^= m.mem[i]; h = Math.imul(h, 16777619); }
    return { ok: true, hash: h, regs: Object.keys(PAT).map(k => c[k]) };
  };
  const table = romFxPages(m.prof, m.mem, m.romBase, m.romSrc).get(m.romBase);
  for (const [addr, name] of [[0x0D6B, 'CLS'], [0x196E, 'LINE-ADDR'], [0x0E9B, 'CL-ADDR'], [0x28E, 'KEY-SCAN']]) {
    const base = run(addr), fx = table[addr];
    if (!base) { ok(false, `${name}: не возвращается`); continue; }
    const out = new Set([...fx.out, ...fx.keep]), ins = new Set(fx.in), badOut = [], badIn = [];
    Object.keys(PAT).forEach((k, i) => { if (base.regs[i] !== PAT[k] && !out.has(k)) badOut.push(k); });
    for (const r of Object.keys(FLIP)) {
      const f = run(addr, r);
      if (f && (f.hash !== base.hash || base.regs.some((v, i) => v !== f.regs[i] && base.regs[i] !== Object.values(PAT)[i] && f.regs[i] !== Object.values(PAT)[i])) && !ins.has(r)) badIn.push(r);
    }
    ok(badOut.length === 0 && badIn.length === 0, `${name} против исполнения: ${badOut.length ? 'изменяет, а в таблице нет: ' + badOut.join(' ') : ''}${badIn.length ? ' вход, а в таблице нет: ' + badIn.join(' ') : ''}${!badOut.length && !badIn.length ? 'сходится' : ''} (${[fx.in.join(' '), fx.out.join(' '), fx.keep.join(' ')].join('|')})`);
  }
} else skip('настоящее 48.rom не найдено — сверка таблицы с исполнением пропущена');

console.log(fails ? `romfx: ${fails} FAIL` : 'romfx: ok');
process.exit(fails ? 1 : 0);
