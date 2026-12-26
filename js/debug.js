import { T } from './i18n.js';
// Движок отладчика (работает в worker'е): брейкпоинты/вотчи, шаги (into/over/out/back), журнал
// инструкций и снапшоты для обратной отладки, профайлер, watches, консоль, выражения.
import { decode, isCall, assemble, text as fmtText, MNEMONICS } from './disasm.js';
import { evaluate, checkSyntax } from './expr.js';
import { analyze, XR } from './analyze.js';
import { Symbols } from './symbols.js';
import { PAGE, PAGE_SHIFT } from './consts.js';
import { profileOf, PROFILES, PROFILE_ORDER } from './profiles.js';
import { romLabelPages, SYSVARS_128 } from './romlabels.js';
import { romFxPages } from './romfx.js';

const J_BITS = 17;                                    // журнал: 2^17 инструкций по 32 байта (4 МБ)
const J_CAP = 1 << J_BITS, J_MASK = J_CAP - 1;
export { J_MASK, J_CAP };
export const SNAP_EVERY = 4096;                       // снапшот каждые N инструкций
const SNAP_BUDGET = 8 << 20;                         // бюджет снапшотов ~8 МБ (128K: 64 × 4096 инструкций)

export class Debugger {
  constructor(machine) {
    this.m = machine;
    this.cpu = machine.cpu;
    this.symbols = new Symbols();
    this.syncRomLabels();
    this.running = false;
    this.reason = 'paused';
    this.detail = '';
    this.speed = 100;                                 // % реального времени; 0 = без ограничения
    this.seq = 0;                                     // номер следующей инструкции (монотонный)
    this.mt = 0;                                      // монотонное время (такты)
    // breakpoints
    this.bps = new Map();                             // phys → bp
    this.bpMask = new Uint8Array(machine.mem.length);
    this.bpNextId = 1;
    // портовые брейкпоинты
    this.portBps = [];                                // [{id, port, mask, rw, cond, log, logOnly, hits, enabled}]
    // watchpoints
    this.wps = new Map();                             // phys → wp (по каждому байту диапазона)
    this.wpMask = new Uint8Array(machine.mem.length); // бит 0 — чтение, бит 1 — запись
    this.jbank = new Uint8Array(J_CAP * 2);           // на запись журнала: страница PC и страница в $C000
    // code/data logger, трассировка, поиск/дифф, савстейты
    this.cd = new Uint8Array(machine.mem.length);
    this.cdOn = false;
    this.cdVersion = 0;
    this.trace = { on: false, lines: [], filter: null, count: 0, first: 0 };   // first — сколько строк удалено из начала
    this.memSnap = null;
    this.slots = new Array(10).fill(null);
    this.slotBps = new Array(10).fill(null);
    this.pendingRaster = null;
    // журнал
    this.history = true;
    this.fast = false;                               // свободный бег без журнала и снапшотов (грузится лента): +30 % темпа, шаг назад за это время невозможен
    this.probes = [];                                // «зонды» — [{pc, fn(cpu, machine)}]: вызываются перед командой по адресу pc, машину не останавливают (учёт загрузки с ленты)
    this.entryArm = false;                           // ждём точку старта: первая команда в ОЗУ после загрузки (лента, загрузка с дискеты, снимок с PC в ПЗУ) — onEntry(физ. адрес)
    this.onEntry = null;
    this.jbuf = new Uint32Array(J_CAP * 8);
    this.jcount = 0;
    // снапшоты
    this.snaps = [];                                  // отсортированы по seq
    this.nextSnap = 0;
    // профайлер
    this.profile = true;
    this.hits = new Uint32Array(machine.mem.length);
    this.ts = new Float64Array(machine.mem.length);
    this.totalTs = 0;
    this.snapMax = Math.max(4, Math.min(64, Math.floor(SNAP_BUDGET / (machine.ramPages * PAGE))));
    this.hotCache = null;
    // разное
    this.pendingStop = null;
    this.stopMode = null;                             // {kind:'over'|'out'|'frame'|'int'|'until', ...}
    this.consoleOut = [];
    this.watches = [];                                // [{expr, values:[]}]
    this.watchValues = [];
    this.portLog = new Uint32Array(1024); this.portLogN = 0;
    this.ramBytes = machine.ramPages * PAGE;
    this.wrBits = [0, 1, 2, 3].map(() => new Uint32Array(this.ramBytes >> 5));
    this.lastBucket = -1;
    this.stopAtFrame = false;
    this.traceN = 0;
    this.silent = false;
    this.stats = { fps: 0, mips: 0 };
    this._lastSec = { t: 0, frames: 0, seq: 0 };
    this.needRender = true;
    this.onFrameUi = null;                            // callback кадра для worker'а
    machine.hook = this.makeHook();
    machine.cpu.onYield = () => this.yieldCheck();
  }

  // встроенные метки страниц ПЗУ — по фактическому содержимому слотов (48K BASIC, редактор 128K); рабочие переменные
  // редактора 128K ($5B00-$5BFF) — если редактор есть в слотах. romRev растёт при каждом изменении: worker шлёт таблицу в interface
  syncRomLabels() {
    const m = this.m;
    this.symbols.setRomPages(romLabelPages(m.prof, m.mem, m.romBase, m.romSrc));
    this.symbols.setExtraSysvars((m.romSrc || []).some(s => s && s.role === 'ed') ? SYSVARS_128 : []);
    // эффекты регистров рутин ПЗУ (js/romfx.js); литералы калькулятора после RST $28 — только у 48K BASIC
    this.romFx = romFxPages(m.prof, m.mem, m.romBase, m.romSrc);
    this.romCalc = new Set();                        // страницы 48K BASIC: после RST $28 в коде — литералы калькулятора
    (m.romSrc || []).forEach((src, i) => { if (src && (src.role === 'b48' || src.role === 'b3')) this.romCalc.add(m.romBase + i); });
    this.romRev = (this.romRev || 0) + 1;
  }

  // ---------- хук машины: вотчи, тепловая карта записей, журнал портов ----------
  makeHook() {
    const self = this;
    return {
      mem(addr, page, val, isWrite) {
        if (self.silent) return;
        const phys = (page << PAGE_SHIFT) | (addr & (PAGE - 1));
        if (self.cdOn) { self.cd[phys] |= isWrite ? 4 : 2; self.cdVersion++; }
        if (isWrite) {
          const b = self.cpu.frame & 3;
          if (b !== self.lastBucket) { self.lastBucket = b; self.wrBits[b].fill(0); }
          self.wrBits[b][phys >> 5] |= 1 << (phys & 31);
          if (self.wpMask[phys] & 2) self.hitWp(phys, val, true);
        } else if (self.wpMask[phys] & 1) self.hitWp(phys, val, false);
      },
      port(port, val, isRead) {
        if (self.silent) return;
        if (self.portBps.length) self.checkPortBp(port, val, isRead);
        const n = self.portLogN++ & 1023;
        self.portLog[n] = port | (val & 255) << 16 | (isRead ? 1 : 0) << 24 | (self.cpu.frame & 127) << 25;
      },
    };
  }

  // ---------- адресация ----------
  pageOf(a) { return this.m.map[a >> PAGE_SHIFT]; }
  physOf(a) { return (this.m.map[a >> PAGE_SHIFT] << PAGE_SHIFT) | (a & (PAGE - 1)); }
  phys(page, addr) { return (page << PAGE_SHIFT) | (addr & (PAGE - 1)); }
  // логический адрес для phys в текущей карте (окно, где отображена эта страница); иначе null
  logicalOf(phys) {
    const page = phys >> PAGE_SHIFT, off = phys & (PAGE - 1);
    for (let w = 0; w < 4; w++) if (this.m.map[w] === page) return (w << PAGE_SHIFT) | off;
    return null;
  }
  rd(a) { return this.m.mem[this.physOf(a)]; }

  // ---------- выражения ----------
  exprCtx() {
    const c = this.cpu, self = this;
    const regs = {
      a: () => c.a, f: () => c.f, b: () => c.b, c: () => c.c, d: () => c.d, e: () => c.e, h: () => c.h, l: () => c.l,
      af: () => c.a << 8 | c.f, bc: () => c.b << 8 | c.c, de: () => c.d << 8 | c.e, hl: () => c.h << 8 | c.l,
      ix: () => c.ix, iy: () => c.iy, i: () => c.i, r: () => c.r, pc: () => c.pc, sp: () => c.sp,
      "af'": () => c.a2 << 8 | c.f2, "bc'": () => c.b2 << 8 | c.c2, "de'": () => c.d2 << 8 | c.e2, "hl'": () => c.h2 << 8 | c.l2,
      af_: () => c.a2 << 8 | c.f2, bc_: () => c.b2 << 8 | c.c2, de_: () => c.d2 << 8 | c.e2, hl_: () => c.h2 << 8 | c.l2,
      ixh: () => c.ix >> 8, ixl: () => c.ix & 255, iyh: () => c.iy >> 8, iyl: () => c.iy & 255,
      im: () => c.im, iff1: () => c.iff1, iff2: () => c.iff2, iff: () => c.iff1, wz: () => c.wz, memptr: () => c.wz,
      t: () => c.t, tstates: () => c.t, frame: () => c.frame, line: () => Math.floor(c.t / 224), bank: () => self.m.port7ffd & 7, rom: () => (self.m.port7ffd >> 4) & 1,
      page: () => self.m.map[3], p1ffd: () => self.m.port1ffd, abs: () => self.m.absT(),
      screen: () => (self.m.port7ffd >> 3) & 1, border: () => self.m.border, port7ffd: () => self.m.port7ffd, aysel: () => self.m.ay.sel,
    };
    return {
      pc: c.pc,
      get(name) {
        const k = name.toLowerCase();
        const r = regs[k];
        if (r) return r();
        const s = self.symbols.resolve(name);
        if (s) return s.value;
        throw new Error(T("неизвестное имя «{0}»", (name)));
      },
      fn(name, args) {
        switch (name) {
          case 'peek': return self.rd(args[0] & 0xFFFF);
          case 'peekb': return self.m.mem[(args[0] << PAGE_SHIFT) | (args[1] & (PAGE - 1))];
          case 'deek': return self.rd(args[0]) | self.rd((args[0] + 1) & 0xFFFF) << 8;
          case 'in': {                                  // чтение порта без побочных эффектов: без хуков, квирка «чтение #7FFD = запись» и дисковода
            const port = args[0] & 0xFFFF, mm = self.m;
            if (mm.isUla(port)) return mm.readUla(port);
            if (mm.hasAy && (port & 0xC002) === 0xC000) return mm.ayRead();
            if (mm.hasAy && (port & 0xC002) === 0x8000) return mm.prof.paging === 'plus3' ? mm.ayRead() : 0xFF;
            return 0xFF;
          }
          case 'ay': return self.m.ay.regs[args[0] & 15];
          case 'abs': return Math.abs(args[0]);
          case 'min': return Math.min(...args);
          case 'max': return Math.max(...args);
          case 'random': return Math.floor(Math.random() * (args[0] || 256));
          default: throw new Error(T("неизвестная функция {0}()", (name)));
        }
      },
    };
  }
  eval(src) { return evaluate(src, this.exprCtx()); }
  // условие брейкпоинта/вотчпоинта или выражение watch должно хотя бы разбираться — иначе об ошибке
  // пользователь узнает только при срабатывании (или увидит вечное «ошибка» в списке watches)
  checkCond(cond) { if (cond) checkSyntax(cond); }

  // ---------- брейкпоинты ----------
  setBp(bp) {
    const phys = this.phys(bp.page, bp.addr);
    bp.phys = phys;
    if (!bp.id) bp.id = this.bpNextId++;
    this.bps.set(phys, bp);
    this.rebuildMasks();
    return bp;
  }
  delBp(id) {
    for (const [k, b] of this.bps) if (b.id === id) this.bps.delete(k);
    this.rebuildMasks();
  }
  clearBps() { this.bps.clear(); this.rebuildMasks(); }
  rebuildMasks() {
    this.bpMask.fill(0); this.wpMask.fill(0);
    for (const [phys, b] of this.bps) if (b.enabled !== false) this.bpMask[phys] = 1;
    for (const [phys, w] of this.wps) if (w.enabled !== false) this.wpMask[phys] = (w.rw !== 'w' ? 1 : 0) | (w.rw !== 'r' ? 2 : 0);
  }
  addWp(page, addr, len, rw, cond, enabled = true) {
    const id = this.bpNextId++;
    for (let i = 0; i < Math.max(1, len); i++) this.wps.set(this.phys(page, addr + i), { page, addr, len: Math.max(1, len), rw, cond, enabled, id });
    this.rebuildMasks();
    return id;
  }
  delWp(id) { for (const [k, w] of this.wps) if (w.id === id) this.wps.delete(k); this.rebuildMasks(); }
  updateWp(id, patch) {
    const w = [...this.wps.values()].find(x => x.id === id);
    if (!w) return;
    const nw = { ...w, ...patch };
    this.delWp(id);
    this.wps.set(this.phys(nw.page, nw.addr), nw);
    for (let i = 1; i < Math.max(1, nw.len); i++) this.wps.set(this.phys(nw.page, nw.addr + i), nw);
    this.rebuildMasks();
  }
  hitWp(phys, val, isWrite) {
    if (this.pendingStop) return;
    const w = this.wps.get(phys);
    const a = this.logicalOf(phys);
    if (w.cond) {
      try { if (!this.eval(w.cond)) return; }
      catch (e) { this.pendingStop = { reason: 'wp', wp: w, phys, val, isWrite, addr: a, error: e.message }; return; }   // как у брейкпоинтов: остановка с сообщением
    }
    this.pendingStop = { reason: 'wp', wp: w, phys, val, isWrite, addr: a };
  }

  // ---------- портовые брейкпоинты (обращение к порту: чтение/запись, условие, лог) ----------
  addPortBp(p) {
    // маска по умолчанию: 8-битный порт — по младшему байту (ULA #FE с любым старшим), 16-битный — точное совпадение
    const port = p.port & 0xFFFF;
    const b = { id: this.bpNextId++, port, mask: p.mask !== undefined ? p.mask & 0xFFFF : port & 0xFF00 ? 0xFFFF : 0xFF, rw: p.rw || 'rw', cond: p.cond || null, log: p.log || null, logOnly: !!p.logOnly, hits: 0, enabled: p.enabled !== false };
    this.portBps.push(b);
    return b;
  }
  delPortBp(id) { this.portBps = this.portBps.filter(b => b.id !== id); }
  clearPortBps() { this.portBps = []; }
  portBpList() { return this.portBps.map(b => ({ ...b })); }
  checkPortBp(port, val, isRead) {
    if (this.pendingStop) return;
    for (const b of this.portBps) {
      if (b.enabled === false || (port & b.mask) !== b.port || (b.rw !== 'rw' && (b.rw === 'r') !== isRead)) continue;
      b.hits++;
      if (b.ignore > 0) { b.ignore--; continue; }
      if (b.cond) { try { if (!this.eval(b.cond)) continue; } catch (e) { this.pendingStop = { reason: 'port', port, val, isRead, error: e.message }; return; } }   // ошибка условия — как у вотчей: в остановке
      if (b.log) {
        const line = b.log.replace(/\{([^}]+)\}/g, (m, e) => { try { const v = this.eval(e); return typeof v === 'number' ? '0x' + (v >>> 0).toString(16) : '?'; } catch { return '?'; } });
        this.log(`[port ${b.port.toString(16)}${isRead ? ' in' : ' out'}] ${line}`, 'log');
        if (b.logOnly) continue;
      }
      this.pendingStop = { reason: 'port', port, val, isRead };
      return;
    }
  }
  // обновить брейкпоинт (в т.ч. счётчик игнорирований)
  updateBp(id, patch) { for (const b of this.bps.values()) if (b.id === id) Object.assign(b, patch); this.rebuildMasks(); }

  // проверка брейкпоинтов по phys; true — остановиться
  checkBp(phys) {
    const b = this.bps.get(phys);
    if (!b || b.enabled === false) return false;
    b.hits = (b.hits || 0) + 1;
    if (b.ignore > 0) { b.ignore--; return false; }
    if (b.countMode && b.countMode !== 'always') {
      const n = b.countN > 0 ? b.countN : 1;             // «каждый N-й» с N = 0 — как каждый hit (иначе hits % 0 = NaN и bp не сработает никогда)
      if (b.countMode === 'eq' && b.hits !== n) return false;
      if (b.countMode === 'ge' && b.hits < n) return false;
      if (b.countMode === 'mod' && b.hits % n !== 0) return false;
    }
    if (b.cond) { try { if (!this.eval(b.cond)) return false; } catch (e) { this.stopReason = T("ошибка условия: {0}", (e.message)); return true; } }
    if (b.log) {
      const line = b.log.replace(/\{([^}]+)\}/g, (m, e) => { try { const v = this.eval(e); return typeof v === 'number' ? '0x' + (v >>> 0).toString(16) : '?'; } catch { return '?'; } });
      this.log(`[bp ${b.addr.toString(16)}] ${line}`, 'log');
      if (b.logOnly) return false;
    }
    this.stopDetail = b;
    return true;
  }

  // ---------- журнал ----------
  record() {
    const c = this.cpu, J = this.jbuf, i = (this.seq & J_MASK) << 3;
    J[i] = c.pc | c.sp << 16;
    J[i + 1] = c.a << 8 | c.f | (c.b << 8 | c.c) << 16;
    J[i + 2] = (c.d << 8 | c.e) | (c.h << 8 | c.l) << 16;
    J[i + 3] = c.ix | c.iy << 16;
    J[i + 4] = c.a2 << 8 | c.f2 | (c.b2 << 8 | c.c2) << 16;
    J[i + 5] = (c.d2 << 8 | c.e2) | (c.h2 << 8 | c.l2) << 16;
    J[i + 6] = c.i | (c.r & 255) << 8 | c.im << 16 | c.iff1 << 18 | c.iff2 << 19 | (c.halted ? 1 : 0) << 20 | (this.m.port7ffd & 255) << 24;
    J[i + 7] = c.t | (c.frame & 0x7FFF) << 17;
    if (this.jcount < J_CAP) this.jcount++;
    const bi = this.seq & J_MASK;
    this.jbank[bi * 2] = this.m.map[c.pc >> PAGE_SHIFT];
    this.jbank[bi * 2 + 1] = this.m.map[3];
  }
  // запись журнала для инструкции seq (или null)
  jget(seq) {
    if (seq < this.seq - this.jcount || seq >= this.seq) return null;
    const i = (seq & J_MASK) << 3, J = this.jbuf, w = k => J[i + k];
    const p7 = w(6) >>> 24;
    const page = this.jbank[(seq & J_MASK) * 2] & 255;
    const pc = w(0) & 0xFFFF;
    return {
      seq, pc, sp: w(0) >>> 16, af: w(1) & 0xFFFF, bc: w(1) >>> 16, de: w(2) & 0xFFFF, hl: w(2) >>> 16, ix: w(3) & 0xFFFF, iy: w(3) >>> 16,
      a2: w(4) >> 8 & 255, f2: w(4) & 255, page, phys: (page << PAGE_SHIFT) | (pc & (PAGE - 1)), p7,
      t: w(7) & 0x1FFFF, frame: (w(7) >>> 17) & 0x7FFF, iff: (w(6) >>> 18) & 1, halted: (w(6) >>> 20) & 1,
    };
  }

  // ---------- снапшоты ----------
  capture() {
    const m = this.m, c = this.cpu;
    const s = { seq: this.seq, ram: m.mem.slice(0, m.ramPages * PAGE), map: m.map.slice(), port7ffd: m.port7ffd, port1ffd: m.port1ffd, trdosOn: !!m.trdosOn, ulaLast: m.ulaLast, border: m.border,
      keys: m.keys.slice(), ay: m.ay.regs.slice(), aySel: m.ay.sel, ayEnv: { ...m.ay.env }, toneCnt: m.ay.toneCnt.slice(), toneOut: m.ay.toneOut.slice(), nCnt: m.ay.nCnt, lfsr: m.ay.lfsr,
      bipLevel: m.bipLevel, bipStart: m.bipStart, t: c.t, frame: c.frame, frames: m.frames, mt: this.mt,
      regs: { pc: c.pc, sp: c.sp, a: c.a, f: c.f, b: c.b, c: c.c, d: c.d, e: c.e, h: c.h, l: c.l, ix: c.ix, iy: c.iy, a2: c.a2, f2: c.f2, b2: c.b2, c2: c.c2, d2: c.d2, e2: c.e2, h2: c.h2, l2: c.l2,
        i: c.i, r: c.r, iff1: c.iff1, iff2: c.iff2, im: c.im, halted: c.halted, wz: c.wz, q: c.q, eiLock: c.eiLock, iff2Read: c.iff2Read, lastQ: c.lastQ, pendingInt: c.pendingInt } };
    return s;
  }
  // то же состояние — ещё и в кольцо истории (обратная отладка). capture() без побочных эффектов: сеанс для восстановления после перезагрузки страницы
  snapshot() {
    const s = this.capture();
    this.snaps.push(s);
    if (this.snaps.length > this.snapMax) this.snaps.shift();
    return s;
  }
  restore(s) {
    const m = this.m, c = this.cpu, r = s.regs;
    m.mem.set(s.ram, 0);
    m.dirtyAll();
    for (let p = 0; p < m.wrev.length; p++) m.wrev[p]++;   // содержимое банков вернулось назад: прежние входы из памяти ссылок недействительны
    m.map.set(s.map); m.updateCont();
    m.port7ffd = s.port7ffd; m.port1ffd = s.port1ffd || 0; m.trdosOn = !!s.trdosOn; m.ulaLast = s.ulaLast; m.border = s.border;
    m.keys.set(s.keys);
    m.ay.regs.set(s.ay); m.ay.sel = s.aySel; Object.assign(m.ay.env, s.ayEnv); m.ay.toneCnt.set(s.toneCnt); m.ay.toneOut.set(s.toneOut); m.ay.nCnt = s.nCnt; m.ay.lfsr = s.lfsr;
    m.bipLevel = s.bipLevel; m.bipStart = s.bipStart;
    m.frames = s.frames;
    this.mt = s.mt;
    c.t = s.t; c.frame = s.frame;
    for (const k in r) c[k] = r[k];
    c.halted = !!r.halted;
    this.seq = s.seq;
    this.nextSnap = s.seq;
  }

  // ---------- главный цикл ----------
  // между итерациями блочных инструкций (ldir/cpir/otir…): остановки по строке/такту/кадру не должны проскакивать
  yieldCheck() {
    const md = this.stopMode, c = this.cpu;
    if (this.silent || !md) return false;
    if (md.kind === 'frame') { if (c.frame < md.frame) return false; }
    else if (md.kind === 'time' || md.kind === 'line') { if (!(c.frame > md.frame || (c.frame === md.frame && c.t >= md.t))) return false; }
    else return false;
    this.yielded = true;
    return true;
  }
  needSlow() { return !this.silent && (this.history || this.profile || this.bpMask.some(v => v) || this.stopMode || this.wps.size || this.portBps.length || this.cdOn || this.trace.on || this.traceN > 0); }
  // выполнить до maxFrames кадров (Infinity — сколько успеем) в пределах бюджета времени; возвращает число кадров
  run(maxFrames, budgetMs = 12) {
    if (!this.running) return 0;
    const tEnd = performance.now() + budgetMs;
    let frames = 0;
    while (frames < maxFrames && performance.now() < tEnd) {
      const f0 = this.cpu.frame;
      for (;;) {
        if (this.stopMode && this.checkMode()) { this.stop(this.stopMode.kind); return frames; }
        const r = this.step1();
        if (r) { this.stop(r); return frames; }
        if (this.cpu.frame !== f0) break;
      }
      frames++;
      if (this.stopAtFrame) { this.stop('frame'); return frames; }
    }
    return frames;
  }
  checkMode() {
    const md = this.stopMode;
    if (!md) return false;
    const c = this.cpu;
    if (md.kind === 'frame') return c.frame >= md.frame;
    if (md.kind === 'int') return !!c.evt;                 // evt установлен шагом, принявшим прерывание
    if (md.kind === 'until') return c.pc === md.addr && this.pageOf(c.pc) === md.page;
    if (md.kind === 'out') return c.sp >= md.sp;
    if (md.kind === 'time' || md.kind === 'line') return c.frame > md.frame || (c.frame === md.frame && c.t >= md.t);
    return false;
  }
  // один шаг; возвращает причину остановки или null
  step1() {
    const c = this.cpu, m = this.m, md = this.stopMode;
    if (m.nmiPending && (c.pc >= 0x4000 || m.map[0] < m.ramPages)) m.nmiFire();   // Scorpion: запрос NMI ждёт первой выборки команды из ОЗУ
    const pcPhys = (m.map[c.pc >> 14] << PAGE_SHIFT) | (c.pc & (PAGE - 1));
    // точка старта: первая команда в ОЗУ после загрузки. Область $5B00–$5FFF — системная, не в счёт: редактор 128K вызывает там свои
    // перехватчики (ret), TR-DOS держит там заглушки ($5C92, $5F10), которые исполняются сразу после загрузки с дискеты
    if (this.entryArm && pcPhys < this.ramBytes && !(c.pc >= 0x5B00 && c.pc < 0x6000)) { this.entryArm = false; if (this.onEntry) this.onEntry(pcPhys); }
    if (this.bpMask[pcPhys]) { if (this.checkBp(pcPhys)) return 'bp'; }
    if (this.probes.length && !this.silent) { const ps = this.probes; for (let i = 0; i < ps.length; i++) if (c.pc === ps[i].pc) ps[i].fn(c, m); }
    if (this.trace.on || this.traceN > 0) this.traceLine();
    const t0 = c.t, f0 = c.frame;
    if (this.history && !this.silent && !this.fast) this.record();
    if (this.cdOn && !this.silent) { const d = decode(c.pc, a => m.mem[this.physOf(a)]); for (let i = 0; i < d.len; i++) this.cd[pcPhys + i] |= 1; this.cdVersion++; }
    c.step();
    const dt = (c.frame === f0 ? c.t - t0 : c.t - t0 + m.frameT);
    this.mt += dt;
    if (this.profile && !this.silent) { this.hits[pcPhys]++; this.ts[pcPhys] += dt; this.totalTs += dt; }
    this.seq++;
    if (this.history && !this.silent && !this.fast && this.seq >= this.nextSnap) { this.snapshot(); this.nextSnap = this.seq + SNAP_EVERY; }
    if (this.yielded) { this.yielded = false; return md.kind; }
    if (this.pendingStop) { const p = this.pendingStop; this.pendingStop = null; this.stopDetail = p; return p.reason === 'port' ? 'port' : 'wp'; }
    return null;
  }


  // ---------- остановки и шаги ----------
  stop(reason) {
    this.running = false;
    this.reason = reason || 'paused';
    const md = this.stopMode;
    this.stopMode = null;
    let detail = '';
    if (reason === 'bp' && this.stopDetail) {
      detail = `bp @${(this.stopDetail.addr & 0xFFFF).toString(16)}`;
      if (this.stopDetail.temp) {
        // временный брейкпоинт — это не «брейкпоинт», а шаг через / запуск до
        const kind = this.stopDetail.kind;
        this.clearTempBp();
        this.stopMode = null;                          // чужой режим остановки (строка растра, кадр…) не должен затирать «step over»
        if (kind === 'over') { reason = 'step'; detail = 'step over'; }
        else if (kind === 'until') { reason = 'until'; detail = 'run to'; }
      }
    }
    if (reason === 'wp' && this.stopDetail) detail = `${this.stopDetail.isWrite ? T('запись') : T('чтение')} ${this.fmtPhys(this.stopDetail.phys)} = ${this.stopDetail.val.toString(16)}${this.stopDetail.error ? ' (' + T("ошибка условия: {0}", (this.stopDetail.error)) + ')' : ''}`;
    if (reason === 'port' && this.stopDetail) detail = T("порт #{0} {1} = {2}{3}", (this.stopDetail.port.toString(16)), (this.stopDetail.isRead ? T('чтение') : T('запись')), (this.stopDetail.val.toString(16)), (this.stopDetail.error ? ' (' + T("ошибка условия: {0}", (this.stopDetail.error)) + ')' : ''));
    if (md) detail = md.kind === 'over' ? 'step over' : md.kind === 'until' ? 'run to' : md.kind === 'frame' ? T('конец кадра') : md.kind === 'int' ? T('прерывание') : md.kind === 'out' ? T('выход из подпрограммы')
      : md.kind === 'time' ? T("такт {0} в кадре {1}", (this.cpu.t), (this.cpu.frame)) : md.kind === 'line' ? T("строка {0}, такт {1}", (Math.floor(this.cpu.t / 224)), (this.cpu.t)) : '';
    this.reason = reason || 'paused';
    this.detail = detail;
    if (this.watches.length && !this.silent) this.updateWatches();
  }
  // пауза снимает и временный bp шага через: брошенный «шаг через» иначе перехватывал бы следующие запуски
  pause() { if (this.running) { this.running = false; this.reason = 'user'; this.detail = ''; } this.stopMode = null; if (this.tempBp) this.clearTempBp(); }
  resume(keepMode = false) { this.stopDetail = null; this.pendingStop = null; if (!keepMode) this.stopMode = null; this.running = true; this.reason = 'run'; this.detail = ''; }
  stepInto() {
    if (this.tempBp) this.clearTempBp();                 // не оставляем временный bp от предыдущего шага через
    this.stopDetail = null; this.stopMode = null;
    const r = this.step1();
    this.stop(r || 'step');
  }
  // временный брейкпоинт (сохраняет постоянный, если он был по тому же адресу)
  setTempBp(page, addr, cond, kind = 'until') {
    const phys = this.phys(page, addr);
    this.tempBp = { phys, saved: this.bps.get(phys) || null };
    this.bps.set(phys, { id: -1, temp: true, kind, page, addr: addr & 0xFFFF, cond, phys, hits: 0, enabled: true });
    this.bpMask[phys] = 1;
  }
  clearTempBp() {
    if (!this.tempBp) return;
    const { phys, saved } = this.tempBp;
    if (saved) this.bps.set(phys, saved); else this.bps.delete(phys);
    this.tempBp = null;
    this.rebuildMasks();
    this.stopDetail = null;
  }
  stepOver() {
    const c = this.cpu, d = decode(c.pc, a => this.m.mem[this.physOf(a)]);
    if (this.tempBp) this.clearTempBp();                  // иначе прежняя временная точка останется в bps навсегда
    if (!isCall(d) && d.flow !== 'block') { this.stepInto(); return; }
    const after = (c.pc + d.len) & 0xFFFF;
    this.stopDetail = null;
    this.setTempBp(this.pageOf(c.pc), after, `sp >= ${c.sp}`, 'over');   // вернулись в тот же кадр стека
    this.resume();
  }
  // шаги с режимом остановки (кадр, строка, такт, выход, прерывание): временный bp брошенного «шага через» не нужен
  stepOut() {
    const c = this.cpu;
    if (this.tempBp) this.clearTempBp();
    this.stopDetail = null;
    this.stopMode = { kind: 'out', sp: (c.sp + 2) & 0xFFFF };
    this.resume(true);
  }
  runTo(page, addr) {
    const c = this.cpu;
    addr &= 0xFFFF;
    if (this.tempBp) this.clearTempBp();
    if (c.pc === addr && this.pageOf(c.pc) === page) { this.detail = T('уже здесь'); return; }
    this.stopDetail = null;
    this.setTempBp(page, addr, null);
    this.resume();
  }
  stepFrame() { if (this.tempBp) this.clearTempBp(); this.stopDetail = null; this.stopMode = { kind: 'frame', frame: this.cpu.frame + 1 }; this.resume(true); }
  runFrames(n) { if (this.tempBp) this.clearTempBp(); this.stopDetail = null; this.stopMode = { kind: 'frame', frame: this.cpu.frame + Math.max(1, n | 0) }; this.resume(true); }   // N кадров и стоп
  // до строки развёртки в следующем кадре (line — от начала кадра; off — такт внутри строки)
  stepRaster(line, off = 0) {
    if (this.tempBp) this.clearTempBp();
    this.stopDetail = null;
    const c = this.cpu;
    this.stopMode = { kind: 'line', frame: c.frame + 1, t: Math.max(0, Math.min(this.m.lines * 224 - 1, line * 224 + off)) };
    this.resume(true);
  }
  // до такта t внутри кадра (если t уже прошёл — в следующем кадре)
  stepToT(t) {
    if (this.tempBp) this.clearTempBp();
    this.stopDetail = null;
    const c = this.cpu;
    this.stopMode = { kind: 'time', frame: c.t < t ? c.frame : c.frame + 1, t };
    this.resume(true);
  }
  stepInt() { if (this.tempBp) this.clearTempBp(); this.stopDetail = null; this.stopMode = { kind: 'int' }; this.resume(true); }

  // ---------- обратная отладка ----------
  canGoBack() { return this.snaps.length > 0 && this.seq > this.snaps[0].seq; }
  reverseTo(target) {
    if (target >= this.seq) return false;
    let s = null;
    for (const sn of this.snaps) { if (sn.seq <= target) s = sn; else break; }
    if (!s) return false;
    const oldSeq = this.seq, oldCount = this.jcount;
    this.pause();
    this.clearTempBp();
    this.restore(s);
    this.silent = true;
    const m = this.m, audio = m.audio, render = m.autoRender;
    m.audio = false; m.autoRender = false;
    while (this.seq < target) {
      const c = this.cpu, t0 = c.t, f0 = c.frame;
      c.step();
      this.mt += c.frame === f0 ? c.t - t0 : c.t - t0 + m.frameT;
      this.seq++;
    }
    m.audio = audio; m.autoRender = render;
    this.silent = false;
    this.jcount = Math.max(0, oldCount - (oldSeq - target));
    this.snaps = this.snaps.filter(sn => sn.seq <= target);
    this.nextSnap = target + SNAP_EVERY;
    m.needRender = true;
    this.stopDetail = null;
    this.stop('back');
    this.detail = T("назад к инструкции #{0}", (target));
    return true;
  }
  stepBack(n = 1) { return this.reverseTo(this.seq - n); }
  // обратный step over: если мы внутри подпрограммы (sp меньше) — идём до call'а
  stepBackOver() {
    const seq = this.seq, spNow = this.cpu.sp;
    let e = seq - 1, je = this.jget(e);
    if (!je) return false;
    if (je.sp >= spNow) return this.reverseTo(e);
    const first = seq - this.jcount;
    while (e > first) { e--; je = this.jget(e); if (!je || je.sp >= spNow) break; }
    return this.reverseTo(e);
  }
  stepBackOut() {
    const seq = this.seq, spNow = this.cpu.sp;
    let e = seq - 1, je = this.jget(e);
    const first = seq - this.jcount;
    while (e > first && je && je.sp <= spNow) { e--; je = this.jget(e); }
    return this.reverseTo(e);
  }
  // обратный run: предыдущее срабатывание брейкпоинта в журнале (условия проверяются в прошлом состоянии)
  reverseRun() {
    let e = this.seq - 1;
    const first = this.seq - this.jcount;
    const oldest = this.snaps.length >= this.snapMax ? this.snaps[0] : null;   // snapshot() при полном кольце вытеснит его — вернём
    const cur = this.snapshot();
    this.snaps.pop();                                   // текущее состояние — вне кольца
    const snaps0 = this.snaps, count0 = this.jcount;
    const undo = () => { this.restore(cur); this.snaps = oldest ? [oldest, ...this.snaps] : this.snaps; this.jcount = count0; this.nextSnap = cur.seq + SNAP_EVERY; };
    while (e >= first) {
      const je = this.jget(e);
      const b = je && this.bps.get(je.phys);
      if (b && b.enabled !== false && !b.temp) {
        this.reverseTo(e);
        let ok = false;
        try { ok = !b.cond || !!this.eval(b.cond); } catch { ok = false; }
        if (ok) { this.detail = T("обратно к срабатыванию bp #{0}", (b.id)); return true; }
        undo();
      }
      e--;
    }
    undo();
    this.log(T('в журнале нет срабатываний брейкпоинтов'), 'warn');
    return false;
  }

  // ---------- watches / журнал консоли ----------
  setWatches(list) {
    this.watches = list.map(expr => ({ expr, values: [] }));
    this.updateWatches();
  }
  updateWatches() {
    this.watchValues = this.watches.map(w => {
      let v;
      try { v = this.eval(w.expr); } catch (e) { v = null; }
      if (v !== null) { w.values.push(v); if (w.values.length > 96) w.values.shift(); }
      return { expr: w.expr, value: v, history: w.values };
    });
  }
  log(text, kind = 'out') {
    const lines = String(text).split('\n');
    for (const l of lines) this.consoleOut.push({ t: kind, s: l });
    if (this.consoleOut.length > 500) this.consoleOut.splice(0, this.consoleOut.length - 500);
  }
  traceLine() {
    const c = this.cpu, f = this.trace.filter;
    const pg = this.m.map[c.pc >> 14], off = c.pc & (PAGE - 1);
    if (f && ((f.page !== undefined && f.page !== pg) || (f.from !== undefined && (c.pc < f.from || c.pc > f.to)))) { if (this.traceN > 0) this.traceN--; return; }
    const d = decode(c.pc, a => this.m.mem[this.physOf(a)]);
    const line = `${c.frame.toString().padStart(6)} ${c.t.toString().padStart(5)} #${(this.seq).toString().padStart(8)}  ${this.fmtPhys(this.physOf(c.pc))}  AF=${hex(c.a << 8 | c.f)} BC=${hex(c.b << 8 | c.c)} DE=${hex(c.d << 8 | c.e)} HL=${hex(c.h << 8 | c.l)} IX=${hex(c.ix)} IY=${hex(c.iy)} SP=${hex(c.sp)}  ${fmtText(d, { label: a => this.symbols.label(this.pageOf(a), a) })}`;
    if (this.trace.on) {
      this.trace.lines.push(line);
      this.trace.count++;
      if (this.trace.lines.length > 6000) { const cut = this.trace.lines.length - 4000; this.trace.lines.splice(0, cut); this.trace.first += cut; }
    }
    if (this.traceN > 0) { this.log(line, 'trace'); this.traceN--; }
  }
  setTrace(on, filter) { this.trace.on = !!on; this.trace.filter = filter || null; this.trace.lines.length = 0; this.trace.first = 0; this.trace.count = 0; }
  setCdLog(on) { this.cdOn = !!on; this.cdVersion++; }
  // пересоздать массивы после смены модели машины
  relayout() {
    const n = this.m.mem.length;
    this.bpMask = new Uint8Array(n); this.wpMask = new Uint8Array(n);
    this.hits = new Uint32Array(n); this.ts = new Float64Array(n); this.cd = new Uint8Array(n);
    this.ramBytes = this.m.ramPages * PAGE;
    this.wrBits = [0, 1, 2, 3].map(() => new Uint32Array(this.ramBytes >> 5));
    this.snaps = []; this.nextSnap = 0; this.jcount = 0;
    this.snapMax = Math.max(4, Math.min(64, Math.floor(SNAP_BUDGET / this.ramBytes)));
    this.rebuildMasks();
    this.cdVersion++;
    this.memSnap = null;
  }

  // сброс после загрузки снапшота/сброса машины: журнал, снапшоты, профайлер, слоты, трасса
  afterLoad() {
    this.pause();
    this.entryArm = false;
    this.seq = 0; this.mt = 0; this.jcount = 0; this.snaps = []; this.nextSnap = 0;
    this.hits.fill(0); this.ts.fill(0); this.totalTs = 0;
    this.pendingStop = null; this.stopMode = null; this.clearTempBp();
    this.cd.fill(0); this.cdVersion++;
    this.wrBits.forEach(b => b.fill(0));
    this.slots.fill(null); this.slotBps.fill(null);
    this.memSnap = null; this.hotCache = null;
    this.trace.lines.length = 0; this.trace.count = 0; this.trace.first = 0; this.traceN = 0;
    this.yielded = false;
  }

  // ---------- смена модели машины ----------
  // ОЗУ сохраняется (страницы общие), брейкпоинты/вотчи переносятся: ОЗУ — как есть, ПЗУ — по номеру слота, TR-DOS — в TR-DOS
  setMachine(id) {
    if (!PROFILES[id]) throw new Error(T('неизвестная модель «') + id + '»');
    const m = this.m;
    if (id === m.prof.id) { this.log(T("уже {0}", (m.prof.name))); return false; }
    const oldBase = m.romBase, oldRam = m.ramPages, oldTrdos = m.trdosPage;
    const oldBps = [...this.bps.values()], oldWps = [...this.wps.values()];
    const uniqWps = []; const seenW = new Set();
    for (const w of oldWps) { if (!seenW.has(w.id)) { seenW.add(w.id); uniqWps.push(w); } }
    this.pause();
    this.bps.clear(); this.wps.clear(); this.tempBp = null;
    const from = m.prof.name;
    m.setProfile(id);
    for (let i = 0; i < this.slots.length; i++) if (this.slots[i] && this.slots[i].ram.length > m.ramPages * PAGE) { this.slots[i] = null; if (this.slotBps) this.slotBps[i] = null; }
    // страница старой модели → новой: общее ОЗУ — та же; TR-DOS — в TR-DOS; слот ПЗУ — по номеру слота; банк ОЗУ, которого нет, — -1
    const np = pg => pg < Math.min(oldRam, m.ramPages) ? pg : oldTrdos >= 0 && pg === oldTrdos ? (m.trdosPage >= 0 ? m.trdosPage : -1)
      : pg >= oldBase && m.romBase + (pg - oldBase) < m.romBase + m.romCount ? m.romBase + (pg - oldBase) : -1;
    let dropped = 0;
    for (const b of oldBps) {
      if (b.temp) continue;
      const pg = np(b.page);
      if (pg < 0) { dropped++; continue; }
      const phys = this.phys(pg, b.addr);
      this.bps.set(phys, { ...b, page: pg, phys });            // phys — тоже новый: иначе консоль и ответы «bp add» показывают старый
    }
    for (const w of uniqWps) {
      const pg = np(w.page);
      if (pg < 0) { dropped++; continue; }
      // тот же объект во всех адресах диапазона; id и enabled — прежние (UI включает/выключает и удаляет вотчпоинт по id)
      const nw = { ...w, page: pg };
      this.wps.set(this.phys(pg, nw.addr), nw);
      for (let i = 1; i < Math.max(1, nw.len); i++) this.wps.set(this.phys(pg, nw.addr + i), nw);
      if (nw.id >= this.bpNextId) this.bpNextId = nw.id + 1;
    }
    // номера id не должны пойти заново
    this.relayout();
    this.syncRomLabels();
    m.applyMap(); m.updateCont(); m.dirtyAll();
    m.needRender = true;
    this.stopDetail = null;
    this.stop('machine');
    this.detail = `${from} → ${m.prof.name}`;
    this.log(T("модель: {0} → {1}{2}", (from), (m.prof.name), (dropped ? T(", удалено брейкпоинтов вне ПЗУ: {0}", (dropped)) : '')));
    return true;
  }

  // ---------- анализ для UI ----------
  profileInfo() {
    const m = this.m, P = m.prof;
    return { id: P.id, name: P.name, short: P.short, ramPages: P.ramPages, ramKb: P.ramKb, romCount: P.roms.length, romBase: m.romBase, frameT: P.frameT, lines: P.lines,
      screenLine: P.screenLine, intLen: P.intLen, hasAy: m.hasAy, paging: P.paging, hasTrdos: m.trdosPage >= 0, trdosOn: !!m.trdosOn, missingRoms: m.missingRoms, standInRoms: m.standInRoms,
      contention: m.contention && P.contention, ayHz: P.ayHz, cpuHz: P.cpuHz };
  }
  // карта кода/данных для текущей карты памяти + профиль (hits/heat по логическим адресам)
  analysis(map, opts = {}) {
    const N = this.m.mem.length;
    const exec = new Uint8Array(N >> 3);
    for (let p = 0; p < N; p++) if (this.hits[p]) exec[p >> 3] |= 1 << (p & 7);
    // кандидаты в код после ret/jp/halt — метки пользователя и из .sym, но не встроенные имена $5B00–$5CB5 (рутины
    // редактора 128K в ОЗУ и системные переменные): это по большей части данные, и от них обход расходился по ним как по коду
    const labels = this.symbols.list.filter(s => !s.sys && s.value >= 0x4000 && s.value < 0x10000).map(s => s.value);
    const toLogical = p => { const w = map.indexOf(p >> PAGE_SHIFT); return w >= 0 ? (w << PAGE_SHIFT) | (p & (PAGE - 1)) : -1; };
    const forceCode = (opts.forceCode || []).map(toLogical).filter(a => a >= 0);
    const forceData = (opts.forceData || []).map(toLogical).filter(a => a >= 0);
    // строки листинга, чьи байты совпали с памятью: мнемоника → код, иначе (db/dw/ds/выравнивание) → данные
    // у sjasmplus метка стоит в отдельной колонке без двоеточия («START   di») — мнемоника может быть вторым словом
    const matched = this.symbols.matchedLines(map, this.m.mem), lstData = [], isMn = w => MNEMONICS.has((w || '').toLowerCase());
    const lstCode = new Set();
    for (const [la, l] of matched) {
      const w = l.text.trim().replace(/^[.\w@$]+:\s*/, '').split(/[\s(,]+/);
      if (isMn(w[0]) || isMn(w[1])) { forceCode.push(la); lstCode.add(la); }
    }
    for (const [la, l] of matched) {
      if (lstCode.has(la)) continue;
      for (let i = 0, n = l.run || l.bytes.length; i < n; i++) {                      // строка с «...» — вся до следующей строки
        if (lstCode.has(la + i)) break;                                               // внутри оказалась строка-команда — длина определена неверно
        forceData.push(la + i); lstData.push(la + i);
      }
    }
    // память ссылок по банкам-источникам: код банка, которого сейчас нет в окнах, не анализируется — но банк, пока он не
    // выведен, и не меняется, и его вызовы/переходы не должны пропадать из листинга остальных банков при каждом
    // переключении (так работают все демо: диспетчер банков сам меняет карту). Запись: [цель, источник, kind, wrev банка цели]
    const memo = this.xrMemo || (this.xrMemo = new Map()), romBase = this.m.romBase, seeds = [this.cpu.pc, ...opts.seeds || []];
    for (const arr of memo.values()) for (let i = 0; i < arr.length; i += 4) {
      if (arr[i + 2] > XR.jcc || map.includes(arr[i + 1] >> PAGE_SHIFT)) continue;      // цели вызовов/переходов из невыведенных банков
      const tp = arr[i] >> PAGE_SHIFT, w = map.indexOf(tp);
      if (w >= 0 && tp < romBase && this.m.wrev[tp] === arr[i + 3]) seeds.push((w << PAGE_SHIFT) | (arr[i] & (PAGE - 1)));   // вход в код выведенного банка — содержимое его с тех пор не менялось
    }
    const r = analyze(this.m.mem, map, { seeds, labels: [...new Set(labels)], executed: exec, forceCode, forceData, calc28: this.romCalc.has(map[0]), romBase });
    for (const a of lstData) { r.data[a >> 3] |= 1 << (a & 7); r.code[a >> 3] &= ~(1 << (a & 7)); r.bytes[a >> 3] &= ~(1 << (a & 7)); }
    // code/data logger: исполнявшееся — код; читавшееся/писавшееся как данные — данные
    const cd = this.cdOn ? new Uint8Array(4 * PAGE) : null;
    if (cd) for (let w = 0; w < 4; w++) {
      const pg = map[w], base = pg * PAGE, la0 = w * PAGE;
      cd.set(this.cd.subarray(base, base + PAGE), la0);
      for (let off = 0; off < PAGE; off++) {
        const c = cd[la0 + off];
        if (!c) continue;
        if (c & 1) { r.code[la0 + off >> 3] |= 1 << ((la0 + off) & 7); }
        else if (c & 6) { r.data[la0 + off >> 3] |= 1 << ((la0 + off) & 7); r.code[la0 + off >> 3] &= ~(1 << ((la0 + off) & 7)); r.bytes[la0 + off >> 3] &= ~(1 << ((la0 + off) & 7)); }
      }
    }
    // ссылки банков текущей карты — только что посчитанные; остальных — из памяти
    const xrefsTo = new Map();
    const addX = (tp, src, k) => { if (!xrefsTo.has(tp)) xrefsTo.set(tp, []); xrefsTo.get(tp).push(src, k); };
    for (let w = 0; w < 4; w++) memo.delete(map[w]);
    for (const arr of memo.values()) for (let i = 0; i < arr.length; i += 4) addX(arr[i], arr[i + 1], arr[i + 2]);
    const wrev = this.m.wrev;
    for (const [tp, v] of r.xrefsTo) for (let i = 0; i < v.length; i += 2) {
      addX(tp, v[i], v[i + 1]);
      const pg = v[i] >> PAGE_SHIFT;
      if (pg < romBase) { if (!memo.has(pg)) memo.set(pg, []); memo.get(pg).push(tp, v[i], v[i + 1], tp < romBase ? wrev[tp >> PAGE_SHIFT] : 0); }   // ОЗУ-банк может уйти из окон — запоминаем
    }
    r.xrefsTo = xrefsTo;
    // цели вызовов из памяти — тоже функции: иначе список функций банка зависел бы от того, чьи вызовы сейчас видны
    const fnSet = new Set(r.funcs);
    for (const arr of memo.values()) for (let i = 0; i < arr.length; i += 4) if (arr[i + 2] === XR.call) { const w = map.indexOf(arr[i] >> PAGE_SHIFT); if (w >= 0) fnSet.add((w << PAGE_SHIFT) | (arr[i] & (PAGE - 1))); }
    r.funcs = [...fnSet].sort((a, b) => a - b);
    // сериализация xrefs: Map → массивы
    const xrTo = [], xrFrom = [];
    for (const [k, v] of r.xrefsTo) { if (!v.length) continue; xrTo.push(k, v.length, ...v); }
    for (const [k, v] of r.xrefsFrom) { if (!v.length) continue; xrFrom.push(k, v.length, ...v); }
    // профиль: попадания (насыщение 65535) и «тепло» (корень из тактов, максимум = 255) по логическим адресам
    const hits = new Uint16Array(65536), heat = new Uint8Array(65536);
    let maxTs = 0;
    for (let w = 0; w < 4; w++) { const base = map[w] * PAGE; for (let off = 0; off < PAGE; off++) if (this.ts[base + off] > maxTs) maxTs = this.ts[base + off]; }
    const k = maxTs > 0 ? 255 / Math.sqrt(maxTs) : 0;
    for (let w = 0; w < 4; w++) {
      const base = map[w] * PAGE, la0 = w * PAGE;
      for (let off = 0; off < PAGE; off++) { const t = this.ts[base + off]; hits[la0 + off] = Math.min(65535, this.hits[base + off]); heat[la0 + off] = t > 0 ? Math.min(255, (Math.sqrt(t) * k) | 0) : 0; }
    }
    return { map: r.map, code: r.code, bytes: r.bytes, data: r.data, rw: r.rw, funcs: r.funcs, xrTo: Int32Array.from(xrTo), xrFrom: Int32Array.from(xrFrom),
      hits, heat, totalTs: this.totalTs, cd, cdVersion: this.cdVersion };
  }
  // топ по тактам (для вкладки Hot); page — только один банк
  hot(n = 40, page) {
    const out = [];
    const from = page !== undefined ? page * PAGE : 0, to = page !== undefined ? from + PAGE : this.m.mem.length;
    const step = 1;
    for (let p = from; p < to; p++) if (this.ts[p] > 0) out.push(p);
    out.sort((a, b) => this.ts[b] - this.ts[a]);
    return out.slice(0, n).map(p => ({ phys: p, hits: this.hits[p], ts: this.ts[p], text: this.disasmAt(p) }));
  }
  // наблюдавшиеся аргументы вызова: регистры перед инструкцией call, приведшей на вход функции
  callArgs(phys, max = 12) {
    const seen = new Map();
    let n = 0;
    for (let e = this.seq - this.jcount + 1; e < this.seq; e++) {
      const j = this.jget(e), p = this.jget(e - 1);
      if (!j || !p || j.phys !== phys) continue;
      n++;
      const key = [p.af >> 8, p.bc, p.de, p.hl, p.ix, p.iy].join(',');
      const rec = seen.get(key) || { n: 0, a: p.af >> 8, f: p.af & 255, bc: p.bc, de: p.de, hl: p.hl, ix: p.ix, iy: p.iy, from: p.phys };
      rec.n++;
      seen.set(key, rec);
    }
    return { calls: n, distinct: seen.size, args: [...seen.values()].sort((a, b) => b.n - a.n).slice(0, max) };
  }
  // поиск в памяти: { pages | 'ram', type: bytes|u8|i8|u16|i16|text, value, compare, prev, limit }
  search(sp) {
    const m = this.m, out = [], limit = sp.limit || 3000, cmp = sp.compare || 'eq', type = sp.type || 'u8';
    const pages = !sp.pages || sp.pages === 'ram' ? null : sp.pages.filter(p => p >= 0 && p < m.ramPages);
    const inPages = p => !pages || pages.includes(p);
    const mem = m.mem, width = type === 'bytes' ? sp.value.length : (type === 'u16' || type === 'i16') ? 2 : 1;
    const read = (phys, ty, w) => {
      if (phys + w > mem.length) return null;
      if (ty === 'bytes') return mem.subarray(phys, phys + w);
      const lo = mem[phys];
      if (ty === 'u8') return lo;
      if (ty === 'i8') return lo << 24 >> 24;
      const u = lo | mem[phys + 1] << 8;
      return ty === 'u16' ? u : u << 16 >> 16;
    };
    const valAt = phys => read(phys, type, width);
    const txt = type === 'text' ? String(sp.value).toLowerCase() : null;
    const okv = (a, b, ty = type) => {
      if (ty === 'bytes') {
        let eq = true;
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { eq = false; break; }
        return cmp === 'ne' || cmp === 'changed' || cmp === 'diff' ? !eq : eq;
      }
      if (cmp === 'eq') return a === b;
      if (cmp === 'ne' || cmp === 'changed' || cmp === 'diff') return a !== b;
      if (cmp === 'same') return a === b;
      if (cmp === 'gt') return a > b;
      if (cmp === 'lt') return a < b;
      if (cmp === 'ge') return a >= b;
      if (cmp === 'le') return a <= b;
      if (cmp === 'incby') return a - b === sp.delta;
      if (cmp === 'decby') return b - a === sp.delta;
      return false;
    };
    if (sp.prev) {
      for (const e of sp.prev) {
        if (!inPages(e.phys >> PAGE_SHIFT)) continue;
        const ty = e.type || type, w = ty === 'bytes' ? e.val.length : (ty === 'u16' || ty === 'i16') ? 2 : 1;
        const v = read(e.phys, ty, w);
        if (v === null) continue;
        if (okv(v, e.val, ty)) out.push({ phys: e.phys, val: ty === 'bytes' ? Array.from(v) : v, type: ty });
        if (out.length >= limit) break;
      }
      return { results: out, total: out.length, limit };
    }
    for (let p = 0; p < m.ramPages; p++) {
      if (!inPages(p)) continue;
      const base = p * PAGE;
      if (type === 'text') {
        const low = new Uint8Array(PAGE);
        for (let i = 0; i < PAGE; i++) low[i] = mem[base + i] | 32;
        for (let i = 0; i + txt.length <= PAGE; i++) {
          let ok = true;
          for (let k = 0; k < txt.length; k++) if (String.fromCharCode(low[i + k]) !== txt[k]) { ok = false; break; }
          if (ok) { out.push({ phys: base + i, val: sp.value, type }); if (out.length >= limit) break; }
        }
        continue;
      }
      const end = PAGE - width;
      for (let off = 0; off <= end; off++) {
        const v = valAt(base + off);
        if (v === null) continue;
        if (okv(v, type === 'bytes' ? sp.value : +sp.value)) out.push({ phys: base + off, val: type === 'bytes' ? Array.from(v) : v, type });
        if (out.length >= limit) break;
      }
      if (out.length >= limit) break;
    }
    return { results: out, total: out.length, limit };
  }
  // снимок памяти и разница с ним: [{ page, from, to }] (полуоткрытые диапазоны в смещениях страницы)
  memMark() { this.memSnap = this.m.mem.slice(0, this.ramBytes); return this.ramBytes; }
  memDiff(maxRanges = 4000) {
    const mk = this.memSnap, m = this.m.mem, out = [];
    if (!mk) return null;
    let total = 0;
    for (let p = 0; p < this.m.ramPages; p++) {
      const base = p * PAGE;
      let i = 0;
      while (i < PAGE) {
        if (mk[base + i] === m[base + i]) { i++; continue; }
        const from = i;
        while (i < PAGE && (mk[base + i] !== m[base + i] || (i + 1 < PAGE && mk[base + i + 1] !== m[base + i + 1] && i - from < 3))) i++;
        out.push({ page: p, from, to: i });
        total += i - from;
        if (out.length >= maxRanges) return { ranges: out, total, truncated: true };
      }
    }
    return { ranges: out, total, truncated: false };
  }
  // ---------- савстейты (слоты в памяти worker'а) ----------
  slotSave(i) {
    this.pause();
    this.slots[i] = this.snapshot();
    this.slotBps[i] = [...this.bps.values()].map(b => ({ ...b }));
    const s = this.slots[i];
    return { i, seq: s.seq, frame: s.frame, pc: s.regs.pc };
  }
  // новый сеанс: ОЗУ чистое (ПЗУ не трогаем), все страницы — изменённые
  clearRam() {
    this.m.mem.fill(0, 0, this.m.ramPages * PAGE);
    this.m.dirtyAll();
    this.m.needRender = true;
  }
  // запись в память из консоли: страницы ОЗУ помечаются изменёнными (иначе зеркало в UI не обновится)
  pokeBytes(page, addr, bytes) {
    const m = this.m;
    for (let i = 0; i < bytes.length; i++) {
      const ph = this.phys(page, addr + i);
      m.mem[ph] = bytes[i];
      if (ph >= 0 && ph < m.ramPages * PAGE) m.touchPage(ph >> PAGE_SHIFT);
    }
    m.needRender = true;
  }
  slotLoad(i) {
    const s = this.slots[i];
    if (!s) return null;
    if (s.ram.length > this.m.ramPages * PAGE) throw new Error(T("слот от машины с большим ОЗУ ({0} банков, у текущей {1}) — сохраните заново", (s.ram.length / PAGE), (this.m.ramPages)));

    const oldSeq = this.seq, oldCount = this.jcount;
    this.pause();
    this.clearTempBp();
    this.restore(s);
    this.jcount = Math.max(0, oldCount - Math.max(0, oldSeq - s.seq));
    this.snaps = this.snaps.filter(sn => sn.seq <= s.seq);
    this.stopDetail = null;
    this.stop('slot');
    this.detail = T("савстейт {0}", (i));
    this.m.needRender = true;
    return { i, seq: s.seq, frame: s.frame, pc: s.regs.pc };
  }
  // регистры в формате Z80-снапшота (для экспорта .z80)
  z80Regs() {
    const c = this.cpu;
    return { A: c.a, F: c.f, B: c.b, C: c.c, D: c.d, E: c.e, H: c.h, L: c.l, A2: c.a2, F2: c.f2, B2: c.b2, C2: c.c2, D2: c.d2, E2: c.e2, H2: c.h2, L2: c.l2,
      IX: c.ix, IY: c.iy, SP: c.sp, PC: c.pc, I: c.i, R: c.r, IFF1: c.iff1, IFF2: c.iff2, IM: c.im, border: this.m.border & 7, p7: this.m.port7ffd, p1ffd: this.m.port1ffd };
  }

  // ---------- состояние для UI ----------
  state(withMem) {
    const c = this.cpu, m = this.m;
    const wps = [];
    const seen = new Set();
    for (const w of this.wps.values()) { if (!seen.has(w.id)) { seen.add(w.id); wps.push({ id: w.id, page: w.page, addr: w.addr, len: w.len, rw: w.rw, cond: w.cond }); } }
    let mem = null, memPages = null;
    if (withMem) {                                    // только изменившиеся страницы
      memPages = [];
      for (let p = 0; p < m.ramPages; p++) if (m.dirty[p]) { m.dirty[p] = 0; memPages.push(p); }
      if (memPages.length) { const arr = new Uint8Array(memPages.length * PAGE); memPages.forEach((p, i) => arr.set(m.mem.subarray(p * PAGE, (p + 1) * PAGE), i * PAGE)); mem = arr.buffer; }
    }
    return {
      running: this.running, reason: this.reason, detail: this.detail, seq: this.seq, jcount: this.jcount, jfirst: this.seq - this.jcount,
      canBack: this.canGoBack(), speed: this.speed,
      profile: this.profileInfo(),
      regs: c.regs(), t: c.t, frame: c.frame, frames: m.frames, mt: this.mt,
      map: Array.from(m.map), port7ffd: m.port7ffd, port1ffd: m.port1ffd, border: m.border, ulaLast: m.ulaLast,
      ay: Array.from(m.ay.regs), aySel: m.ay.sel, keys: Array.from(m.keys),
      pcPhys: this.physOf(c.pc), page: this.m.map[c.pc >> 14],
      bps: [...this.bps.values()].map(b => ({ id: b.id, page: b.page, addr: b.addr, cond: b.cond, hits: b.hits || 0, enabled: b.enabled !== false, log: b.log, temp: !!b.temp, countMode: b.countMode, countN: b.countN, ignore: b.ignore || 0 })),
      portBps: this.portBpList(),
      wps, watches: this.watchValues, totalTs: this.totalTs,
      wr: this.writeBitmap(), portLog: this.recentPorts(48),
      cdOn: this.cdOn, cdVersion: this.cdOn ? this.cdVersion : 0,
      trace: { on: this.trace.on, count: this.trace.count, first: this.trace.first },
      slots: this.slots.map(s => s ? { seq: s.seq, frame: s.frame, pc: s.regs.pc } : null),
      mem, memPages,
    };
  }

  // тепловая карта: байты, записанные за последние ~4 кадра → битовая карта
  writeBitmap() {
    const out = new Uint8Array(this.ramBytes >> 3);
    const b0 = this.wrBits[0], b1 = this.wrBits[1], b2 = this.wrBits[2], b3 = this.wrBits[3];
    for (let p = 0; p < this.ramBytes; p++) if ((b0[p >> 5] | b1[p >> 5] | b2[p >> 5] | b3[p >> 5]) >> (p & 31) & 1) out[p >> 3] |= 1 << (p & 7);
    return out;
  }
  recentPorts(n) {
    const out = [];
    const total = this.portLogN;
    for (let i = Math.max(0, total - n); i < total; i++) {
      const v = this.portLog[i & 1023];
      out.push({ port: v & 0xFFFF, val: v >> 16 & 255, rd: !!(v >> 24 & 1), frame: v >> 25 & 127 });
    }
    return out;
  }

  // ---------- консоль ----------
  command(line) {
    const out = [];
    const say = s => out.push(String(s));
    const s = line.trim().replace(/,(?=\s|$)/g, '');          // «peek $bf80, 4» — запятые-разделители не обязательны
    if (!s) return out;
    const parts = s.match(/(?:[^\s"]+|"[^"]*")+/g).map(p => p.replace(/^"|"$/g, ''));
    const cmd = parts[0].toLowerCase();
    const arg = i => parts[i];
    const expr = i => { if (parts[i] === undefined) throw new Error(T('нужен аргумент')); return this.eval(parts.slice(i).join(' ')); };
    const count = (i, dflt) => { const n = parts[i] === undefined ? dflt : +this.eval(parts[i]); if (!(n >= 0)) throw new Error(T('нужно неотрицательное число')); return Math.min(n, 0x10000); };   // число байт/строк
    const addrOf = i => {                                  // адрес из аргумента: выражение/метка + необязательная страница "bankN:"/"romN:"
      const a = parts[i];
      if (a === undefined) throw new Error(T('нужен адрес'));
      const m = /^(?:(\d+|rom\d+|r\d+):)?(.+)$/i.exec(a);
      const v = this.eval(m[2]) & 0xFFFF;
      let page;
      if (m[1] === undefined) {
        // метка с известным банком → её банк, иначе текущая карта
        const sym = this.symbols.resolve(m[2]);
        page = sym && sym.pages && sym.pages.length ? sym.pages[0] : v < 0x4000 ? this.m.map[0] : this.pageOf(v);
      } else if (/r/i.test(m[1])) page = this.m.romBase + +m[1].replace(/\D/g, '');
      else page = +m[1];
      const addr = page >= this.m.romBase ? v & (PAGE - 1) : page === 5 ? (v & (PAGE - 1)) | 0x4000 : page === 2 && v >= 0x8000 && v < 0xC000 ? v : (v & (PAGE - 1)) | 0xC000;
      return { page, addr };
    };
    try {
      switch (cmd) {
        case 'help':
          say(T('команды: run r pause p stop step s [n] next n finish out back [n] rback frame runto <addr> | here'));
          say(T('  bp <addr|метка> [условие] | bpd <id|addr> | bpc | bl | wp <addr> [len] [r|w|rw] [условие] | wpc'));
          say(T('  regs | set <рег>=<expr> | poke <addr> <байты> | fill <addr> <len> <val> | peek <addr> [n] | dump <addr> [n] [bank]'));
          say(T('  a <addr> "инструкция" | sym <имя|метка> | watch <expr> | unwatch | profile [reset|top N] | trace [n] | history [n] | goto <n>'));
          say('  speed <%>|max | bank <n> | mem | save | cls | machine [id] | models');
          say(T('  portbp <порт> [r|w|rw] [условие] | pbl | pbdc — порт; raster <строка> [такт] | tbreak <такт> — растровые остановки'));
          say(T('  cdlog [on|off|clear] — журнал код/данные; trace on|off [страница] [от-до]; slot <0-9> save|load | slots'));
          say(T('  find <u8|u16|i8|i16|text|hex> <значение> [compare] | mark | diff | hot [n] | callargs <addr>'));
          break;
        case 'nmi': { const r = this.m.nmi(); say(T("NMI: {0}", (r === 'deferred' ? T('запрос ждёт выборки команды из ОЗУ (Scorpion)') : 'ok'))); break; }   // кнопка NMI/MAGIC
        case 'run': case 'r': this.resume(); say('run'); break;
        case 'pause': case 'p': case 'stop': this.pause(); say('pause'); break;
        case 'step': case 's': { const n = parts[1] ? +parts[1] : 1; for (let i = 0; i < n; i++) this.stepInto(); say(this.stopLine()); break; }
        case 'next': case 'n': this.stepOver(); break;
        case 'finish': case 'out': this.stepOut(); break;
        case 'back': { const n = parts[1] ? +parts[1] : 1; if (!this.stepBack(n)) say(T('некуда откатываться')); else say(this.stopLine()); break; }
        case 'rback': if (!this.stepBackOver()) say(T('некуда')); break;
        case 'rout': if (!this.stepBackOut()) say(T('некуда')); break;
        case 'rrun': if (!this.reverseRun()) say(T('не найдено')); break;
        case 'frame': this.stepFrame(); break;
        case 'int': case 'interrupt': this.stepInt(); break;             // до следующего прерывания
        case 'runto': case 'rt': {
          if (parts[1] === 'here') { this.runTo(this.pageOf(this.cpu.pc), this.cpu.pc); break; }
          const a = addrOf(1); this.runTo(a.page, a.addr); break;
        }
        case 'bp': case 'b': {
          const a = addrOf(1);
          const rest = parts.slice(2);
          let cond = null, log = null;
          const li = rest.findIndex(p => p === 'log');
          if (li >= 0) { log = rest.slice(li + 1).join(' '); rest.length = li; }
          if (rest.length) cond = rest.join(' ');
          this.checkCond(cond);
          const bp = this.setBp({ page: a.page, addr: a.addr, cond, log, hits: 0, enabled: true });
          say(`bp #${bp.id} @ ${this.fmtPhys(bp.phys)}${cond ? T(' если ') + cond : ''}${log ? ' log: ' + log : ''}`);
          break;
        }
        case 'bpc': this.clearBps(); say(T('все bp удалены')); break;
        case 'bpd': case 'bc': {
          if (parts[1] === undefined || parts[1] === 'all') { this.clearBps(); say(T('все bp удалены')); break; }
          if (/^\d+$/.test(parts[1]) && this.bps.size && [...this.bps.values()].some(b => b.id === +parts[1])) { this.delBp(+parts[1]); say(T('удалён')); break; }
          const a = addrOf(1); const p = this.phys(a.page, a.addr); this.bps.delete(p); this.rebuildMasks(); say(T('удалён ') + this.fmtPhys(p)); break;
        }
        case 'bl': {
          if (!this.bps.size) say(T('брейкпоинтов нет'));
          for (const b of this.bps.values()) say(`#${b.id} ${this.fmtPhys(b.phys)} ${b.enabled === false ? 'off' : ''} hits=${b.hits || 0}${b.cond ? T(' если ') + b.cond : ''}${b.log ? ' log ' + b.log : ''}`);
          break;
        }
        case 'wp': {
          const a = addrOf(1);
          const len = parts[2] && /^\d+$/.test(parts[2]) ? +parts[2] : 1;
          const rw = /^(r|w|rw)$/i.test(parts[3] || '') ? parts[3].toLowerCase() : 'rw';
          const cond = parts.slice(rw === (parts[3] || '').toLowerCase() ? 4 : 3).join(' ') || null;
          this.checkCond(cond);
          this.addWp(a.page, a.addr, len, rw, cond);
          say(`wp ${this.fmtPhys(this.phys(a.page, a.addr))} len=${len} ${rw}${cond ? T(' если ') + cond : ''}`);
          break;
        }
        case 'wpc': this.wps.clear(); this.rebuildMasks(); say(T('watchpoints очищены')); break;
        case 'regs': {
          const c = this.cpu;
          say(`AF=${hex(c.a << 8 | c.f)} BC=${hex(c.b << 8 | c.c)} DE=${hex(c.d << 8 | c.e)} HL=${hex(c.h << 8 | c.l)}  AF'=${hex(c.a2 << 8 | c.f2)} BC'=${hex(c.b2 << 8 | c.c2)} DE'=${hex(c.d2 << 8 | c.e2)} HL'=${hex(c.h2 << 8 | c.l2)}`);
          say(`IX=${hex(c.ix)} IY=${hex(c.iy)} SP=${hex(c.sp)} PC=${hex(c.pc)} (${this.fmtPhys(this.physOf(c.pc))})  I=${hex(c.i, 2)} R=${hex(c.r, 2)} IM=${c.im} IFF=${c.iff1}${c.iff2} ${flags(c.f)}${c.halted ? ' HALT' : ''}`);
          say(this.m.has7ffd ? T("T={0} кадр={1} 7FFD={2} банк={3} экран={4}{5}", (c.t), (c.frame), (hex(this.m.port7ffd, 2)), (this.m.port7ffd & 7), ((this.m.port7ffd >> 3) & 1 ? 7 : 5), (this.m.has1ffd ? ' 1FFD=' + hex(this.m.port1ffd, 2) : '')) : T("T={0} кадр={1} карта: {2}", (c.t), (c.frame), (this.m.map.join(','))));
          break;
        }
        case 'set': {
          const m = /^([a-z'_]+)\s*=\s*(.+)$/i.exec(parts.slice(1).join(' '));
          if (!m) throw new Error(T('формат: set pc = $8000'));
          const v = this.eval(m[2]) & 0xFFFF;
          const k = m[1].toLowerCase();
          const c = this.cpu;
          const R = { a: 'a', f: 'f', b: 'b', c: 'c', d: 'd', e: 'e', h: 'h', l: 'l', ix: 'ix', iy: 'iy', sp: 'sp', pc: 'pc', i: 'i', r: 'r' };
          const P = { af: ['a', 'f'], bc: ['b', 'c'], de: ['d', 'e'], hl: ['h', 'l'], "af'": ['a2', 'f2'], "bc'": ['b2', 'c2'], "de'": ['d2', 'e2'], "hl'": ['h2', 'l2'] };
          if (R[k]) c[R[k]] = k === 'ix' || k === 'iy' || k === 'sp' || k === 'pc' ? v : v & 255;
          else if (P[k]) { c[P[k][0]] = v >> 8; c[P[k][1]] = v & 255; }
          else if (k === 'im') c.im = v & 3;
          else if (k === 'iff1' || k === 'iff') c.iff1 = v ? 1 : 0;
          else if (k === 'iff2') c.iff2 = v ? 1 : 0;
          else throw new Error(T('неизвестный регистр ') + m[1]);
          say(`${m[1]} = ${hex(v)}`);
          break;
        }
        case 'poke': {
          const a = addrOf(1);
          const bytes = parts.slice(2).map(x => this.eval(x) & 255);
          this.pokeBytes(a.page, a.addr, bytes);
          say(T("{0} байт → {1}", (bytes.length), (this.fmtPhys(this.phys(a.page, a.addr)))));
          break;
        }
        case 'fill': {
          const a = addrOf(1), len = count(2, 0), v = this.eval(parts[3]) & 255;
          this.pokeBytes(a.page, a.addr, new Uint8Array(len).fill(v));
          say(T("fill {0} байт {1}", (len), (hex(v, 2))));
          break;
        }
        case 'peek': { const a = addrOf(1); const n = count(2, 1); for (let i = 0; i < n; i += 8) { let l = `${this.fmtPhys(this.phys(a.page, a.addr + i))}: `; for (let k = 0; k < 8 && i + k < n; k++) l += hex(this.m.mem[this.phys(a.page, a.addr + i + k)], 2) + ' '; say(l); } break; }
        case 'dump': case 'd': { const a = addrOf(1); const n = count(2, 64); this.dumpTo(a.page, a.addr & ~15, n, say); break; }
        case 'disasm': case 'u': {
          const a = addrOf(1), n = count(2, 16);
          const page = a.page, base = (a.addr & 0xC000) || (page === 5 ? 0x4000 : 0xC000);
          const rd = x => this.m.mem[(page << PAGE_SHIFT) | (x & (PAGE - 1))];
          let x = a.addr;
          for (let i = 0; i < n; i++) { const d = decode(x, rd); say(`${this.fmtPhys((page << PAGE_SHIFT) | (x & (PAGE - 1)))}  ${fmtText(d, t => this.symbols.label(page, t))}`); x = (x + d.len) & 0xFFFF; }
          break;
        }
        case 'a': case 'asm': {
          const a = addrOf(1), src = parts.slice(2).join(' ');
          const bytes = assemble(src, a.addr, name => this.symbols.resolve(name)?.value);
          this.pokeBytes(a.page, a.addr, bytes);
          say(T("{0} байт → {1}: {2}", (bytes.length), (this.fmtPhys(this.phys(a.page, a.addr))), ([...bytes].map(b => hex(b, 2)).join(' '))));
          break;
        }
        case 'sym': case 'labels': {
          const q = (parts[1] || '').toLowerCase();
          let n = 0;
          for (const s of this.symbols.list) { if (q && !s.name.toLowerCase().includes(q) && s.value.toString(16) !== q.replace(/^\$/, '')) continue; say(`${s.name.padEnd(24)} ${hex(s.value)}${s.pages ? T('  банк ') + s.pages.join(',') : ''}`); if (++n > 200) { say('…'); break; } }
          if (!n) say(q ? T('не найдено: ') + q : T('символов нет'));
          break;
        }
        case 'watch': { const e = parts.slice(1).join(' '); if (e) { this.checkCond(e); this.watches.push({ expr: e, values: [] }); this.updateWatches(); say('watch ' + e); } else for (const w of this.watchValues) say(`${w.expr} = ${w.value === null ? T('ошибка') : hex(w.value)}`); break; }
        case 'unwatch': this.watches = []; this.updateWatches(); break;
        case 'profile': {
          if (parts[1] === 'reset') { this.hits.fill(0); this.ts.fill(0); this.totalTs = 0; say(T('профайлер сброшен')); break; }
          const n = parts[1] === 'top' ? +(parts[2] || 20) : 20;
          const idx = this.hot(n).map(h => h.phys);
          say(T("всего {0} тактов", (Math.round(this.totalTs))));
          for (const i of idx) say(T("{0} {1}%  {2} выз.  {3}", (this.fmtPhys(i).padEnd(12)), ((100 * this.ts[i] / (this.totalTs || 1)).toFixed(2).padStart(6)), (this.hits[i].toString().padStart(9)), (this.disasmAt(i))));
          break;
        }
        case 'history': case 'h': { const n = parts[1] ? +parts[1] : 20; for (let e = this.seq - n; e < this.seq; e++) { const j = this.jget(e); if (j) say(`#${e} ${this.fmtPhys(j.phys)} ${this.disasmAt(j.phys)}`); } break; }
        case 'goto': { const t = +this.eval(parts[1]); if (!this.reverseTo(t)) say(T('вне журнала')); break; }
        case 'speed': { this.speed = parts[1] === 'max' || parts[1] === undefined ? 0 : +parts[1]; say(T("скорость {0}", (this.speed || 'max'))); break; }
        case 'ay': { const r = expr(1) & 15, v = expr(2) & 255; this.m.ay.regs[r] = v; say(`AY[${r}] = ${hex(v, 2)}`); break; }
        case 'bank': { if (!this.m.has7ffd) throw new Error(T('у этой модели нет порта 7FFD')); if (parts[1] !== undefined) this.m.set7ffd((this.m.port7ffd & 0xF8) | (this.eval(parts[1]) & 7)); say(`7FFD=${hex(this.m.port7ffd, 2)}`); break; }
        case 'mem': say(this.mapText()); break;
        case 'machine': case 'model': {
          if (parts[1] === undefined || parts[1] === 'list' || parts[1] === 'models') { for (const id of PROFILE_ORDER) say(`${id.padEnd(14)} ${profileOf(id).name}`); say(T("текущая: {0} ({1})", (this.m.prof.id), (this.m.prof.name))); break; }
          this.setMachine(parts[1]); break;
        }
        case 'portbp': case 'pbp': {
          if (parts[1] === undefined) throw new Error(T('формат: portbp <порт> [r|w|rw] [условие] | log <текст>'));
          const port = this.eval(parts[1]) & 0xFFFF;
          const rw = /^(r|w|rw)$/i.test(parts[2] || '') ? parts[2].toLowerCase() : 'rw';
          const cond = parts.slice(rw === (parts[2] || '').toLowerCase() ? 3 : 2).join(' ') || null;
          this.checkCond(cond);
          const b = this.addPortBp({ port, rw, cond });
          say(T("portbp #{0} порт #{1} {2}{3}", (b.id), (hex(port, b.mask === 0xFFFF ? 4 : 2)), (rw), (cond ? T(' если ') + cond : '')));
          break;
        }
        case 'pbl': {
          if (!this.portBps.length) say(T('портовых брейкпоинтов нет'));
          for (const b of this.portBps) say(T("#{0} порт #{1} маска {2} {3} hits={4}{5}{6}", (b.id), (hex(b.port, b.mask === 0xFFFF ? 4 : 2)), (hex(b.mask, b.mask === 0xFFFF ? 4 : 2)), (b.rw), (b.hits || 0), (b.cond ? T(' если ') + b.cond : ''), (b.enabled === false ? ' off' : '')));
          break;
        }
        case 'pbdc': case 'pbpc': { const n = this.portBps.length; this.clearPortBps(); say(T("удалено {0}", (n))); break; }
        case 'pbd': { this.delPortBp(+parts[1]); say(T('удалён')); break; }
        case 'raster': {
          const line = Math.floor(expr(1)), off = parts[2] ? +this.eval(parts[2]) : 0;
          if (line < 0 || line >= this.m.lines) throw new Error(T("строка 0..{0}", (this.m.lines - 1)));
          this.stepRaster(line, off); say(T("до строки {0}, такт {1}", (line), (line * 224 + off)));
          break;
        }
        case 'tbreak': { const t = Math.floor(expr(1)); this.stepToT(t); say(T("до такта {0} в кадре", (t))); break; }
        case 'cdlog': {
          const a = (parts[1] || '').toLowerCase();
          if (a === 'clear') { this.cd.fill(0); this.cdVersion++; say(T('журнал код/данные очищен')); }
          else { this.setCdLog(a === '' ? true : a === 'on'); say(T("журнал код/данные: {0}", (this.cdOn ? 'on' : 'off'))); }
          break;
        }
        case 'slots': { this.slots.forEach((s, i) => s && say(T("слот {0}: кадр {1}, #{2}, {3}", (i), (s.frame), (s.seq), (this.fmtPhys(this.physOf(s.regs.pc)))))); if (!this.slots.some(Boolean)) say(T('слоты пусты')); break; }
        case 'slot': {
          const i = +parts[1], what = (parts[2] || 'save').toLowerCase();
          if (!(i >= 0 && i < this.slots.length)) throw new Error(T('слот 0..9'));
          if (what === 'save') { const r = this.slotSave(i); say(T("слот {0}: кадр {1}, #{2}", (i), (r.frame), (r.seq))); }
          else { const r = this.slotLoad(i); say(r ? T("слот {0} загружен: кадр {1}", (i), (r.frame)) : T('слот пуст')); }
          break;
        }
        case 'find': case 'search': {
          if (parts[2] === undefined) throw new Error(T("формат: find <u8|u16|i8|i16|text|hex> <значение> [eq|ne|lt|gt|le|ge]"));
          const type = (parts[1] || 'u8').toLowerCase();
          const v = parts[2] === undefined ? undefined : type === 'text' ? parts.slice(2).join(' ') : type === 'hex' ? (parts[2].replace(/[\s,]/g, '').match(/../g) || []).map(x => parseInt(x, 16)) : +this.eval(parts[2]);
          const cmp = (parts[3] || '').toLowerCase();
          const r = this.search(type === 'hex' ? { type: 'bytes', value: v } : { type, value: v, compare: cmp || 'eq' });
          say(T("найдено {0}{1}", (r.total), (r.limit && r.total >= r.limit ? '+' : '')));
          for (const e of r.results.slice(0, 200)) say(`${this.fmtPhys(e.phys).padEnd(12)} ${type === 'text' ? e.val : hex(e.val, (type === 'u16' || type === 'i16') ? 4 : 2)}`);
          if (r.total > 200) say('…');
          break;
        }
        case 'mark': say(T("снимок: {0} байт", (this.memMark()))); break;
        case 'diff': {
          const r = this.memDiff();
          if (!r) throw new Error(T('сначала mark'));
          say(T("{0} байт в {1} диапазонах{2}", (r.total), (r.ranges.length), (r.truncated ? T(' (обрезано)') : '')));
          for (const g of r.ranges.slice(0, 100)) say(`${g.page}:${hex(g.from, 4)}–${hex(g.to, 4)} (${g.to - g.from})`);
          break;
        }
        case 'hot': { for (const h of this.hot(parts[1] ? +parts[1] : 30)) say(`${this.fmtPhys(h.phys).padEnd(12)} ${(100 * h.ts / (this.totalTs || 1)).toFixed(2).padStart(6)}%  ${h.hits.toString().padStart(9)}  ${h.text}`); break; }
        case 'callargs': case 'args': {
          const a = addrOf(1), r = this.callArgs(this.phys(a.page, a.addr));
          say(T("{0} вызовов, различных наборов регистров: {1}", (r.calls), (r.distinct)));
          for (const x of r.args) say(T("×{0} A={1} BC={2} DE={3} HL={4} IX={5} IY={6}  из {7}", (String(x.n).padEnd(5)), (hex(x.a, 2)), (hex(x.bc)), (hex(x.de)), (hex(x.hl)), (hex(x.ix)), (hex(x.iy)), (this.fmtPhys(x.from))));
          break;
        }
        case 'trace': {
          if (parts[1] === 'on' || parts[1] === 'off') {
            const on = parts[1] === 'on', f = {};
            if (parts[2] !== undefined) f.page = +this.eval(parts[2]);
            if (parts[3] !== undefined) { f.from = +this.eval(parts[3]); f.to = parts[4] ? +this.eval(parts[4]) : 0xFFFF; }
            this.setTrace(on, on ? f : null); say(T("трассировка {0}", (on ? 'on' : 'off')));
            break;
          }
          this.traceN = parts[1] === undefined || parts[1] === 'off' ? 0 : +this.eval(parts[1]); say(this.traceN ? T("трассировка следующих {0} инструкций", (this.traceN)) : T('трассировка выключена')); break;
        }
        case 'save': say('__SAVE__'); break;
        case 'cls': case 'clear': this.consoleOut.length = 0; break;
        case 'pauseat': case 'stopatframe': this.stopAtFrame = !this.stopAtFrame; say(T("остановка в конце кадра: {0}", (this.stopAtFrame ? 'on' : 'off'))); break;
        default: throw new Error(T("неизвестная команда «{0}», введите help", (cmd)));
      }
    } catch (e) { out.push(T('ошибка: ') + e.message); }
    return out;
  }
  stopLine() {
    const c = this.cpu;
    return `${this.detail || this.reason}: ${this.fmtPhys(this.physOf(c.pc))}  ${this.disasmAt(this.physOf(c.pc))}   AF=${hex(c.a << 8 | c.f)} BC=${hex(c.b << 8 | c.c)} DE=${hex(c.d << 8 | c.e)} HL=${hex(c.h << 8 | c.l)}`;
  }
  // «банк:логический адрес» (2:$bf80, R0:$0d6b); ° — банк сейчас не отображён, адрес в «типовом» окне
  fmtPhys(p) {
    const pg = p >> PAGE_SHIFT, off = p & (PAGE - 1), la = this.logicalOf(p);
    const rb = this.m.romBase;
    const a = la === null ? (pg >= rb ? off : pg === 5 ? 0x4000 | off : pg === 2 ? 0x8000 | off : 0xC000 | off) : la;
    return `${this.pageName(pg)}:${hex(a)}${la === null ? '°' : ''}`;
  }
  pageName(pg) { const rb = this.m.romBase; if (pg >= rb) { const t = this.m.trdosPage; return t >= 0 && pg === t ? 'TRDOS' : 'R' + (pg - rb); } return String(pg); }
  mapText() {
    return T("карта: {0}{1}{2}", (Array.from(this.m.map).map((p, w) => '$' + ['0000', '4000', '8000', 'C000'][w] + '→' + this.pageName(p)).join('   ')), (this.m.has7ffd ? '   7FFD=' + hex(this.m.port7ffd, 2) : ''), (this.m.has1ffd ? ' 1FFD=' + hex(this.m.port1ffd, 2) : ''));
  }
  disasmAt(phys) {
    const page = phys >> PAGE_SHIFT, off = phys & (PAGE - 1);
    const a = this.logicalOf(phys) ?? (0xC000 | off);         // логический адрес (для относительных переходов и меток)
    const rd = x => this.m.mem[(page << PAGE_SHIFT) | (x & (PAGE - 1))];
    const d = decode(a, rd);
    return fmtText(d, x => this.symbols.label(page, x));
  }
  dumpTo(page, addr, n, say) {
    const base = page << PAGE_SHIFT;
    for (let i = 0; i < n; i += 16) {
      let l = `${this.fmtPhys(base + ((addr + i) & (PAGE - 1))).padEnd(11)} `, a = '';
      for (let k = 0; k < 16; k++) { const v = this.m.mem[base | ((addr + i + k) & (PAGE - 1))]; l += hex(v, 2) + ' '; a += v >= 32 && v < 127 ? String.fromCharCode(v) : '.'; }
      say(l + ' ' + a);
    }
  }
}

const hex = (v, n = 4) => '$' + (v & (n === 2 ? 255 : 65535)).toString(16).padStart(n, '0');
const flags = f => `[${f & 0x80 ? 'S' : '.'}${f & 0x40 ? 'Z' : '.'}${f & 0x20 ? '5' : '.'}${f & 0x10 ? 'H' : '.'}${f & 8 ? '3' : '.'}${f & 4 ? 'P' : '.'}${f & 2 ? 'N' : '.'}${f & 1 ? 'C' : '.'}]`;
