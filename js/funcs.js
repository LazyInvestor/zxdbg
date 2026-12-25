import { T } from './i18n.js';
// Статический анализ функций: границы (обход потоков управления от точек входа), базовые блоки,
// вызовы, использование регистров (IN/OUT/MOD/PRESERVES), переменные/диапазоны/порты (с трассировкой
// констант), эвристические имена. Работает постранично (банк 16K) поверх карты кода из analyze.js.
import { decode, isCall, calcEnd } from './disasm.js';
import { PAGE, PAGE_SHIFT } from './consts.js';

const PM = PAGE - 1;
const PAIRS = { bc: ['b', 'c'], de: ['d', 'e'], hl: ['h', 'l'], sp: ['sp'], ix: ['ix'], iy: ['iy'], af: ['a', 'f'], "af'": ["a'", "f'"], "bc'": ["b'", "c'"], "de'": ["d'", "e'"], "hl'": ["h'", "l'"] };
const parts = n => PAIRS[n] || [n];
// атомарный регистр → «владелец» (пара) для трассировки констант
const SWP = new Set(['b', 'c', 'd', 'e', 'h', 'l']);        // регистры, которые обменивает EXX
const OWNER = { b: 'bc', c: 'bc', d: 'de', e: 'de', h: 'hl', l: 'hl', a: 'a', ix: 'ix', ixh: 'ix', ixl: 'ix', iy: 'iy', iyh: 'iy', iyl: 'iy' };
const MEMREG = { '(hl)': ['h', 'l'], '(bc)': ['b', 'c'], '(de)': ['d', 'e'], '(c)': ['b', 'c'], '(sp)': ['sp'] };
const BLOCK = {
  ldi: [['b', 'c', 'd', 'e', 'h', 'l'], ['b', 'c', 'd', 'e', 'h', 'l', 'f']], ldir: [['b', 'c', 'd', 'e', 'h', 'l'], ['b', 'c', 'd', 'e', 'h', 'l', 'f']],
  ldd: [['b', 'c', 'd', 'e', 'h', 'l'], ['b', 'c', 'd', 'e', 'h', 'l', 'f']], lddr: [['b', 'c', 'd', 'e', 'h', 'l'], ['b', 'c', 'd', 'e', 'h', 'l', 'f']],
  cpi: [['a', 'b', 'c', 'h', 'l'], ['b', 'c', 'h', 'l', 'f']], cpir: [['a', 'b', 'c', 'h', 'l'], ['b', 'c', 'h', 'l', 'f']],     // cpi/cpd: HL инкрементируется/декрементируется
  cpd: [['a', 'b', 'c', 'h', 'l'], ['b', 'c', 'h', 'l', 'f']], cpdr: [['a', 'b', 'c', 'h', 'l'], ['b', 'c', 'h', 'l', 'f']],
  ini: [['b', 'c', 'h', 'l'], ['b', 'h', 'l', 'f']], inir: [['b', 'c', 'h', 'l'], ['b', 'h', 'l', 'f']], ind: [['b', 'c', 'h', 'l'], ['b', 'h', 'l', 'f']], indr: [['b', 'c', 'h', 'l'], ['b', 'h', 'l', 'f']],
  outi: [['b', 'c', 'h', 'l'], ['b', 'c', 'h', 'l', 'f']], otir: [['b', 'c', 'h', 'l'], ['b', 'c', 'h', 'l', 'f']], outd: [['b', 'c', 'h', 'l'], ['b', 'c', 'h', 'l', 'f']], otdr: [['b', 'c', 'h', 'l'], ['b', 'c', 'h', 'l', 'f']],
};
const BLOCK_ONLY = new Set(['ldi', 'ldir', 'ldd', 'lddr', 'cpi', 'cpir', 'cpd', 'cpdr', 'ini', 'inir', 'ind', 'indr', 'outi', 'otir', 'outd', 'otdr', 'exx', 'daa', 'neg', 'cpl']);
const hex4 = v => '$' + (v & 0xFFFF).toString(16).padStart(4, '0');

// чтение/запись атомарных регистров инструкцией (вызовы обрабатывает анализ — через эффекты callee)
export function effect(d) {
  const rd = new Set(), wr = new Set(), O = d.ops, M = d.mnem;
  const R = a => { for (const x of a) rd.add(x); }, W = a => { for (const x of a) wr.add(x); };
  const IX = d.idx === 2 ? 'iy' : 'ix';
  const base = o => o.k === 'mreg' ? MEMREG[o.text] || [] : o.k === 'mix' ? [IX] : o.k === 'r8' && o.text === '(hl)' ? ['h', 'l'] : [];   // (hl) приходит как r8 с текстом '(hl)'
  // (hl) в декодере — операнд вида r8 с текстом '(hl)'
  const reg = o => o.k === 'r8' ? (o.text === '(hl)' ? ['h', 'l'] : [o.text]) : o.k === 'rp' || o.k === 'rp2' ? parts(o.text) : [];
  const target = o => o.k === 'r8' ? (o.text === '(hl)' ? ['h', 'l'] : [o.text]) : base(o);
  switch (M) {
    case 'ld': {
      const dst = O[0], src = O[1];
      // приёмник — регистр или пара (ld hl,nn / ld ix,nn / ld bc,(nn)); запись в память регистр не определяет
      if (dst.k === 'r8' && dst.text !== '(hl)') W([dst.text]); else if (dst.k === 'rp' || dst.k === 'rp2') W(parts(dst.text));
      R(base(dst)); R(reg(src)); R(base(src));
      if (src.k === 'r8' && (src.text === 'i' || src.text === 'r')) W(['f']);
      break;
    }
    case 'add': case 'adc': case 'sbc': {
      if (O[0].k === 'rp') { R(parts(O[0].text)); R(parts(O[1].text)); W(parts(O[0].text)); W(['f']); if (M !== 'add') R(['f']); break; }   // add hl,rp тоже меняет S,Z,H,N,C
      const src = O[1];
      R(['a']); W(['a']); if (M === 'adc' || M === 'sbc') R(['f']);
      R(target(src));
      W(['f']); break;
    }
    case 'sub': case 'and': case 'xor': case 'or': case 'cp': {
      const src = O[0];
      W(['f']); R(['a']);
      if (M !== 'cp') W(['a']);
      R(target(src)); break;
    }
    case 'inc': case 'dec': { const o = O[0]; if (o.k === 'rp') { R(parts(o.text)); W(parts(o.text)); } else { R(target(o)); W(target(o)); W(['f']); } break; }
    case 'rlc': case 'rrc': case 'rl': case 'rr': case 'sla': case 'sra': case 'sll': case 'srl': { const o = O[0]; R(target(o)); W(target(o)); if (O[1] && O[1].k === 'r8') W([O[1].text]); W(['f']); break; }
    case 'bit': R(target(O[1])); W(['f']); break;
    case 'res': case 'set': R(target(O[1])); W(target(O[1])); break;
    case 'rlca': case 'rrca': case 'rla': case 'rra': R(['a']); W(['a', 'f']); break;
    case 'daa': R(['a', 'f']); W(['a', 'f']); break;
    case 'cpl': R(['a']); W(['a', 'f']); break;
    case 'neg': R(['a']); W(['a', 'f']); break;
    case 'ccf': R(['f']); W(['f']); break;
    case 'scf': W(['f']); break;
    case 'push': R(parts(O[0].text)); R(['sp']); W(['sp']); break;
    case 'pop': R(['sp']); W(parts(O[0].text)); break;
    case 'ret': case 'reti': case 'retn': R(['sp']); W(['sp']); if (d.cond) R(['f']); break;
    case 'call': case 'rst': R(['sp']); if (d.cond) R(['f']); W(['sp']); break;
    case 'jp': if (d.indirect) R(base(O[0])); else if (d.cond) R(['f']); break;
    case 'jr': if (d.cond) R(['f']); break;
    case 'djnz': R(['b']); W(['b']); break;
    case 'ex': {
      const a = O[0].text;
      if (a === 'af') { R(['a', 'f', "a'", "f'"]); W(['a', 'f', "a'", "f'"]); }
      else if (a === 'de') { R(['d', 'e', 'h', 'l']); W(['d', 'e', 'h', 'l']); }
      else { R(['sp']); R(parts(O[1].text)); W(parts(O[1].text)); }
      break;
    }
    case 'exx': R(['b', 'c', 'd', 'e', 'h', 'l', "b'", "c'", "d'", "e'", "h'", "l'"]); W(['b', 'c', 'd', 'e', 'h', 'l', "b'", "c'", "d'", "e'", "h'", "l'"]); break;
    case 'in': if (O[1].k === 'mreg') { R(['b', 'c']); W([O[0].text]); } else W(['a']); W(['f']); break;
    case 'out': if (O[0].k === 'mreg') { R(['b', 'c']); if (O[1].k === 'r8') R([O[1].text]); } else R(['a']); break;
    case 'rrd': case 'rld': R(['h', 'l', 'a']); W(['a', 'f']); break;
    case 'ldi': case 'ldir': case 'ldd': case 'lddr': case 'cpi': case 'cpir': case 'cpd': case 'cpdr': case 'ini': case 'inir': case 'ind': case 'indr': case 'outi': case 'otir': case 'outd': case 'otdr': R(BLOCK[M][0]); W(BLOCK[M][1]); break;
  }
  return { rd, wr };
}

// ==========================================================================================
export class Program {
  // env: { mem: Uint8Array (физ. адресация), romBase, ramPages, map: () => [4 страницы], label(page, off), codeOf(page),
  //        fx(phys) — эффекты рутин ПЗУ (js/romfx.js), calc28 — Set страниц ПЗУ, где после RST $28 идут литералы калькулятора,
//        targets(phys, mode, rets) — цели косвенных переходов, виденные в отладчике (mode: null | 'tail' | адрес возврата) }
  constructor(env) {
    this.env = env;
    this.pageCode = new Map();          // страница → карта кода (страница-относительная, 2048 Б)
    this.pages = new Map();             // страница → { funcs, owner, ... }
    this.callIndex = new Map();         // phys цели → [{ from, flow }]
    this.entrySeeds = new Map();        // страница → Set(off) дополнительных точек входа
    this.partSeeds = new Map();         // страница → [off] входов в середину чужих функций (цели векторов)
  }
  setCode(page, bm) {
    if (this.pageCode.get(page) !== bm) this.pages.delete(page);
    this.pageCode.set(page, bm);
  }
  forget() { this.pages.clear(); this.callIndex.clear(); }
  windowOf(page) {
    const w = this.env.map().indexOf(page);
    if (w >= 0) return w;
    return page >= this.env.romBase ? 0 : page === 5 ? 1 : page === 2 ? 2 : 3;
  }
  page(p) {
    if (this.pages.has(p)) return this.pages.get(p);
    const pg = this.buildPage(p);
    this.pages.set(p, pg);
    return pg;
  }
  buildPage(p) {
    const env = this.env, mem = env.mem, base = p * PAGE, w = this.windowOf(p), la0 = w * PAGE;
    const bm = this.pageCode.get(p) || null;
    const isCode = off => !!bm && (bm[off >> 3] >> (off & 7) & 1);
    const rd = a => mem[base | (a & PM)];
    const pg = { page: p, win: w, funcs: [], byEntry: new Map(), owner: new Map(), orphans: 0, codeBytes: 0, haveCode: !!bm };
    if (!bm) return pg;
    const entries = new Set();
    for (let off = 0; off < PAGE; off++) {                 // цели call/rst внутри страницы + объём кода
      if (!isCode(off)) continue;
      pg.codeBytes++;
      const d = decode(la0 | off, rd);
      if (isCall(d) && d.target !== null) { const tp = this.resolve(d.target, w, p); if (tp !== null && (tp >> PAGE_SHIFT) === p && isCode(tp & PM)) entries.add(tp & PM); }
    }
    const seeds = this.entrySeeds.get(p);
    if (seeds) for (const off of seeds) if (isCode(off)) entries.add(off);
    const owner = pg.owner;
    const mk = (off, kind) => {
      const f = { entry: base | off, page: p, win: w, off, kind, part: kind === 'part', insns: [], calls: [], tailCalls: [], fallsTo: [], shares: [], indirect: false, _regs: null, _busy: false, feat: null };
      pg.funcs.push(f); pg.byEntry.set(f.entry, f);
      return f;
    };
    const walk = (f, start) => {
      const todo = [start], seen = new Set();
      while (todo.length) {
        let a = todo.pop();
        while (a >= 0 && a < PAGE) {
          if (!isCode(a) || seen.has(a)) break;
          seen.add(a);
          if (a !== f.off && entries.has(a)) { f.fallsTo.push(base | a); break; }
          const own = owner.get(a);
          if (own && own !== f && !f.part) { f.shares.push(base | a); break; }   // вход в середину чужой функции
          const d = decode(la0 | a, rd);
          f.insns.push({ off: a, d });
          if (!own) owner.set(a, f);
          if (d.flow === 'rst' && d.target === 0x28 && this.env.calc28?.has(p)) {   // литералы калькулятора после RST $28 — не код
            const end = calcEnd(a + 1, rd);
            if (end !== null && end < PAGE) { a = end; continue; }
          }
          if (d.flow === 'jmp') {
            if (d.indirect) { f.indirect = true; break; }
            const tp = this.resolve(d.target, w, p);
            if (tp !== null && (tp >> PAGE_SHIFT) === p) { const t = tp & PM; if (entries.has(t)) f.tailCalls.push(tp); else if (t !== f.off) todo.push(t); }
            break;
          }
          // условный переход на вход другой функции — условный хвостовой вызов (та рутина вернётся уже вызывающему)
          if (d.flow === 'jcc') { const tp = this.resolve(d.target, w, p); if (tp !== null && (tp >> PAGE_SHIFT) === p) { const t = tp & PM; if (entries.has(t)) { if (t !== f.off) f.tailCalls.push(tp); } else todo.push(t); } }
          else if (isCall(d)) { if (d.target !== null) f.calls.push({ from: base | a, target: d.target, phys: this.resolve(d.target, w, p), flow: d.flow }); }
          else if (d.flow === 'ret' || d.flow === 'halt') break;
          a += d.len;
        }
      }
    };
    for (const off of [...entries].sort((a, b) => a - b)) { if (!owner.has(off)) walk(mk(off, 'sub'), off); }
    let a = 0;                                              // код, недостижимый статически (таблицы, вычисляемые вызовы)
    while (a < PAGE) {
      if (!isCode(a) || owner.has(a)) { a++; continue; }
      walk(mk(a, 'block'), a);
      a++;
    }
    pg.orphans = pg.funcs.filter(f => f.kind === 'block').length;
    // переход в середину чужой функции — с этого адреса начинается «хвост» (отдельная функция поверх чужих байтов);
    // тогда такой переход для первой функции — обычный хвостовой вызов
    for (let more = true; more;) {
      more = false;
      for (const f of pg.funcs) for (const s of f.shares) if (!pg.byEntry.has(s)) { walk(mk(s & PM, 'part'), s & PM); more = true; }
    }
    for (const f of pg.funcs) f.shares = f.shares.filter(s => { const g = pg.byEntry.get(s); if (g && g !== f) { f.tailCalls.push(s); return false; } return true; });
    for (const off of this.partSeeds.get(p) || []) if (owner.has(off) && !pg.byEntry.has(base | off)) walk(mk(off, 'part'), off);
    for (const f of pg.funcs) {
      f.insns.sort((x, y) => x.off - y.off);
      const lastI = f.insns[f.insns.length - 1];
      f.end = (lastI ? lastI.off + lastI.d.len : f.off) + base;
      f.blocks = buildBlocks(f, w, p, this);
      for (const c of f.calls) {
        if (c.phys === null) continue;
        if (!this.callIndex.has(c.phys)) this.callIndex.set(c.phys, []);
        this.callIndex.get(c.phys).push({ from: c.from, flow: c.flow, cond: null });
      }
    }
    return pg;
  }
  // абсолютный адрес → phys: до $8000 — по текущей карте, выше — «свой» банк (окно анализа)
  resolve(addr, win, selfPage) {
    const m = this.env.map();
    const page = addr < 0x8000 ? m[addr >> PAGE_SHIFT] : selfPage;
    if (page === undefined || page === null) return null;
    return (page << PAGE_SHIFT) | (addr & PM);
  }
  callersOf(phys) { return this.callIndex.get(phys) || []; }
  functionAt(phys) {
    if (phys === null || phys === undefined || phys < 0 || phys >= this.env.mem.length) return null;
    const pg = this.page(phys >> PAGE_SHIFT);
    return pg.byEntry.get(phys) || pg.owner.get(phys & PM) || null;
  }
  // использование регистров; для рутин ПЗУ — готовая таблица (env.fx), точнее статического обхода.
  // Взаимная рекурсия: занятая рутина даёт своё прежнее (меньшее) значение или пустое, а «user» попадает
  // в её список зависимых и пересчитывается, когда рутина изменится, — до неподвижной точки (снизу вверх).
  regs(f, user, mode = null) {
    const st = state(f, mode);
    if (user && user !== f) (st.users ||= new Set()).add(user);
    if (st.busy) return st.regs || EMPTY_REGS;
    if (st.regs && !st.dirty) return st.regs;
    if (!st.regs) {
      const fx = this.env.fx ? this.env.fx(f.entry) : null;
      if (fx) return (st.regs = fxRegs(fx));
    }
    if (this._queue) return this._calc(f, mode);
    this._queue = [[f, mode]];
    for (let guard = 0; this._queue.length && guard < 20000; guard++) {
      const [g, md] = this._queue.pop();
      const gs = state(g, md);
      gs.queued = false;
      if (!gs.regs || gs.dirty) this._calc(g, md);
    }
    this._queue = null;
    return st.regs;
  }
  _calc(f, mode) {
    const st = state(f, mode), prev = st.regs;
    st.dirty = false;
    st.busy = true;
    const r = analyzeRegs(f, this, mode);
    st.busy = false;
    if (f.unknown) r.unknown = true;                 // косвенная передача или неизвестный вызов: «все регистры» — лишь оценка
    st.regs = r;
    if (!prev || !sameRegs(prev, r)) for (const u of st.users || []) { const us = state(u, mode); us.dirty = true; if (this._queue && !us.queued) { us.queued = true; this._queue.push([u, mode]); } }
    return r;
  }
  // эффекты рутины по физическому адресу: таблица ПЗУ (точно) или анализ; null — не известна
  regsAt(phys) {
    const fx = phys !== null && this.env.fx ? this.env.fx(phys) : null;
    if (fx) return fxRegs(fx);
    const f = phys !== null ? this.functionAt(phys) : null;
    return f ? this.regs(f) : null;
  }
  features(f) { if (!f.feat) f.feat = extractFeatures(f, this); return f.feat; }
  guess(f, depth = 0) { return guessName(f, this, depth); }
  bestName(f, depth = 0) { const g = this.guess(f, depth); return g.length ? g[0].name : null; }
}

// атомы → пары (BC, DE, HL…); alt — альтернативные регистры
const toPairs = (atoms, alt) => {
  const out = [];
  for (const [p, ps] of Object.entries(PAIRS)) {
    if (alt !== p.includes("'")) continue;
    const hit = ps.filter(a => atoms.has(a));
    if (!hit.length) continue;
    if (p === 'af') { out.push(...hit.map(a => a.toUpperCase())); continue; }
    if (hit.length === ps.length || p === 'sp' || p === 'ix' || p === 'iy') out.push(p.toUpperCase());
    else out.push(`${p.toUpperCase()}(${hit[0].toUpperCase()})`);
  }
  return out;
};

const EMPTY_REGS = { inAtoms: new Set(), modAtoms: new Set(), keepAtoms: new Set() };
// состояние вычисления эффектов — по контексту входа: адрес возврата конкретного call/rst (число), 'tail' (вход через
// jp/падение) или 'any' (контекст неизвестен — все варианты). У рутины с косвенным переходом цели зависят от того,
// как в неё пришли: на стеке лежит адрес возврата к вызывающему
const state = (f, mode) => (f._st ||= {})[mode === null || mode === undefined ? 'any' : mode] ||= {};
const sameSet = (a, b) => a.size === b.size && [...a].every(x => b.has(x));
const sameRegs = (a, b) => !!a.unknown === !!b.unknown && sameSet(a.inAtoms, b.inAtoms) && sameSet(a.modAtoms, b.modAtoms) && sameSet(a.keepAtoms, b.keepAtoms);

// эффекты рутины ПЗУ из таблицы (js/romfx.js: {in, out, keep} — атомы) → результат того же вида, что у regs()
export function fxRegs(fx) {
  const modAtoms = new Set([...fx.out, ...fx.keep]), keepAtoms = new Set(fx.keep), inAtoms = new Set(fx.in);
  const modPairs = toPairs(modAtoms, false), keepPairs = new Set([...keepAtoms].map(a => (OWNER[a] || a).toUpperCase()));
  return { in: toPairs(inAtoms, false), mod: modPairs, out: modPairs.filter(p => !keepPairs.has(p) && !p.includes('(')), keep: [...keepPairs], inAtoms, modAtoms, keepAtoms,
    altIn: toPairs(inAtoms, true), altMod: toPairs(modAtoms, true), exact: true };
}

// базовые блоки функции
function buildBlocks(f, w, p, prog) {
  const leaders = new Set([f.off]);
  for (const { off, d } of f.insns) {
    if ((d.flow === 'jmp' && !d.indirect) || d.flow === 'jcc') { const tp = prog.resolve(d.target, w, p); if (tp !== null && (tp >> PAGE_SHIFT) === p) leaders.add(tp & PM); }
    // блок заканчивается любой передачей управления (безусловной, условной, возвратом, halt)
    if (d.flow === 'jmp' || d.flow === 'jcc' || d.flow === 'ret' || d.flow === 'retcc' || d.flow === 'halt') { const n = off + d.len; if (n < PAGE) leaders.add(n); }
  }
  const blocks = [];
  let cur = null;
  for (const ins of f.insns) {
    if (leaders.has(ins.off) || !cur) { cur = { start: ins.off, insns: [], succ: [], term: null }; blocks.push(cur); }
    cur.insns.push(ins);
    const d = ins.d;
    if (d.flow === 'jmp') { cur.term = d.indirect ? 'ijmp' : 'jmp'; cur.tgt = d.target; }
    else if (d.flow === 'jcc') { cur.term = 'jcc'; cur.tgt = d.target; }
    else if (d.flow === 'ret') cur.term = 'ret';
    else if (d.flow === 'retcc') cur.term = 'retcc';
    else if (d.flow === 'halt') cur.term = 'halt';
  }
  const idx = new Map(blocks.map((b, i) => [b.start, i]));
  blocks.forEach((b, i) => {
    const next = i + 1 < blocks.length ? i + 1 : -1;
    let tgt;
    if (b.tgt !== undefined) { const tp = prog.resolve(b.tgt, w, p); tgt = tp !== null && (tp >> PAGE_SHIFT) === p ? idx.get(tp & PM) : undefined; }
    if (b.term === 'jmp') b.succ = tgt !== undefined ? [tgt] : [];
    else if (b.term === 'jcc') b.succ = [...(tgt !== undefined ? [tgt] : []), ...(next >= 0 ? [next] : [])];
    else if (b.term === 'ret' || b.term === 'halt' || b.term === 'ijmp') b.succ = [];
    else {                                              // без передачи управления: дальше по адресу — свой блок или вход чужой функции
      const l = b.insns[b.insns.length - 1], n = l.off + l.d.len;
      if (idx.has(n)) b.succ = [idx.get(n)]; else { b.succ = []; b.fallsOut = n; }
    }
  });
  return blocks;
}

// использование регистров: in (чтение до записи), mod (изменённые), out (mod без сохранённых), keep (push/pop)
function analyzeRegs(f, prog, mode = null) {
  const owner = prog.page(f.page).owner;
  f.unknown = false;
  if (f.shares.length) f.unknown = true;              // вход в середину другой функции: эффект непредсказуем
  const blocks = f.blocks;
  const MAIN = ['a', 'f', 'b', 'c', 'd', 'e', 'h', 'l'];
  const ALL = [...MAIN, 'i', 'r', 'ix', 'ixh', 'ixl', 'iy', 'iyh', 'iyl', 'sp', "a'", "f'", "b'", "c'", "d'", "e'", "h'", "l'"];
  // блоки идут по адресам: входной — тот, что начинается с f.off (не обязательно blocks[0])
  const entryIdx = Math.max(0, blocks.findIndex(b => b.start === f.off));
  const definedIn = blocks.map((b, i) => new Set(i === entryIdx ? [] : ALL));
  let inputs = new Set();
  const writes = new Set();
  let selfRd = new Set(), selfWr = new Set();         // эффект самовызова: чтения и записи предыдущей итерации
  const has = (s, r) => s.has(r) || ((r === 'ixh' || r === 'ixl') && s.has('ix')) || ((r === 'iyh' || r === 'iyl') && s.has('iy'));
  const def = (s, r) => { s.add(r); if (r === 'ix') { s.add('ixh'); s.add('ixl'); } if (r === 'iy') { s.add('iyh'); s.add('iyl'); } };
  // эффект рутины по phys без стека (чтения / записи) или null: неизвестна, косвенна, вне анализа
  const extEff = (tp, key) => {
    const fx = tp !== null && prog.env.fx ? prog.env.fx(tp) : null;
    if (fx) return { rd: new Set(fx.in), wr: new Set(fx.out) };               // рутина ПЗУ с известными эффектами
    const callee = tp !== null && tp !== f.entry ? prog.functionAt(tp) : null;
    const r = callee ? prog.regs(callee, f, key) : null;
    return r && !r.unknown ? { rd: new Set(r.inAtoms), wr: new Set([...r.modAtoms].filter(x => !r.keepAtoms.has(x))) } : null;
  };
  // цели косвенного вызова/перехода (jp (hl), call (ix)…): подсказывает окружение — цели, виденные в отладчике.
  // У них есть контекст — адрес возврата, лежавший на стеке: при входе по вызову с адреса возврата X берутся цели
  // с этим X, при входе через jp/падение — все прочие, без контекста — все
  const targets = off => {
    if (!prog.env.targets) return [];
    const rets = new Set(prog.callersOf(f.entry).map(c => c.from + (c.flow === 'rst' ? 1 : 3)));
    return prog.env.targets(f.entry - f.off + off, mode, rets) || [];
  };
  const callEff = (c, off) => {
    const ph = c && c.phys !== null ? c.phys : null;
    if (ph !== null && ph === f.entry) return { rd: new Set([...selfRd, 'sp']), wr: new Set([...selfWr, 'sp']) };   // самовызов: текущее приближение (неподвижная точка)
    let rd = new Set(['sp']), wr = new Set(['sp']);
    const direct = ph !== null;                      // прямой вызов (контекст — адрес возврата) или цели косвенного из журнала
    const ts = direct ? [ph] : targets(off);
    const unknown = () => { f.unknown = true; return { rd: new Set([...MAIN, 'sp']), wr: new Set([...MAIN, 'sp']) }; };   // неизвестная рутина: эффект «все регистры» — лишь оценка
    if (!ts.length) return unknown();
    for (const tp of ts) {
      const e = extEff(tp, direct && c ? c.from + (c.flow === 'rst' ? 1 : 3) : null);
      if (!e) return unknown();
      for (const r of e.rd) rd.add(r);
      for (const r of e.wr) wr.add(r);
    }
    return { rd, wr };
  };
  const tailEff = tp => {
    const e = extEff(tp, 'tail');
    if (e) return e;
    f.unknown = true;                                // неизвестная рутина: эффект «все регистры» — лишь оценка
    return { rd: new Set(MAIN), wr: new Set(MAIN) };
  };
  const effOf = (off, d) => {
    if (isCall(d)) return callEff(d.indirect ? null : f.calls.find(c => c.from === f.entry - f.off + off), off);
    if ((d.flow === 'jmp' && !d.indirect || d.flow === 'jcc') && f.tailCalls.length) {   // jp/jr на вход другой функции
      const tp = prog.resolve(d.target, f.win, f.page);
      if (f.tailCalls.includes(tp)) {
        const e = tailEff(tp), own = effect(d);
        if (d.flow === 'jcc') { for (const r of own.rd) e.rd.add(r); for (const r of own.wr) e.wr.add(r); }   // условие читает флаги
        return e;
      }
    }
    return effect(d);
  };
  // ---- обмен банков: EXX меняет местами BC DE HL, EX AF,AF' — A и F. Состояние на входе блока: 0/1, null — ещё неизвестно,
  // TOP — ветки сходятся с разным обменом (тогда чтение/запись касается обоих банков). Регистры в множествах — физические
  // (относительно входа в функцию), "b'" — альтернативный
  const TOP = -1;
  const phys = (r, s, t) => {
    const base = r.endsWith("'") ? r.slice(0, -1) : r, alt = r !== base;
    const map = (sw, mixed) => mixed ? [base, base + "'"] : [(alt !== !!sw) ? base + "'" : base];
    if (SWP.has(base)) return map(s, s === TOP);
    if (base === 'a' || base === 'f') return map(t, t === TOP);
    return [r];
  };
  const swIn = blocks.map((b, i) => i === entryIdx ? [0, 0] : [null, null]);
  const isExx = d => d.mnem === 'exx', isExAf = d => d.mnem === 'ex' && d.ops[0].text === 'af';
  let unbalanced = false;
  for (let iter = 0; iter < 80; iter++) {
    const newInputs = new Set();
    let changed = false;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i], defined = new Set(definedIn[i]);
      let [s, t] = swIn[i];
      const use = e => {
        for (const r of e.rd) for (const P of phys(r, s, t)) if (!has(defined, P)) newInputs.add(P);
        for (const r of e.wr) for (const P of phys(r, s, t)) { writes.add(P); def(defined, P); }
      };
      for (const { off, d } of b.insns) {
        if (isExx(d)) { if (s !== TOP) s ^= 1; continue; }
        if (isExAf(d)) { if (t !== TOP) t ^= 1; continue; }
        use(effOf(off, d));
      }
      if (b.fallsOut !== undefined) use(tailEff(f.entry - f.off + b.fallsOut));            // падение на вход другой функции
      if (b.term === 'ijmp') {                             // косвенный переход: известные цели (из журнала) или «все регистры»
        const ts = targets(b.insns[b.insns.length - 1].off);
        if (ts.length) for (const tp of ts) {                                    // цель внутри себя — это цикл, эффекта нет
          if (tp !== null && (tp >> PAGE_SHIFT) === f.page && owner.get(tp & PM) === f) continue;
          const e = extEff(tp, null); if (!e) f.unknown = true; else use(e);
        } else f.unknown = true;
      }
      if (b.term === 'ret' && (s !== 0 || t !== 0)) unbalanced = true;   // возврат с обменянными банками
      for (const s2 of b.succ) {
        const cur = definedIn[s2];
        for (const r of [...cur]) if (!has(defined, r)) { cur.delete(r); changed = true; }
        const sw = swIn[s2];
        const m0 = sw[0] === null ? s : sw[0] === s ? s : TOP, m1 = sw[1] === null ? t : sw[1] === t ? t : TOP;
        if (m0 !== sw[0] || m1 !== sw[1]) { sw[0] = m0; sw[1] = m1; changed = true; }
      }
    }
    inputs = newInputs;
    const same = selfRd.size === newInputs.size && [...selfRd].every(x => newInputs.has(x)) && selfWr.size === writes.size && [...selfWr].every(x => writes.has(x));
    selfRd = newInputs; selfWr = new Set(writes);
    if (!changed && same) break;
  }
  if (unbalanced) for (const r of [...SWP, 'a', 'f']) { inputs.add(r); inputs.add(r + "'"); writes.add(r); writes.add(r + "'"); }
  // линейные проходы по адресу: обмен банков внутри не отслеживаем — оба банка
  const lin = f.insns.some(({ d }) => isExx(d) || isExAf(d)) ? TOP : 0;
  // push/pop: регистр сохранён, если на момент push он ещё не был записан, а после парного pop — не записан
  const stack = [], restoredAt = new Map(), lastWrite = new Map();
  f.insns.forEach(({ off, d }, i) => {
    const e = effOf(off, d);
    if (d.mnem === 'push') { const r = d.ops[0].text; stack.push({ r, clean: parts(r).every(a => phys(a, lin, lin).every(P => !lastWrite.has(P))) }); }
    else if (d.mnem === 'pop') { const x = stack.pop(); if (x && x.r === d.ops[0].text && x.clean) for (const a of parts(x.r)) for (const P of phys(a, lin, lin)) restoredAt.set(P, i); }
    else if (d.mnem === 'ld' && d.ops[0].text === 'sp') stack.length = 0;
    for (const r of e.wr) for (const P of phys(r, lin, lin)) lastWrite.set(P, i);
  });
  const restored = new Set([...restoredAt].filter(([P, i]) => (lastWrite.get(P) ?? -1) <= i).map(([P]) => P));
  // регистр, который до своей первой записи читается только собственной push (сохранение вызывающего),
  // входом не является: вызывателю не нужно его определять (push bc … ld bc,$fffd … pop bc).
  // После парного pop значение снова «входное»: дальнейшее чтение — настоящий вход
  {
    const defined = new Set(), viaPush = new Set(), viaRead = new Set(), st = [];
    const linUse = (e, dest) => { for (const r of e.rd) for (const P of phys(r, lin, lin)) if (!has(defined, P)) dest.add(P); for (const r of e.wr) for (const P of phys(r, lin, lin)) def(defined, P); };
    for (const { off, d } of f.insns) {
      if (d.mnem === 'push') {
        const r = d.ops[0].text;
        st.push({ r, clean: parts(r).every(a => phys(a, lin, lin).every(P => !has(defined, P))) });
        for (const a of parts(r)) for (const P of phys(a, lin, lin)) if (!has(defined, P)) viaPush.add(P);
      } else if (d.mnem === 'pop') {
        linUse(effOf(off, d), viaRead);
        const x = st.pop();
        if (x && x.r === d.ops[0].text && x.clean) for (const a of parts(x.r)) for (const P of phys(a, lin, lin)) defined.delete(P);
      } else if (d.mnem === 'ld' && d.ops[0].text === 'sp') st.length = 0;
      else linUse(effOf(off, d), viaRead);
    }
    {                                                   // последняя инструкция падает на вход другой функции
      const li = f.insns[f.insns.length - 1];
      const fo = li && blocks.find(b => b.fallsOut === li.off + li.d.len);
      if (fo) linUse(tailEff(f.entry - f.off + fo.fallsOut), viaRead);
    }
    for (const P of viaPush) if (!viaRead.has(P) && restoredAt.has(P)) inputs.delete(P);   // читалось лишь ради сохранения
  }
  const keepAtoms = new Set([...restored].filter(a => writes.has(a)));
  const modAtoms = new Set([...writes].filter(r => r !== 'sp'));
  const inAtoms = new Set([...inputs].filter(r => r !== 'sp'));
  const keepPairs = new Set([...keepAtoms].map(a => (OWNER[a] || a).toUpperCase()));
  const modPairs = toPairs(modAtoms, false), inPairs = toPairs(inAtoms, false);
  return { in: inPairs, mod: modPairs, out: modPairs.filter(p => !keepPairs.has(p) && !p.includes('(')), keep: [...keepPairs], inAtoms, modAtoms, keepAtoms,
    altIn: toPairs(inAtoms, true), altMod: toPairs(modAtoms, true) };
}

// трассировка констант пар/аккумулятора в пределах блока
function constsInBlock(insns, cb) {
  const K = { bc: null, de: null, hl: null, ix: null, iy: null, a: null };
  for (const { off, d } of insns) {
    cb(off, d, K);
    const e = effect(d);
    for (const r of e.wr) { const p = OWNER[r]; if (p) K[p] = null; }
    if (d.mnem === 'ld' && d.ops[0].k === 'rp' && d.ops[1].k === 'nn') K[d.ops[0].text] = d.ops[1].val;
    else if (d.mnem === 'ld' && d.ops[0].k === 'r8' && d.ops[0].text === 'a' && d.ops[1].k === 'n') K.a = d.ops[1].val;
    else if (d.mnem === 'xor' && d.ops[0].text === 'a') K.a = 0;
  }
  return K;
}

const portClass = port => {
  if ((port & 0xC002) === 0xC000) return 'ay_sel';
  if ((port & 0xC002) === 0x8000) return 'ay_data';
  if ((port & 0x8002) === 0) return 'bank';
  if ((port & 1) === 0) return 'ula';
  if ((port & 0xFF) === 0xFD) return 'fd';
  if ((port & 0xFF) === 0xFB) return 'fb';
  return 'port';
};

function extractFeatures(f, prog) {
  const env = prog.env, mem = env.mem, w = f.win, p = f.page, base = p * PAGE;
  const F = { size: f.insns.length, bytes: f.end - f.entry, ay: 0, aySel: 0, bank: 0, ulaOut: 0, keysIn: 0, beep: 0, ports: new Map(), halt: false, im2: false, di: false, ei: false,
    ldir: [], sysvars: new Set(), screen: { r: 0, w: 0 }, rst: {}, strings: [], spLoad: false, alt: false, ix: false, iy: false, ind: 0, indirect: false, vars: new Map(), ranges: [] };
  const textAt = la => {
    const ph = prog.resolve(la, w, p);
    if (ph === null) return null;
    let n = 0;
    while (n < 64 && ph + n < mem.length) { const c = mem[ph + n]; if (c === 0 || c === 13) break; if (c < 32 || c > 126) return null; n++; }
    return n >= 3 ? String.fromCharCode(...mem.subarray(ph, ph + n)) : null;
  };
  const portHit = (port, rw) => {
    const cls = portClass(port);
    if (!F.ports.has(port)) F.ports.set(port, { r: 0, w: 0, cls });
    F.ports.get(port)[rw]++;
    if (cls === 'ay_sel') F.aySel++; else if (cls === 'ay_data') F.ay++; else if (cls === 'bank') F.bank++;
    else if (cls === 'ula') { if (rw === 'w') F.ulaOut++; else F.keysIn++; } else if (cls === 'fd' || cls === 'fb') F.beep++;
  };
  for (const b of f.blocks) constsInBlock(b.insns, (off, d, K) => {
    if (d.memAddr !== null) {
      const ph = prog.resolve(d.memAddr, w, p);
      if (ph !== null) {
        const pg = ph >> PAGE_SHIFT, a = ph & PM;
        if (pg === 5 && a >= 0x1C00 && a < 0x1CC0) F.sysvars.add(0x5C00 + (a - 0x1C00));
        else if (pg === 5 && a < 0x1B00) { if (d.memRW === 'w') F.screen.w++; else F.screen.r++; }
        const v = F.vars.get(ph) || { rw: '', width: 0 };
        if (d.memRW && !v.rw.includes(d.memRW)) v.rw += d.memRW;
        const wide = d.ops.some(o => o.k === 'rp');
        v.width = Math.max(v.width, wide ? 2 : 1);
        F.vars.set(ph, v);
        if (d.memRW === 'r' && !wide) { const s = textAt(d.memAddr); if (s) F.strings.push({ la: d.memAddr, text: s }); }
      }
    }
    if (d.mnem === 'out' && d.ops[0].k === 'mreg' && d.ops[0].text === '(c)' && K.bc !== null) portHit(K.bc, 'w');
    if (d.mnem === 'in' && d.ops[1] && d.ops[1].k === 'mreg' && d.ops[1].text === '(c)' && K.bc !== null) portHit(K.bc, 'r');
    // out (n),a / in a,(n): старший байт номера порта — A; чётный порт — всегда ULA #FE (бордюр / клавиатура), его A не меняет
    if (d.mnem === 'out' && d.ops[0].k === 'port') { if (K.a !== null) portHit(K.a << 8 | d.ops[0].val, 'w'); else if ((d.ops[0].val & 1) === 0) portHit(d.ops[0].val, 'w'); }
    if (d.mnem === 'in' && d.ops[1] && d.ops[1].k === 'port') { if (K.a !== null) portHit(K.a << 8 | d.ops[1].val, 'r'); else if ((d.ops[1].val & 1) === 0) portHit(d.ops[1].val, 'r'); }
    if (d.flow === 'block' && BLOCK[d.mnem] && d.mnem.startsWith('ld') && K.bc !== null) {
      const r = { len: K.bc, op: d.mnem, from: base + off };
      if (K.hl !== null) r.src = K.hl; if (K.de !== null) r.dst = K.de;
      F.ldir.push(r);
    }
    if (d.flow === 'halt') F.halt = true;
    if (d.mnem === 'im' && d.ops[0].val === 2) F.im2 = true;
    if (d.mnem === 'di') F.di = true;
    if (d.mnem === 'ei') F.ei = true;
    if (d.mnem === 'ld' && d.ops[0].text === 'sp') F.spLoad = true;
    if (d.mnem === 'exx' || d.mnem === 'ex') F.alt = true;
    if (d.idx === 1) F.ix = true;
    if (d.idx === 2) F.iy = true;
    if (d.mnem === 'rst') F.rst[d.target] = (F.rst[d.target] || 0) + 1;
    if (d.ops.some(o => o.k === 'mreg' && (o.text === '(hl)' || o.text === '(de)'))) F.ind++;
  });
  F.indirect = f.indirect;
  F.isRomIsr = p >= env.romBase && f.off === 0x38;
  F.isNmi = p >= env.romBase && f.off === 0x66;
  return F;
}

// ==========================================================================================
// эвристические имена: список кандидатов [{name, why, score}], лучший — первый
export function guessName(f, prog, depth = 0) {
  const F = prog.features(f), names = [];
  const A = (name, why, score = 1) => names.push({ name, why, score });
  const n = f.insns.length, one = n ? f.insns[0].d : null, last = n ? f.insns[n - 1].d : null;
  const isRet = d => d && (d.flow === 'ret' || d.flow === 'retcc');
  if (n <= 4 && !f.calls.length) {
    if (n === 1 && one.flow === 'ret') A('noop', T('только ret'), 6);
    else if (n === 1 && BLOCK_ONLY.has(one.mnem)) A(one.mnem, T('одна команда ') + one.mnem, 6);
    else if (n === 2 && one.mnem === 'ld' && one.ops[1].k === 'n' && one.ops[0].text === 'a' && last.flow === 'ret') A('ret_a_' + one.ops[1].val.toString(16), 'ld a,n: ret', 5);
    else if (n === 2 && one.mnem === 'ld' && one.ops[0].k === 'mnn' && last.flow === 'ret') A(one.ops[1].text === 'a' ? 'store_a' : 'store_' + one.ops[1].text, T('запись по константному адресу'), 5);
    else if (n === 2 && one.mnem === 'ld' && one.ops[1].k === 'mnn' && one.ops[0].text === 'a' && last.flow === 'ret') A('load_a', T('чтение по константному адресу'), 5);
    else if (n === 2 && (one.mnem === 'inc' || one.mnem === 'dec') && one.ops[0].k === 'rp' && last.flow === 'ret') A(one.mnem + '_' + one.ops[0].text, T('inc/dec пары: ret'), 5);
    else if (n === 3 && one.mnem === 'push' && f.insns[1].d.mnem === 'pop' && last.flow === 'ret') A('move_' + one.ops[0].text.toLowerCase() + '_' + f.insns[1].d.ops[0].text.toLowerCase(), T('push/pop → пересылка между парами'), 4);   // hl, а не «l»
  }
  if (F.isRomIsr) A('isr', T('вход $38 (прерывание)'), 8);
  if (F.isNmi) A('nmi_handler', T('вход $66 (NMI)'), 8);
  if (f.insns.some(i => i.d.mnem === 'reti' || i.d.mnem === 'retn')) A('isr', 'reti/retn', 5);
  if (F.im2) A('setup_im2', 'im 2', 4);
  if (F.spLoad && (F.ei || F.di)) A('install_isr', 'ld sp + ei/di', 3);
  if (F.ay && F.aySel) {
    const big = F.size >= 40 || F.ldir.length || F.ind >= 4;
    A(big ? 'music_play' : F.ay >= 6 ? 'ay_init' : 'ay_write', T("AY: {0} записей данных, {1} выбора регистра", (F.ay), (F.aySel)), big ? 4 : 5);
  }
  if (F.bank && n <= 10) A('set_bank', T("порт #7FFD ({0})", (F.bank)), 4);
  if (F.keysIn) A(n <= 12 ? 'read_keys' : 'scan_keys', T("чтение ULA #FE ({0})", (F.keysIn)), n <= 12 ? 4 : 2);
  if (F.ulaOut && !F.keysIn && n <= 10) A('set_border', T('запись только в ULA'), 4);
  if (F.beep && !F.ay) A(n > 30 ? 'beep_play' : 'beep_out', T('порты бипера'), 3);
  if (F.halt) { A(f.calls.length >= 2 ? 'main_loop' : 'wait_frame', T('halt в цикле'), f.calls.length >= 2 ? 3 : 4); }
  for (const r of F.ldir) {
    if (r.dst !== null && r.dst >= 0x4000 && r.dst < 0x5800 && r.len === 0x1B00) A('cls', `ldir → $${r.dst.toString(16)}, $${r.len.toString(16)}`, 6);
    else if (r.dst !== null && r.dst === 0x4000 && r.len === 0x1800) A('cls_bitmap', 'ldir → $4000, $1800', 6);
    else if (r.dst !== null && r.dst === 0x5800 && r.len === 0x300) A('cls_attrs', 'ldir → $5800, $300', 6);
    else if (r.dst !== null && r.dst >= 0x4000 && r.dst < 0x5B00) A('copy_to_screen', T("ldir → экран ${0}", (r.dst.toString(16))), 5);
    else if (r.dst !== null) A('copy_block', 'ldir', 3);
    else if (n <= 3) A(r.op, T('обёртка над ') + r.op, 5);
  }
  if (f.calls.some(c => c.target === 0x0D6B)) A('cls', T('вызов CLS ПЗУ ($0D6B)'), 5);
  if (F.rst[0x10] && n <= 8) A('print_char', 'rst $10', 4);
  if (F.rst[0x28]) A('fp_calc', T('rst $28 (калькулятор)'), 2);
  if (F.sysvars.has(0x5C78) && n <= 20) A('wait_frames', 'FRAMES ($5C78)', 3);
  // обёртка: сохраняет регистры вокруг одного вызова
  const pushes = f.insns.filter(i => i.d.mnem === 'push').length, pops = f.insns.filter(i => i.d.mnem === 'pop').length;
  if (f.calls.length === 1 && pushes && pushes === pops && depth < 1) {
    const callee = prog.functionAt(f.calls[0].phys);
    const cn = callee ? callee === f ? null : prog.bestName(callee, 1) : null;
    A((cn ? cn.replace(/^sub_/, '') : hex4(f.calls[0].target)) + '_keep', T('сохраняет регистры вокруг вызова'), 3);
  }
  if (n === 1 && one.flow === 'jmp' && !one.indirect) { const callee = prog.functionAt(f.calls[0]?.phys ?? prog.resolve(one.target, f.win, f.page)); A('jmp_' + (callee ? prog.bestName(callee, 1) || hex4(one.target) : hex4(one.target)), T('хвостовой вызов'), 4); }
  return names.sort((a, b) => b.score - a.score);
}

// текстовое описание признаков (для подсказок и запроса к ИИ)
export function describeFeatures(f, prog) {
  const F = prog.features(f), out = [];
  const r = prog.regs(f);
  if (r.in.length) out.push('IN: ' + r.in.join(' '));
  if (r.out.length) out.push('OUT: ' + r.out.join(' '));
  if (r.mod.length) out.push('MOD: ' + r.mod.join(' '));
  if (r.keep.length) out.push(T('сохраняет: ') + r.keep.join(' '));
  if (r.altMod.length) out.push(T('альтернативные регистры: ') + r.altMod.join(' '));
  if (F.ay) out.push(T("AY: {0} записей данных, {1} выбора регистра", (F.ay), (F.aySel)));
  if (F.bank) out.push(T("порт #7FFD: {0} обр.", (F.bank)));
  if (F.keysIn) out.push(T("чтение #FE: {0}", (F.keysIn)));
  if (F.ulaOut) out.push(T("запись #FE: {0}", (F.ulaOut)));
  if (F.beep) out.push(T('бипер (#FB/#FD)'));
  if (F.halt) out.push('halt');
  if (F.im2) out.push('IM 2');
  if (F.di) out.push('di'); if (F.ei) out.push('ei');
  if (F.ldir.length) out.push('ldir/lddr: ' + F.ldir.map(x => `${x.op}${x.src !== undefined ? ' src=$' + x.src.toString(16) : ''}${x.dst !== undefined ? ' dst=$' + x.dst.toString(16) : ''}${x.len !== undefined ? ' len=$' + x.len.toString(16) : ''}`).join('; '));
  if (F.sysvars.size) out.push(T('системные переменные: ') + [...F.sysvars].map(a => '$' + a.toString(16)).join(' '));
  if (F.screen.r || F.screen.w) out.push(T("экран: чтение {0}, запись {1}", (F.screen.r), (F.screen.w)));
  if (F.indirect) out.push(T('косвенный переход jp (hl/ix/iy)'));
  if (F.ix) out.push('IX'); if (F.iy) out.push('IY');
  const vs = [...F.vars].slice(0, 12).map(([ph, v]) => `${(ph >> PAGE_SHIFT) >= prog.env.romBase ? 'R' + ((ph >> PAGE_SHIFT) - prog.env.romBase) : 'b' + (ph >> PAGE_SHIFT)}:$${(ph & PM).toString(16)}(${v.width === 2 ? 'w' : 'b'}${v.rw})`);
  if (vs.length) out.push(T('переменные: ') + vs.join(' '));
  if (F.strings.length) out.push(T('строки: ') + F.strings.slice(0, 4).map(s => `"${s.text}"`).join(' '));
  return out;
}
