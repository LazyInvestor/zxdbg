// z80.js — Z80 core for zxdbg.
// Модель инструкций, недокументированных флагов и расположения тактов — по Fuse
// (z80.pl / z80_macros.h, проходит ZEXALL): регистры Q (для SCF/CCF) и WZ/MEMPTR,
// X/Y флаги, SLL, DD/FD/DDCB/FDCB, прерывания между итерациями блочных команд,
// задержка EI, выход из HALT, NMOS-особенность LD A,I/R перед прерыванием,
// выравнивание M1 на чётный такт.
//
// Ядро владеет регистрами, t (такты в кадре), frame, tt (всего тактов).
// bus: rd(a)->v, wr(a,v), in(port)->v, out(port,val), im2vec(hi)->v,
//      contend(addr, kind)->delay (kind 0 = цикл памяти, 1 = внутренний такт),
//      contendPort(port)->delay. Задержки добавляет ядро через tick().
// Обращения bus.rd/wr выполняются в КОНЦЕ цикла (время события = cpu.t).
export const S = 0x80, Z = 0x40, Y = 0x20, H = 0x10, X = 0x08, P = 0x04, N = 0x02, C = 0x01;

const SZP = new Uint8Array(256);          // S Z Y X P (чётный паритет)
for (let i = 0; i < 256; i++) {
  let p = i, n = 0;
  while (p) { n ^= p & 1; p >>= 1; }
  SZP[i] = (i & 0xA8) | (i ? 0 : Z) | (n ? 0 : P);
}
const sz53 = r => (r & 0xA8) | ((r & 0xFF) ? 0 : Z);
const hc = (a, v, r) => (a ^ v ^ r) & H;                         // полу-перенос/заём
const ovfAdd = (a, v, r) => (((a ^ r) & (v ^ r)) & S) ? P : 0;
const ovfSub = (a, v, r) => (((a ^ v) & (a ^ r)) & S) ? P : 0;

export class Z80 {
  constructor(bus) {
    this.bus = bus;
    this.frameLen = 69888; this.intWindow = 32; this.intBoundary = false; this.m1even = false;
    this.onFrame = null;
    this.reset(true);
  }

  reset(cold) {
    this.a = 0; this.f = 0; this.b = 0; this.c = 0; this.d = 0; this.e = 0; this.h = 0; this.l = 0;
    this.a2 = 0; this.f2 = 0; this.b2 = 0; this.c2 = 0; this.d2 = 0; this.e2 = 0; this.h2 = 0; this.l2 = 0;
    this.ix = 0; this.iy = 0; this.sp = 0xFFFF; this.pc = 0; this.i = 0; this.r = 0;
    this.iff1 = 0; this.iff2 = 0; this.im = 0; this.halted = false; this.hang = false;
    this.eiLock = 0; this.wz = 0; this.q = 0; this.lastQ = 0; this.iff2Read = 0;
    this.evt = 0; this.xy = 0; this.ea = 0; this.eaValid = false;
    this.pendingInt = false; this.stopFlag = false;
    if (cold) { this.t = 0; this.tt = 0; this.frame = 0; }
  }

  // ---------- такты и доступ к памяти
  tick(n) { this.t += n; this.tt += n; }
  rInc() { this.r = (this.r & 0x80) | ((this.r + 1) & 0x7F); }
  get ir() { return this.i << 8 | this.r; }
  tc(n, a) {                             // n внутренних тактов (contention по адресу a)
    if (this.bus.contend) {
      for (let k = 0; k < n; k++) { const d = this.bus.contend(a, 1); if (d) this.tick(d); this.tick(1); }
    } else this.tick(n);
  }
  fetch() { const a = this.pc; this.pc = (a + 1) & 0xFFFF; return this.rd(a); }
  fetchQuiet() {                       // чтение без события шины (смещение JR cc/DJNZ без перехода) — обычные 3 такта с contention
    const a = this.pc; this.pc = (a + 1) & 0xFFFF;
    let d = 0; if (this.bus.contend) d = this.bus.contend(a, 0);
    this.tick(3 + d);
    return this.bus.peek ? this.bus.peek(a) : this.bus.rd(a);
  }
  fetchM1(first) {                       // цикл M1: 4 такта (contention по адресу), R+1; первый M1 — на чётном такте
    const a = this.pc;
    this.pc = (a + 1) & 0xFFFF;
    let d = 0;
    if (this.bus.contend) d = this.bus.contend(a, 0);
    this.tick(4 + d);
    if (first && this.m1even && (this.t & 1)) this.tick(1);
    this.rInc();
    if (this.bus.m1) this.bus.m1(a);                        // окно TR-DOS: подключение ПЗУ решается по выборке команды, а не по чтению данных
    return this.bus.rd(a);
  }
  fetch16() { const l = this.fetch(); return l | this.fetch() << 8; }
  rd(a) { a &= 0xFFFF; let d = 0; if (this.bus.contend) d = this.bus.contend(a, 0); this.tick(3 + d); return this.bus.rd(a); }
  wr(a, v) { a &= 0xFFFF; let d = 0; if (this.bus.contend) d = this.bus.contend(a, 0); this.tick(3 + d); this.bus.wr(a, v & 0xFF); }
  // цикл I/O (модель Fuse): +1 (с задержкой «рано»), обращение к порту, затем +3; машина может
  // добавить задержку «поздно» через bus.contendPortLate(port) → суммарно 4 такта + contention
  ioIn(p) {
    p &= 0xFFFF;
    const bus = this.bus;
    this.tick(1 + (bus.contendPort ? bus.contendPort(p) : 0));
    const v = bus.in(p);
    this.tick(3 + (bus.contendPortLate ? bus.contendPortLate(p) : 0));
    return v;
  }
  ioOut(p, v) {
    p &= 0xFFFF;
    const bus = this.bus;
    this.tick(1 + (bus.contendPort ? bus.contendPort(p) : 0));
    bus.out(p, v & 0xFF);
    this.tick(3 + (bus.contendPortLate ? bus.contendPortLate(p) : 0));
  }
  push2(v) {                             // две записи в стек (+6 тактов)
    this.sp = (this.sp - 1) & 0xFFFF; this.wr(this.sp, v >> 8);
    this.sp = (this.sp - 1) & 0xFFFF; this.wr(this.sp, v & 0xFF);
  }
  push(v) { this.tc(1, this.ir); this.push2(v); }
  pop() {
    const sp = this.sp;
    const l = this.rd(sp), h = this.rd((sp + 1) & 0xFFFF);
    this.sp = (sp + 2) & 0xFFFF;
    return l | h << 8;
  }
  bc() { return this.b << 8 | this.c; }
  de() { return this.d << 8 | this.e; }
  ixy() { return this.xy === 1 ? this.ix : this.iy; }
  setIxy(v) { if (this.xy === 1) this.ix = v; else this.iy = v; }
  cond(c) { const bit = [Z, Z, C, C, P, P, S, S][c]; return (this.f & bit) ? (c & 1) === 1 : (c & 1) === 0; }
  wrap() { this.t -= this.frameLen; this.frame++; if (this.onFrame) this.onFrame(); }
  intActive() { return this.intBoundary ? this.pendingInt : this.t < this.intWindow; }
  ret() { this.pc = this.pop(); this.wz = this.pc; }
  jr() {                                 // чтение смещения, 5 внутренних тактов, переход
    const d = this.fetch();
    this.tc(5, this.pc);
    this.pc = (this.pc + (d << 24 >> 24)) & 0xFFFF;
    this.wz = this.pc;
  }

  // ---------- доступ к регистрам с учётом DD/FD
  eaAddr(wait = true) {                  // (ix+d): смещение читается при первом обращении; затем 5 внутренних тактов
    if (!this.xy) return this.h << 8 | this.l;
    if (!this.eaValid) {
      const d = this.fetch();
      if (wait) this.tc(5, this.pc);
      this.ea = (this.ixy() + (d << 24 >> 24)) & 0xFFFF; this.eaValid = true; this.wz = this.ea;
    }
    return this.ea;
  }
  gr(i) {
    switch (i) {
      case 0: return this.b; case 1: return this.c; case 2: return this.d; case 3: return this.e;
      case 4: return this.xy ? this.ixy() >> 8 : this.h;
      case 5: return this.xy ? this.ixy() & 0xFF : this.l;
      case 6: return this.rd(this.eaAddr());
      default: return this.a;
    }
  }
  grPlain(i) {                           // регистр без учёта DD/FD
    switch (i) {
      case 0: return this.b; case 1: return this.c; case 2: return this.d; case 3: return this.e;
      case 4: return this.h; case 5: return this.l; case 6: return this.rd(this.h << 8 | this.l);
      default: return this.a;
    }
  }
  setPlain(i, v) {
    v &= 0xFF;
    switch (i) {
      case 0: this.b = v; break; case 1: this.c = v; break; case 2: this.d = v; break; case 3: this.e = v; break;
      case 4: this.h = v; break; case 5: this.l = v; break; case 6: break;
      default: this.a = v;
    }
  }
  setReg(i, v) {                         // с учётом DD/FD (ixh/ixl)
    v &= 0xFF;
    switch (i) {
      case 0: this.b = v; break; case 1: this.c = v; break; case 2: this.d = v; break; case 3: this.e = v; break;
      case 4: if (this.xy) this.setIxy((this.ixy() & 0xFF) | v << 8); else this.h = v; break;
      case 5: if (this.xy) this.setIxy((this.ixy() & 0xFF00) | v); else this.l = v; break;
      default: this.a = v;
    }
  }
  getRR(i) {
    switch (i) {
      case 0: return this.b << 8 | this.c; case 1: return this.d << 8 | this.e;
      case 2: return this.xy ? this.ixy() : this.h << 8 | this.l;
      default: return this.sp;
    }
  }
  setRR(i, v) {
    v &= 0xFFFF;
    switch (i) {
      case 0: this.b = v >> 8; this.c = v & 0xFF; break;
      case 1: this.d = v >> 8; this.e = v & 0xFF; break;
      case 2: if (this.xy) this.setIxy(v); else { this.h = v >> 8; this.l = v & 0xFF; } break;
      default: this.sp = v;
    }
  }
  getRP2(i) { return i === 3 ? this.a << 8 | this.f : this.getRR(i); }
  setRP2(i, v) { if (i === 3) { this.a = v >> 8 & 0xFF; this.f = v & 0xFF; } else this.setRR(i, v); }

  // ---------- 8-бит арифметика (флаги как в Fuse, Q = F)
  alu(k, v) {
    const a = this.a, f = this.f;
    switch (k) {
      case 0: case 1: {
        const cy = k ? f & C : 0, r = a + v + cy;
        this.a = r & 0xFF;
        this.f = (r > 0xFF ? C : 0) | hc(a, v, r) | ovfAdd(a, v, r) | sz53(this.a);
        break;
      }
      case 2: case 3: {
        const cy = k & 1 ? f & C : 0, r = a - v - cy;
        this.a = r & 0xFF;
        this.f = (r < 0 ? C : 0) | N | hc(a, v, r) | ovfSub(a, v, r) | sz53(this.a);
        break;
      }
      case 4: this.a = a & v; this.f = H | SZP[this.a]; break;
      case 5: this.a = a ^ v; this.f = SZP[this.a]; break;
      case 6: this.a = a | v; this.f = SZP[this.a]; break;
      default: {
        const r = a - v;
        this.f = (r < 0 ? C : (r ? 0 : Z)) | N | hc(a, v, r) | ovfSub(a, v, r) | (v & 0x28) | (r & S);
      }
    }
    this.q = this.f;
  }
  incVal(v) { const r = (v + 1) & 0xFF; this.f = (this.f & C) | (r === 0x80 ? P : 0) | ((r & 0x0F) ? 0 : H) | sz53(r); this.q = this.f; return r; }
  decVal(v) { const r = (v - 1) & 0xFF; this.f = (this.f & C) | ((v & 0x0F) ? 0 : H) | N | (r === 0x7F ? P : 0) | sz53(r); this.q = this.f; return r; }
  incR(i) {
    if (i === 6) { const a = this.eaAddr(); const v = this.rd(a); this.tc(1, a); this.wr(a, this.incVal(v)); return; }
    this.setReg(i, this.incVal(this.gr(i)));                       // inc h под DD = inc ixh
  }
  decR(i) {
    if (i === 6) { const a = this.eaAddr(); const v = this.rd(a); this.tc(1, a); this.wr(a, this.decVal(v)); return; }
    this.setReg(i, this.decVal(this.gr(i)));
  }
  addHL(v) {
    const hl = this.getRR(2), r = hl + v;
    this.wz = (hl + 1) & 0xFFFF;
    this.setRR(2, r);
    this.f = (this.f & (S | Z | P)) | (r > 0xFFFF ? C : 0) | ((r >> 8) & 0x28) | (((hl ^ v ^ r) >> 8) & H);
    this.q = this.f;
  }
  adcHL(v) {
    const hl = this.getRR(2), cy = this.f & C, r = hl + v + cy;
    this.wz = (hl + 1) & 0xFFFF;
    this.setRR(2, r);
    const hi = (r >> 8) & 0xFF;
    this.f = (r > 0xFFFF ? C : 0) | (((hl ^ r) & (v ^ r)) & 0x8000 ? P : 0) | (hi & (X | Y | S)) | (((hl ^ v ^ r) >> 8) & H) | ((r & 0xFFFF) ? 0 : Z);
    this.q = this.f;
  }
  sbcHL(v) {
    const hl = this.getRR(2), cy = this.f & C, r = hl - v - cy;
    this.wz = (hl + 1) & 0xFFFF;
    this.setRR(2, r);
    const hi = (r >> 8) & 0xFF;
    this.f = (r < 0 ? C : 0) | N | (((hl ^ v) & (hl ^ r)) & 0x8000 ? P : 0) | (hi & (X | Y | S)) | (((hl ^ v ^ r) >> 8) & H) | ((r & 0xFFFF) ? 0 : Z);
    this.q = this.f;
  }
  daa() {
    const a = this.a, f = this.f;
    let add = 0, carry = f & C;
    if ((f & H) || (a & 0x0F) > 9) add = 6;
    if (carry || a > 0x99) add |= 0x60;
    if (a > 0x99) carry = C;
    this.alu(f & N ? 2 : 0, add);
    this.f = (this.f & ~(C | P)) | carry | (SZP[this.a] & P);
    this.q = this.f;
  }
  cpl() { this.a ^= 0xFF; this.f = (this.f & (C | P | Z | S)) | (this.a & (X | Y)) | N | H; this.q = this.f; }
  scf() {
    this.f = (this.f & (P | Z | S)) | (((this.lastQ ^ this.f) | this.a) & (X | Y)) | C;
    this.q = this.f;
  }
  ccf() {
    this.f = (this.f & (P | Z | S)) | ((this.f & C) ? H : C) | (((this.lastQ ^ this.f) | this.a) & (X | Y));
    this.q = this.f;
  }
  rotA(kind) {                           // rlca/rrca/rla/rra
    const a = this.a;
    let c;
    if (kind === 0) { c = a >> 7; this.a = (a << 1 | c) & 0xFF; }
    else if (kind === 1) { c = a & 1; this.a = (a >> 1 | a << 7) & 0xFF; }
    else if (kind === 2) { c = a >> 7; this.a = (a << 1 | (this.f & C)) & 0xFF; }
    else { c = a & 1; this.a = (a >> 1 | (this.f & C) << 7) & 0xFF; }
    this.f = (this.f & (P | Z | S)) | (this.a & (X | Y)) | c;
    this.q = this.f;
  }

  // ---------- главный шаг
  step() {
    const iff = this.iff1;
    if (iff && this.eiLock === 0 && this.intActive()) { this.pendingInt = false; this.acceptInt(); return; }
    this.pendingInt = false;
    this.evt = 0;
    if (this.halted) {                  // HALT исполняется повторно: тот же M1-цикл по PC — с contention, как выборка опкода
      let hd = 0; if (this.bus.contend) hd = this.bus.contend(this.pc, 0);
      this.tick(4 + hd); this.rInc();
      if (!iff) this.hang = true;
      this.endStep();
      return;
    }
    let op = this.fetchM1(true);
    this.lastQ = this.q; this.q = 0;
    this.xy = 0; this.eaValid = false;
    while (op === 0xDD || op === 0xFD) { this.xy = op === 0xDD ? 1 : 2; op = this.fetchM1(false); }
    if (op === 0xCB) {                   // CB: второй байт читается как M1
      if (this.xy) {                     // DD CB d op: d (3 такта), опкод (3 такта + 2 внутренних), R+1
        const d = this.fetch();
        this.ea = (this.ixy() + (d << 24 >> 24)) & 0xFFFF; this.eaValid = true; this.wz = this.ea;
        const o = this.fetch();
        this.tc(2, this.pc);
        this.opCB(o);
      } else { const o = this.fetchM1(false); this.opCB(o); }
    } else if (op === 0xED) {
      this.xy = 0;
      const o = this.fetchM1(false);
      this.opED(o);
    } else this.opMain(op);
    this.endStep();
  }

  endStep() {
    if (this.eiLock === 2) this.eiLock = 0; else if (this.eiLock === 1) this.eiLock = 2;
    if (this.iff2Read === 2) this.iff2Read = 1; else if (this.iff2Read === 1) this.iff2Read = 0;
    while (this.t >= this.frameLen) {
      this.wrap();
      if (this.intBoundary) this.pendingInt = true;
    }
  }

  acceptInt() {                          // 13 тактов (IM0/1) / 19 (IM2)
    const pc = (this.halted ? this.pc + 1 : this.pc) & 0xFFFF;   // выход из HALT: выполняется команда после него
    this.halted = false; this.iff1 = 0; this.iff2 = 0;
    if (this.iff2Read) this.f &= ~P;     // NMOS: LD A,I/R сразу перед прерыванием теряет P
    this.iff2Read = 0;
    this.tick(7); this.rInc();
    this.push2(pc);
    if (this.im === 2) {
      const hi = this.i << 8;
      const vec = hi | (this.bus.im2vec ? this.bus.im2vec(hi) : 0xFF);
      // младший байт вектора — по адресу таблицы, старший — по следующему: перенос уходит в старший байт адреса
      // (I=$BD, шина $FF: $BDFF и $BE00 — потому таблица и занимает 257 байт), а не замыкается внутри страницы
      const l = this.rd(vec), h = this.rd((vec + 1) & 0xFFFF);
      this.pc = l | h << 8;
    } else this.pc = 0x38;
    this.wz = this.pc;
    this.q = 0;
    this.evt = 1;
    this.endStep();
  }

  nmi() {                                // 11 тактов; счётчик регенерации идёт, Q сбрасывается (fuse z80_nmi: R++, Q = 0)
    this.rInc(); this.q = 0;
    const pc = (this.halted ? this.pc + 1 : this.pc) & 0xFFFF;
    this.halted = false; this.iff1 = 0;
    this.tick(5);
    this.push2(pc);
    this.wz = pc;
    this.pc = 0x66;
    this.evt = 2;
    this.endStep();
  }

  // ---------- основная таблица
  opMain(op) {
    const x = op >> 6, y = (op >> 3) & 7, z = op & 7;
    if (x === 1) {                                   // 40-7F: ld r,r' / halt
      if (op === 0x76) { this.halted = true; this.pc = (this.pc - 1) & 0xFFFF; return; }
      if (y === 6) { const a = this.eaAddr(); const v = this.grPlain(z); this.wr(a, v); return; }   // ld (hl)|(ix+d),r
      if (z === 6) { this.setPlain(y, this.gr(6)); return; }      // ld r,(hl)|(ix+d)
      this.setReg(y, this.gr(z));
      return;
    }
    if (x === 2) { this.alu(y, this.gr(z)); return; }                   // 80-BF: alu a,r / (hl) / (ix+d)
    if (x === 0) {
      switch (z) {
        case 0:
          if (y === 0) return;
          if (y === 1) { const a = this.a, f = this.f; this.a = this.a2; this.f = this.f2; this.a2 = a; this.f2 = f; return; }
          if (y === 2) {                              // djnz
            this.tc(1, this.ir);
            this.b = (this.b - 1) & 0xFF;
            if (this.b) this.jr(); else this.fetchQuiet();
          } else if (y === 3 || this.cond(y - 4)) this.jr();
          else this.fetchQuiet();                      // jr cc без перехода: 7 тактов
          return;
        case 1:
          if (y & 1) { this.tc(7, this.ir); this.addHL(this.getRR(y >> 1)); }
          else this.setRR(y >> 1, this.fetch16());
          return;
        case 2:
          switch (y) {
            case 0: this.wz = (this.a << 8) | ((this.c + 1) & 0xFF); this.wr(this.bc(), this.a); return;     // ld (bc),a
            case 1: this.wz = (this.bc() + 1) & 0xFFFF; this.a = this.rd(this.bc()); return;                 // ld a,(bc)
            case 2: this.wz = (this.a << 8) | ((this.e + 1) & 0xFF); this.wr(this.de(), this.a); return;     // ld (de),a
            case 3: this.wz = (this.de() + 1) & 0xFFFF; this.a = this.rd(this.de()); return;                 // ld a,(de)
            case 4: { const nn = this.fetch16(), v = this.getRR(2); this.wr(nn, v & 0xFF); this.wz = (nn + 1) & 0xFFFF; this.wr((nn + 1) & 0xFFFF, v >> 8); return; }
            case 5: { const nn = this.fetch16(); const l = this.rd(nn); this.wz = (nn + 1) & 0xFFFF; const h = this.rd((nn + 1) & 0xFFFF); this.setRR(2, l | h << 8); return; }
            case 6: { const nn = this.fetch16(); this.wz = (this.a << 8) | ((nn + 1) & 0xFF); this.wr(nn, this.a); return; }
            default: { const nn = this.fetch16(); this.a = this.rd(nn); this.wz = (nn + 1) & 0xFFFF; return; }
          }
        case 3:
          if (y & 1) this.setRR(y >> 1, (this.getRR(y >> 1) - 1) & 0xFFFF); else this.setRR(y >> 1, (this.getRR(y >> 1) + 1) & 0xFFFF);
          this.tc(2, this.ir);
          return;
        case 4: this.incR(y); return;
        case 5: this.decR(y); return;
        case 6:
          if (y === 6) {                               // ld (hl),n / ld (ix+d),n
            const a = this.eaAddr(false), n = this.fetch();
            if (this.xy) this.tc(2, this.pc);
            this.wr(a, n);
            return;
          }
          this.setReg(y, this.fetch());
          return;
        default:
          if (y < 4) this.rotA(y);
          else if (y === 4) this.daa();
          else if (y === 5) this.cpl();
          else if (y === 6) this.scf();
          else this.ccf();
          return;
      }
    }
    // x === 3: C0-FF
    switch (z) {
      case 0:                                         // ret cc
        this.tc(1, this.ir);
        if (this.cond(y)) this.ret();
        return;
      case 1:
        if (y & 1) {
          if (y === 1) this.ret();
          else if (y === 3) {
            let t = this.b; this.b = this.b2; this.b2 = t; t = this.c; this.c = this.c2; this.c2 = t;
            t = this.d; this.d = this.d2; this.d2 = t; t = this.e; this.e = this.e2; this.e2 = t;
            t = this.h; this.h = this.h2; this.h2 = t; t = this.l; this.l = this.l2; this.l2 = t;
          } else if (y === 5) this.pc = this.getRR(2);                         // jp (hl)/(ix)/(iy): не косвенная
          else { this.setRR(3, this.getRR(2)); this.tc(2, this.ir); }
        } else this.setRP2(y >> 1, this.pop());
        return;
      case 2: {                                       // jp cc,nn
        const l = this.fetch(), h = this.fetch();
        this.wz = l | h << 8;
        if (this.cond(y)) this.pc = this.wz;
        return;
      }
      case 3:
        if (y === 0) { this.pc = this.fetch16(); this.wz = this.pc; }
        else if (y === 2) { const n = this.fetch(); this.wz = (this.a << 8) | ((n + 1) & 0xFF); this.ioOut((this.a << 8) | n, this.a); }
        else if (y === 3) { const n = this.fetch(), port = (this.a << 8) | n; this.a = this.ioIn(port); this.wz = (port + 1) & 0xFFFF; }
        else if (y === 4) {                           // ex (sp),hl|ix|iy
          const sp = this.sp, l = this.rd(sp), h = this.rd((sp + 1) & 0xFFFF), v = this.getRR(2);
          this.tc(1, (sp + 1) & 0xFFFF);
          this.wr((sp + 1) & 0xFFFF, v >> 8);
          this.wr(sp, v & 0xFF);
          this.tc(2, sp);
          this.setRR(2, l | h << 8);
          this.wz = l | h << 8;
        } else if (y === 5) {
          const d = this.d, e = this.e; this.d = this.h; this.e = this.l; this.h = d; this.l = e;
        } else if (y === 6) this.iff1 = this.iff2 = 0;
        else { this.iff1 = this.iff2 = 1; this.eiLock = 1; }
        return;
      case 4: {                                       // call cc
        const l = this.fetch(), h = this.fetch();
        this.wz = l | h << 8;
        if (this.cond(y)) { this.tc(1, this.pc); this.push2(this.pc); this.pc = this.wz; }
        return;
      }
      case 5:
        if (y & 1) {
          if (y === 1) {                               // call nn
            const l = this.fetch(), h = this.fetch();
            this.wz = l | h << 8;
            this.tc(1, this.pc); this.push2(this.pc); this.pc = this.wz;
          }
        } else this.push(this.getRP2(y >> 1));
        return;
      case 6: this.alu(y, this.fetch()); return;      // alu a,n
      default:                                        // rst
        this.tc(1, this.ir);
        this.push2(this.pc);
        this.pc = y << 3;
        this.wz = this.pc;
        return;
    }
  }

  // ---------- CB (при xy: операнд (ix+d) + копия результата в регистр z; DD CB d E9 — это set 5,(ix+d),c,
// а не «jp (ix+d)»: такой инструкции на настоящем Z80 нет — проверено Ramsoft, так же в sjasmplus)
  opCB(o) {
    const x = o >> 6, y = (o >> 3) & 7, z = o & 7;
    const mem = this.xy ? this.ea : z === 6 ? this.h << 8 | this.l : -1;
    let v;
    if (mem >= 0) { v = this.rd(mem); this.tc(1, mem); }
    else v = this.grPlain(z);
    if (x === 1) {                                    // bit
      this.f = (this.f & C) | H | (mem >= 0 ? (this.wz >> 8) & (X | Y) : v & (X | Y));
      if (!(v & (1 << y))) this.f |= P | Z;
      if (y === 7 && (v & 0x80)) this.f |= S;
      this.q = this.f;
      return;
    }
    let r, c = 0;
    if (x === 0) {
      switch (y) {
        case 0: c = v >> 7; r = (v << 1 | c) & 0xFF; break;
        case 1: c = v & 1; r = (v >> 1 | v << 7) & 0xFF; break;
        case 2: c = v >> 7; r = (v << 1 | (this.f & C)) & 0xFF; break;
        case 3: c = v & 1; r = (v >> 1 | (this.f & C) << 7) & 0xFF; break;
        case 4: c = v >> 7; r = (v << 1) & 0xFF; break;
        case 5: c = v & 1; r = (v & 0x80 | v >> 1) & 0xFF; break;
        case 6: c = v >> 7; r = (v << 1 | 1) & 0xFF; break;     // sll (недок.)
        default: c = v & 1; r = v >> 1;
      }
      this.f = c | SZP[r];
      this.q = this.f;
    } else r = x === 2 ? v & ~(1 << y) : v | (1 << y);          // set/res флаги не трогают
    if (mem >= 0) this.wr(mem, r);
    if (this.xy) this.setPlain(z, r); else if (mem < 0) this.setPlain(z, r);
  }

  // ---------- ED (префикс DD/FD перед ED игнорируется)
  opED(o) {
    const x = o >> 6, y = (o >> 3) & 7, z = o & 7;
    if (x === 1) {                                    // ED 40-7F
      switch (z) {
        case 0: {                                     // in r,(c)
          const v = this.ioIn(this.bc());
          this.wz = (this.bc() + 1) & 0xFFFF;
          if (y !== 6) this.setPlain(y, v);
          this.f = (this.f & C) | SZP[v];
          this.q = this.f;
          return;
        }
        case 1: this.wz = (this.bc() + 1) & 0xFFFF; this.ioOut(this.bc(), y === 6 ? 0 : this.grPlain(y)); return;
        case 2: this.tc(7, this.ir); if (y & 1) this.adcHL(this.getRR(y >> 1)); else this.sbcHL(this.getRR(y >> 1)); return;
        case 3: {
          const l = this.fetch(), h = this.fetch(), nn = l | h << 8;
          if (y & 1) { const lo = this.rd(nn); this.wz = (nn + 1) & 0xFFFF; const hi = this.rd((nn + 1) & 0xFFFF); this.setRR(y >> 1, lo | hi << 8); }
          else { const v = this.getRR(y >> 1); this.wr(nn, v & 0xFF); this.wz = (nn + 1) & 0xFFFF; this.wr((nn + 1) & 0xFFFF, v >> 8); }
          return;
        }
        case 4: { const a = this.a; this.a = 0; this.alu(2, a); return; }   // neg (и 7 недок. синонимов)
        case 5: this.iff1 = this.iff2; this.ret(); return;                   // retn/reti (все 8 синонимов)
        case 6: this.im = (y === 2 || y === 6) ? 1 : (y === 3 || y === 7) ? 2 : 0; return;
        default:
          if (y === 0 || y === 1) { this.tc(1, this.ir); if (y === 0) this.i = this.a; else this.r = this.a; }
          else if (y === 2 || y === 3) {            // ld a,i / ld a,r
            this.tc(1, this.ir);
            this.a = y === 2 ? this.i : this.r;
            this.f = (this.f & C) | sz53(this.a) | (this.iff2 ? P : 0);
            this.q = this.f;
            this.iff2Read = 2;
          } else {                                   // rrd / rld
            const hl = this.h << 8 | this.l, v = this.rd(hl), a = this.a;
            this.tc(4, hl);
            if (y === 4) { this.wr(hl, ((a << 4) | (v >> 4)) & 0xFF); this.a = (a & 0xF0) | (v & 0x0F); }
            else { this.wr(hl, ((v << 4) | (a & 0x0F)) & 0xFF); this.a = (a & 0xF0) | (v >> 4); }
            this.f = (this.f & C) | SZP[this.a];
            this.q = this.f;
            this.wz = (hl + 1) & 0xFFFF;
          }
          return;
      }
    }
    if (x === 2 && z < 4) { this.block(y, z); return; }   // ED A0-BB
    this.tc(4, this.ir);                              // недокументированные ED = nop
  }

  block(y, z) {
    const dec = y & 1, rep = y & 2, st = dec ? -1 : 1;
    for (let first = true;; first = false) {
      if (!first) { this.fetchM1(false); this.fetchM1(false); }   // повтор: ED xx читаются заново (R += 2, 8 тактов)
      const hl = this.h << 8 | this.l, de = this.d << 8 | this.e, bc = this.b << 8 | this.c;
      let done;
      if (z === 0) {                                   // ldi/ldd/ldir/lddr
        const v = this.rd(hl);
        this.b = (bc - 1) >> 8 & 0xFF; this.c = (bc - 1) & 0xFF;
        this.wr(de, v);
        this.tc(2, de);
        this.setRR(1, (de + st) & 0xFFFF); this.setRR(2, (hl + st) & 0xFFFF);
        const n = v + this.a;
        this.f = (this.f & (C | Z | S)) | (bc - 1 ? P : 0) | (n & X) | ((n & 0x02) ? Y : 0);   // X = бит 3, Y = бит 1 (!) суммы
        this.q = this.f;
        done = bc === 1;
      } else if (z === 1) {                            // cpi/cpd/cpir/cpdr
        const v = this.rd(hl), r = this.a - v;
        this.tc(5, hl);
        this.b = (bc - 1) >> 8 & 0xFF; this.c = (bc - 1) & 0xFF;
        this.setRR(2, (hl + st) & 0xFFFF);
        const hf = hc(this.a, v, r);
        this.f = (this.f & C) | (bc - 1 ? P | N : N) | hf | ((r & 0xFF) ? 0 : Z) | (r & S);
        const n = (r - (hf ? 1 : 0)) & 0xFF;
        this.f |= (n & X) | ((n & 0x02) ? Y : 0);
        this.q = this.f;
        done = bc === 1 || (r & 0xFF) === 0;
        if (!(rep && !done)) this.wz = (this.wz + st) & 0xFFFF;
      } else if (z === 2) {                            // ini/ind/inir/indr
        this.tc(1, this.ir);
        const v = this.ioIn(bc);
        this.wr(hl, v);
        this.wz = (bc + st) & 0xFFFF;
        this.setRR(2, (hl + st) & 0xFFFF);
        this.b = (this.b - 1) & 0xFF;
        const k = (v + this.c + st) & 0xFF;
        this.f = (v & 0x80 ? N : 0) | (k < v ? H | C : 0) | (SZP[(k & 7) ^ this.b] & P) | sz53(this.b);
        this.q = this.f;
        done = this.b === 0;
      } else {                                         // outi/outd/otir/otdr
        this.tc(1, this.ir);
        const v = this.rd(hl);
        this.b = (this.b - 1) & 0xFF;
        this.wz = (this.b << 8 | this.c) + st & 0xFFFF;
        this.ioOut(this.b << 8 | this.c, v);
        this.setRR(2, (hl + st) & 0xFFFF);
        const k = (v + this.l) & 0xFF;
        this.f = (v & 0x80 ? N : 0) | (k < v ? H | C : 0) | (SZP[(k & 7) ^ this.b] & P) | sz53(this.b);
        this.q = this.f;
        done = this.b === 0;
      }
      if (done) return;
      if (!rep) return;
      // 5 внутренних тактов (как в fuse): ldir — по старому DE, cpir и inir — по старому HL (сдвиг после), otir — по новому BC
      this.tc(5, z === 0 ? de : z === 3 ? this.b << 8 | this.c : hl);
      this.pc = (this.pc - 2) & 0xFFFF;
      if (z === 0 || z === 1) this.wz = (this.pc + 1) & 0xFFFF;   // memptr = PC+1 (только ldir/lddr/cpir/cpdr)
      while (this.t >= this.frameLen) { this.wrap(); if (this.intBoundary) this.pendingInt = true; }
      if (this.iff1 && this.eiLock === 0 && this.intActive()) return;   // прервали — инструкция перезапустится
      if (this.onYield ? this.onYield(this) : this.stopFlag) return;   // событие отладчика между итерациями
    }
  }

  // ---------- состояние для отладчика
  regs() {
    return {
      pc: this.pc, sp: this.sp, a: this.a, f: this.f, b: this.b, c: this.c, d: this.d, e: this.e, h: this.h, l: this.l,
      ix: this.ix, iy: this.iy, a2: this.a2, f2: this.f2, b2: this.b2, c2: this.c2, d2: this.d2, e2: this.e2, h2: this.h2, l2: this.l2,
      i: this.i, r: this.r, iff1: this.iff1, iff2: this.iff2, im: this.im, halted: this.halted, wz: this.wz, q: this.q, eiLock: this.eiLock,
    };
  }
  setRegs(r) {
    for (const k of ['pc', 'sp', 'a', 'f', 'b', 'c', 'd', 'e', 'h', 'l', 'ix', 'iy', 'a2', 'f2', 'b2', 'c2', 'd2', 'e2', 'h2', 'l2', 'i', 'r', 'iff1', 'iff2', 'im', 'wz', 'q', 'eiLock', 'lastQ', 'iff2Read']) {
      if (r[k] !== undefined) this[k] = r[k];
    }
    this.halted = !!r.halted;
  }
}
