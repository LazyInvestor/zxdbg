// Ядро Z80: точечные регрессии, которых нет в тест-векторах Fuse (fuse_tests.mjs):
// IM 2 — перенос адреса вектора через границу страницы ($BDFF → $BE00), произвольное значение шины,
// запрет прерывания при DI, приём после EI (со следующей инструкции), выход из HALT по прерыванию.
import { Z80 } from '../js/z80.js';
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const mem = new Uint8Array(65536);
const mk = (im2vec) => {
  mem.fill(0);
  const z = new Z80(null);
  z.bus = { rd: a => mem[a], wr: (a, v) => { mem[a] = v; }, in: () => 0xFF, out: () => {}, im2vec };
  z.sp = 0xFF00; z.pc = 0x8000;
  return z;
};
// IM 2: I = $BD, шина $FF → вектор из $BDFF (младший) и $BE00 (старший); по $BD00 лежит «ловушка»
{
  const z = mk();
  mem[0xBD00] = 0x11; mem[0xBDFF] = 0x80; mem[0xBE00] = 0xBE;         // обработчик $BE80, а не $1180
  mem[0x8000] = 0x00;                                                  // nop
  z.i = 0xBD; z.im = 2; z.iff1 = 1; z.iff2 = 1;
  z.step();
  ok(z.pc === 0xBE80 && z.t === 19, `IM 2, вектор на границе страницы: PC=${z.pc.toString(16)} t=${z.t} (ожидалось be80, 19)`);
  ok(z.sp === 0xFEFE && mem[0xFEFE] === 0x00 && mem[0xFEFF] === 0x80 && z.iff1 === 0 && z.iff2 === 0, `возврат $8000 в стеке, IFF1=${z.iff1} IFF2=${z.iff2}`);
}
// обычная таблица 257 × $BE: обработчик $BEBE
{
  const z = mk();
  mem.fill(0xBE, 0xBE00, 0xBF01);
  mem[0x8000] = 0x00;
  z.i = 0xBE; z.im = 2; z.iff1 = 1;
  z.step();
  ok(z.pc === 0xBEBE && z.t === 19, `IM 2, таблица 257 байт: PC=${z.pc.toString(16)}`);
}
// значение шины задаёт машина (не только $FF): вектор по I<<8 | bus
{
  const z = mk(() => 0x34);
  mem[0xBD34] = 0x00; mem[0xBD35] = 0x90;
  mem[0x8000] = 0x00;
  z.i = 0xBD; z.im = 2; z.iff1 = 1;
  z.step();
  ok(z.pc === 0x9000, `IM 2, шина $34: PC=${z.pc.toString(16)} (ожидалось 9000)`);
}
// DI: прерывание не принимается; после EI — со следующей инструкции
{
  const z = mk();
  mem[0x8000] = 0xFB;                                                  // ei
  mem[0x8001] = 0x00;                                                  // nop
  mem[0x0038] = 0xC9;                                                  // IM 1: ret
  z.im = 1; z.iff1 = 0;
  z.step();
  ok(z.pc === 0x8001 && z.iff1 === 1 && z.t === 4, `ei: PC=${z.pc.toString(16)} IFF1=${z.iff1}`);
  z.step();
  ok(z.pc === 0x8002 && z.t === 8, `nop сразу после ei выполняется до прерывания: PC=${z.pc.toString(16)} t=${z.t}`);
  z.step();
  ok(z.pc === 0x0038 && z.t === 21, `затем прерывание принято: PC=${z.pc.toString(16)} t=${z.t} (ожидалось 0038, 21)`);
  z.step();                                                            // ret
  ok(z.pc === 0x8002 && z.sp === 0xFF00, `ret из обработчика вернулся на $${z.pc.toString(16)}`);
}
// HALT: прерывание выходит на инструкцию после halt
{
  const z = mk();
  mem[0x8000] = 0x76;                                                  // halt
  mem[0x8001] = 0x3E; mem[0x8002] = 0x2A;                              // ld a,$2a
  mem[0x0038] = 0xC9;
  z.im = 1; z.iff1 = 1; z.t = 100;                                     // вне окна прерывания: halt выполняется
  z.step();
  ok(z.halted && z.pc === 0x8000, `halt выполнен: PC=${z.pc.toString(16)}`);
  z.t = 0;                                                             // начало кадра: INT активен
  z.step();
  ok(!z.halted && z.pc === 0x0038 && z.t === 13 && mem[0xFEFF] === 0x80 && mem[0xFEFE] === 0x01, `выход из halt: PC=${z.pc.toString(16)} t=${z.t}, в стеке адрес инструкции после halt`);
  z.step();                                                            // ret → $8001
  ok(z.pc === 0x8001, `ret вернул на $${z.pc.toString(16)} (halt + 1)`);
  z.step();
  ok(z.a === 0x2A && z.pc === 0x8003, `выполнилась инструкция после halt: A=$${z.a.toString(16)}`);
}
// прерывание, ожидающее до halt: halt не выполняется, возврат — на сам halt (как на настоящем Z80)
{
  const z = mk();
  mem[0x8000] = 0x76; mem[0x0038] = 0xC9;
  z.im = 1; z.iff1 = 1;
  z.step();
  ok(!z.halted && z.pc === 0x0038 && mem[0xFEFF] === 0x80 && mem[0xFEFE] === 0x00, `INT до halt: в стеке адрес самого halt ($${(mem[0xFEFF] << 8 | mem[0xFEFE]).toString(16)})`);
}
// HALT при DI не выходит
{
  const z = mk();
  mem[0x8000] = 0x76;
  z.iff1 = 0;
  z.step(); z.step();
  ok(z.halted && z.pc === 0x8000 && z.t === 8, `halt при DI держит PC=${z.pc.toString(16)} (t=${z.t})`);
}
// стек на границе $FFFF → $0000
{
  const z = mk();
  mem[0x8000] = 0xE1; z.pc = 0x8000; z.sp = 0xFFFF; mem[0xFFFF] = 0x21; mem[0x0000] = 0x43;   // pop hl через границу
  z.step();
  ok((z.h << 8 | z.l) === 0x4321 && z.sp === 1, `pop hl через границу памяти: HL=${(z.h << 8 | z.l).toString(16)} sp=${z.sp}`);
}
// v1.0.2: контеншн по Fuse — смещение JR cc без перехода и повторный цикл HALT контендятся, как выборка опкода;
// NMI увеличивает R и сбрасывает Q; чтение портов AY возвращает значение регистра
{
  const { Spectrum } = await import('../js/machine.js');
  const m = new Spectrum('s128', null);
  const put = (a, ...b) => m.mem.set(b, 5 * 16384 + (a & 0x3FFF));
  const at = (pc, t) => { m.cpu.reset(true); m.cpu.pc = pc; m.cpu.t = t; m.cpu.frame = 10; m.cpu.iff1 = 0; m.cpu.iff2 = 0; m.cpu.f = 0x01; m.cpu.halted = false; m.cpu.hang = false; };
  put(0x4000, 0x30, 0x00); at(0x4000, 14335); m.cpu.step();
  ok(m.cpu.t - 14335 === 10, `jr nc без перехода в контендированной памяти: ${m.cpu.t - 14335}T (fuse: 10)`);
  m.mem.set([0x30, 0x00], 8 * 16384); at(0x0000, 14335); m.cpu.step();
  ok(m.cpu.t - 14335 === 7, `jr nc без перехода в ПЗУ: ${m.cpu.t - 14335}T (7)`);
  put(0x4000, 0x76); at(0x4000, 14336); m.cpu.step(); const t1 = m.cpu.t; m.cpu.step();
  ok(t1 - 14336 === 10 && m.cpu.t - t1 === 8, `halt в контендированной памяти: ${t1 - 14336}T, повтор ${m.cpu.t - t1}T (fuse: 4+6, 4+4)`);
  at(0x0000, 0); m.cpu.r = 1; m.cpu.q = 1; m.cpu.nmi();
  ok(m.cpu.r === 2 && m.cpu.q === 0 && m.cpu.pc === 0x66 && m.cpu.t === 11, `nmi: R=${m.cpu.r} Q=${m.cpu.q} PC=${m.cpu.pc.toString(16)} t=${m.cpu.t}`);
  m.ay.regs[7] = 0x3F; m.ay.regs[1] = 0x42; m.ay.sel = 7;
  ok(m.cpu.bus.in(0xFFFD) === 0x3F, `128K: IN #FFFD = ${m.cpu.bus.in(0xFFFD).toString(16)} (значение регистра 7, не номер)`);
  const m3 = new Spectrum('plus3', null); m3.ay.regs[1] = 0x42; m3.ay.sel = 1;
  ok(m3.cpu.bus.in(0xFFFD) === 0x42 && m3.cpu.bus.in(0xBFFD) === 0x42, `+3: IN #FFFD/#BFFD = ${m3.cpu.bus.in(0xFFFD).toString(16)}/${m3.cpu.bus.in(0xBFFD).toString(16)} (порты обменены)`);
}
console.log(fails ? `z80: ${fails} FAIL` : 'z80: ok');
process.exit(fails ? 1 : 0);
