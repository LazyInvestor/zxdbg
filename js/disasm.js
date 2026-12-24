import { T } from './i18n.js';
// Декодер Z80 (все опкоды, включая недокументированные), форматирование в токены для подсветки
// и мини-ассемблер. Без состояния: байты читаются через mem(логический адрес).
import { evaluate } from './expr.js';
import { PAGE, PAGE_SHIFT } from './consts.js';

export const REG8 = ['b', 'c', 'd', 'e', 'h', 'l', '(hl)', 'a'];
export const COND = ['nz', 'z', 'nc', 'c', 'po', 'pe', 'p', 'm'];
const RP = ['bc', 'de', 'hl', 'sp'];
const RP2 = ['bc', 'de', 'hl', 'af'];
const ALU = ['add', 'adc', 'sub', 'sbc', 'and', 'xor', 'or', 'cp'];
const ROT = ['rlc', 'rrc', 'rl', 'rr', 'sla', 'sra', 'sll', 'srl'];
const IMV = [0, 0, 1, 2, 0, 0, 1, 2];
const BLKN = { 0xA0: 'ldi', 0xA1: 'cpi', 0xA2: 'ini', 0xA3: 'outi', 0xA8: 'ldd', 0xA9: 'cpd', 0xAA: 'ind', 0xAB: 'outd', 0xB0: 'ldir', 0xB1: 'cpir', 0xB2: 'inir', 0xB3: 'otir', 0xB8: 'lddr', 0xB9: 'cpdr', 0xBA: 'indr', 0xBB: 'otdr' };

// число в стиле ассемблера: $8003, $0a (style: '$' | '0x' | '#' | 'h')
export function hx(v, style = '$') {
  v &= 0xFFFF;
  if (style === '0x') return '0x' + v.toString(16);
  if (style === '#') return '#' + v.toString(16);
  if (style === 'h') return v.toString(16) + 'h';
  return '$' + v.toString(16).padStart(4, '0');
}
export function h8(v, style = '$') {
  v &= 0xFF;
  if (style === '0x') return '0x' + v.toString(16);
  if (style === '#') return '#' + v.toString(16);
  if (style === 'h') return v.toString(16) + 'h';
  return '$' + v.toString(16).padStart(2, '0');
}

// декодирует инструкцию по адресу → {len, mnem, ops[], flow, target, cond, undoc, waste, memAddr, memRW, disp}
// flow: none | jmp | jcc | call | callcc | ret | retcc | rst | halt | block | nop
// ops[i] = {k: r8|rp|rp2|cc|n|nn|rel|mnn|mix|mreg|port, text, val, to, disp, rw}
export function decode(addr, mem) {
  let p = addr, xy = 0, op = mem(p);
  p = (p + 1) & 0xFFFF;
  let npre = 0;                                             // сколько DD/FD съедено перед опкодом
  while (op === 0xDD || op === 0xFD) { xy = op === 0xDD ? 1 : 2; npre++; op = mem(p); p = (p + 1) & 0xFFFF; }
  const r = { addr, len: 0, mnem: 'nop', ops: [], flow: 'none', target: null, cond: null, undoc: false, waste: false, memAddr: null, memRW: null, disp: null, idx: xy, indirect: false };
  const n8 = () => { const v = mem(p); p = (p + 1) & 0xFFFF; return v; };
  const n16 = () => { const l = n8(), h = n8(); return l | h << 8; };
  const O = (k, text, val, extra) => { const o = { k, text, val }; if (extra) Object.assign(o, extra); r.ops.push(o); return o; };
  const rel = () => { const d = n8() << 24 >> 24; const to = (p + d) & 0xFFFF; r.target = to; O('rel', null, d, { to }); };
  const mix = () => { const d = n8() << 24 >> 24; r.disp = d; O('mix', null, d, { disp: d }); };
  const fin = () => { r.len = (p - addr) & 0xFFFF; return r; };
  const hlN = xy ? (xy === 1 ? 'ix' : 'iy') : 'hl';

  if (op === 0xCB) {                                       // ---------- CB ----------
    let d = 0;
    if (xy) d = n8();
    op = n8();
    const x = op >> 6, y = (op >> 3) & 7, z = op & 7;
    if (x === 0) { r.mnem = ROT[y]; r.undoc = y === 6; }
    else { r.mnem = x === 1 ? 'bit' : x === 2 ? 'res' : 'set'; O('n', String(y), y); if (xy && z !== 6) r.undoc = true; }
    if (xy) { r.disp = d; O('mix', null, d, { disp: d }); if (x === 0 && z !== 6) { O('r8', REG8[z], z); r.undoc = true; } }
    else if (z === 6) O('mreg', '(hl)');
    else O('r8', REG8[z], z);
    return fin();
  }
  if (op === 0xED) {                                       // ---------- ED ----------
    xy = 0; r.idx = 0; r.waste = npre > 0;                 // DD ED xx: префикс выбирается, но не действует — всё равно лишний байт
    op = n8();
    const x = op >> 6, y = (op >> 3) & 7, z = op & 7, pp = y >> 1, q = y & 1;
    const nop = () => { r.mnem = 'nop'; r.undoc = true; r.flow = 'nop'; return fin(); };
    if (x === 1) {
      if (z === 0) { r.mnem = 'in'; r.undoc = y === 6; O('r8', y === 6 ? 'f' : REG8[y]); O('mreg', '(c)'); }
      else if (z === 1) { r.mnem = 'out'; r.undoc = y === 6; O('mreg', '(c)'); if (y === 6) O('n', '0', 0); else O('r8', REG8[y]); }
      else if (z === 2) { r.mnem = q ? 'adc' : 'sbc'; O('rp', 'hl'); O('rp', RP[pp]); }
      else if (z === 3) {
        const nn = n16();
        r.mnem = 'ld'; r.memAddr = nn; r.memRW = q ? 'r' : 'w';
        if (q) { O('rp', RP[pp]); O('mnn', null, nn, { rw: 'r' }); } else { O('mnn', null, nn, { rw: 'w' }); O('rp', RP[pp]); }
      }
      else if (z === 4) { r.mnem = 'neg'; r.undoc = y !== 0; }
      else if (z === 5) { r.mnem = y === 1 ? 'reti' : 'retn'; r.undoc = y > 1; r.flow = 'ret'; }
      else if (z === 6) { r.mnem = 'im'; r.undoc = y !== 0 && y !== 2 && y !== 3; O('n', String(IMV[y]), IMV[y]); }
      else if (y < 2) { r.mnem = 'ld'; O('r8', y === 0 ? 'i' : 'r'); O('r8', 'a'); }
      else if (y < 4) { r.mnem = 'ld'; O('r8', 'a'); O('r8', y === 2 ? 'i' : 'r'); }
      else if (y < 6) { r.mnem = y === 4 ? 'rrd' : 'rld'; }       // операнда в записи нет («rrd (hl)» sjasmplus не собирает)
      else return nop();
    } else if (x === 2 && z < 4 && y >= 4) { r.mnem = BLKN[op]; r.flow = 'block'; }
    else return nop();
    return fin();
  }

  // ---------- основная страница ----------
  const x = op >> 6, y = (op >> 3) & 7, z = op & 7, pp = y >> 1, q = y & 1;
  const usesIdx = (x === 0 && ((z === 1 && (q || pp === 2)) || (z === 2 && (y === 4 || y === 5)) || (z === 3 && pp === 2) || (z >= 4 && z <= 6 && y >= 4 && y <= 6))) ||
    (x === 1 && ((y >= 4 && y <= 6) || (z >= 4 && z <= 6)) && !(y === 6 && z === 6)) || (x === 2 && z >= 4 && z <= 6) ||
    (x === 3 && ((z === 1 && pp === 2) || (z === 3 && y === 4) || (z === 5 && !q && pp === 2)));
  r.waste = xy !== 0 && !usesIdx;
  const opnd8 = i => {
    if (xy && i === 6) mix();
    else if (xy && (i === 4 || i === 5)) O('r8', (xy === 1 ? 'ix' : 'iy') + (i === 4 ? 'h' : 'l'), i);
    else O('r8', REG8[i], i);
  };
  if (x === 0) {
    if (z === 0) {
      if (y === 0) r.mnem = 'nop';
      else if (y === 1) { r.mnem = 'ex'; O('rp2', 'af'); O('rp2', "af'"); }
      else {
        r.mnem = y === 2 ? 'djnz' : 'jr';
        if (y >= 4) { O('cc', COND[y - 4], y - 4); r.cond = COND[y - 4]; r.flow = 'jcc'; }
        else if (y === 2) { r.cond = 'djnz'; r.flow = 'jcc'; }
        else r.flow = 'jmp';
        rel();
      }
    } else if (z === 1) {
      if (q === 0) { r.mnem = 'ld'; O('rp', pp === 2 ? hlN : RP[pp]); O('nn', null, n16()); }
      else { r.mnem = 'add'; O('rp', hlN); O('rp', xy && pp === 2 ? hlN : RP[pp]); }
    } else if (z === 2) {
      r.mnem = 'ld';
      if (y === 0) { O('mreg', '(bc)', null, { rw: 'w' }); O('r8', 'a'); }
      else if (y === 1) { O('r8', 'a'); O('mreg', '(bc)', null, { rw: 'r' }); }
      else if (y === 2) { O('mreg', '(de)', null, { rw: 'w' }); O('r8', 'a'); }
      else if (y === 3) { O('r8', 'a'); O('mreg', '(de)', null, { rw: 'r' }); }
      else {
        const nn = n16();
        r.memAddr = nn;
        if (y === 4) { r.memRW = 'w'; O('mnn', null, nn, { rw: 'w' }); O('rp', hlN); }
        else if (y === 5) { r.memRW = 'r'; O('rp', hlN); O('mnn', null, nn, { rw: 'r' }); }
        else if (y === 6) { r.memRW = 'w'; O('mnn', null, nn, { rw: 'w' }); O('r8', 'a'); }
        else { r.memRW = 'r'; O('r8', 'a'); O('mnn', null, nn, { rw: 'r' }); }
      }
    } else if (z === 3) { r.mnem = q ? 'dec' : 'inc'; O('rp', pp === 2 ? hlN : RP[pp]); }
    else if (z === 4 || z === 5) { r.mnem = z === 4 ? 'inc' : 'dec'; opnd8(y); }
    else if (z === 6) { r.mnem = 'ld'; opnd8(y); O('n', null, n8()); }
    else r.mnem = ['rlca', 'rrca', 'rla', 'rra', 'daa', 'cpl', 'scf', 'ccf'][y];
  } else if (x === 1) {
    if (y === 6 && z === 6) { r.mnem = 'halt'; r.flow = 'halt'; r.waste = xy !== 0; }
    else {
      r.mnem = 'ld';
      if (xy && y === 6) { mix(); O('r8', REG8[z], z); }              // ld (ix+d),r
      else if (xy && z === 6) { O('r8', REG8[y], y); mix(); }         // ld r,(ix+d)
      else { opnd8(y); opnd8(z); }
    }
  } else if (x === 2) {
    r.mnem = ALU[y];
    if (y === 0 || y === 1 || y === 3) O('r8', 'a');
    opnd8(z);
  } else {
    if (z === 0) { r.mnem = 'ret'; O('cc', COND[y], y); r.cond = COND[y]; r.flow = 'retcc'; }
    else if (z === 1) {
      if (!q) { r.mnem = 'pop'; O('rp2', xy && pp === 2 ? hlN : RP2[pp]); }
      else if (pp === 0) { r.mnem = 'ret'; r.flow = 'ret'; }
      else if (pp === 1) r.mnem = 'exx';
      else if (pp === 2) { r.mnem = 'jp'; O('mreg', xy ? (xy === 1 ? '(ix)' : '(iy)') : '(hl)'); r.flow = 'jmp'; r.indirect = true; }
      else { r.mnem = 'ld'; O('rp', 'sp'); O('rp', hlN); }
    } else if (z === 2) { r.mnem = 'jp'; O('cc', COND[y], y); r.cond = COND[y]; const nn = n16(); O('nn', null, nn); r.flow = 'jcc'; r.target = nn; }
    else if (z === 3) {
      if (y === 0) { r.mnem = 'jp'; const nn = n16(); O('nn', null, nn); r.flow = 'jmp'; r.target = nn; }
      else if (y === 2) { r.mnem = 'out'; O('port', null, n8()); O('r8', 'a'); }
      else if (y === 3) { r.mnem = 'in'; O('r8', 'a'); O('port', null, n8()); }
      else if (y === 4) { r.mnem = 'ex'; O('mreg', '(sp)'); O('rp', hlN); }
      else if (y === 5) { r.mnem = 'ex'; O('rp', 'de'); O('rp', 'hl'); }
      else r.mnem = y === 6 ? 'di' : 'ei';
    } else if (z === 4) { r.mnem = 'call'; O('cc', COND[y], y); r.cond = COND[y]; const nn = n16(); O('nn', null, nn); r.flow = 'callcc'; r.target = nn; }
    else if (z === 5) {
      if (!q) { r.mnem = 'push'; O('rp2', xy && pp === 2 ? hlN : RP2[pp]); }
      else { r.mnem = 'call'; const nn = n16(); O('nn', null, nn); r.flow = 'call'; r.target = nn; }
    } else if (z === 6) { r.mnem = ALU[y]; if (y === 0 || y === 1 || y === 3) O('r8', 'a'); O('n', null, n8()); }
    else { r.mnem = 'rst'; const t = y * 8; O('nn', null, t); r.flow = 'rst'; r.target = t; }
  }
  return fin();
}

// --- форматирование: токены для подсветки; label(addr) → имя или null
// kind: mn | mnu (недок.) | reg | cc | num | lbl | mem | rel
export function format(d, o = {}) {
  const label = o.label || (() => null);
  const style = o.hexStyle || '$';
  const addrTok = v => { const l = label(v); return l ? { k: 'lbl', s: l, addr: v } : { k: 'num', s: hx(v, style), addr: v }; };
  const mnem = { k: d.undoc ? 'mnu' : 'mn', s: d.mnem };
  const ops = [];
  for (const op of d.ops) {
    switch (op.k) {
      case 'n': ops.push({ k: 'num', s: h8(op.val, style) }); break;
      case 'nn': ops.push(d.mnem === 'rst' ? { k: 'num', s: h8(op.val, style) } : addrTok(op.val)); break;
      case 'rel': { const t = addrTok(op.to); t.to = op.to; if (t.k !== 'lbl') t.k = 'rel'; ops.push(t); break; }
      case 'mnn': { const l = label(op.val); ops.push({ k: 'mem', s: `(${l || hx(op.val, style)})`, addr: op.val, rw: op.rw }); break; }
      case 'mix': { const nm = d.idx === 2 ? 'iy' : 'ix'; ops.push({ k: 'mem', s: `(${nm}${op.disp >= 0 ? '+' : '-'}${h8(Math.abs(op.disp), style)})`, disp: op.disp }); break; }
      case 'port': ops.push({ k: 'mem', s: `(${h8(op.val, style)})`, port: op.val }); break;
      case 'cc': ops.push({ k: 'cc', s: op.text }); break;
      default: ops.push({ k: 'reg', s: op.text });
    }
  }
  return { mnem, ops };
}

export function text(d, o = {}) {
  const f = format(d, o);
  return f.mnem.s + (f.ops.length ? ' ' + f.ops.map(t => t.s).join(', ') : '');
}

// множество мнемоник (для подсветки исходника)
export const MNEMONICS = new Set([...ALU, ...ROT, 'ld', 'ldi', 'ldir', 'ldd', 'lddr', 'cpi', 'cpir', 'cpd', 'cpdr', 'ini', 'inir', 'ind', 'indr', 'outi', 'otir', 'outd', 'otdr', 'jp', 'jr', 'djnz', 'call', 'ret', 'retn', 'reti', 'rst', 'push', 'pop', 'ex', 'exx', 'in', 'out', 'im', 'neg', 'rrd', 'rld', 'inc', 'dec', 'add', 'adc', 'sbc', 'sub', 'and', 'xor', 'or', 'cp', 'bit', 'res', 'set', 'nop', 'halt', 'di', 'ei', 'rlca', 'rrca', 'rla', 'rra', 'daa', 'cpl', 'scf', 'ccf']);
export const DIRECTIVES = new Set(['org', 'page', 'mapping', 'db', 'dw', 'ds', 'defb', 'defw', 'defs', 'byte', 'word', 'incbin', 'include', 'module', 'endmodule', 'if', 'ifn', 'ifdef', 'ifndef', 'else', 'endif', 'repeat', 'endrepeat', 'dup', 'edup', 'assert', 'display', 'align', 'disp', 'savebin', 'savecode', 'savesna', 'savenex', 'export', 'output', 'lua', 'endlua', 'macro', 'endm', 'proc', 'endp', 'struct', 'ends', 'device', 'label', 'equ', 'set', 'defl', 'inline', 'einline', 'text', 'dz', 'dm', 'dn', 'dh', 'insert', 'delete', 'fpos', 'csmap', 'snapshot', 'size']);
export const REGS = new Set([...REG8.map(r => r.replace(/[()]/g, '')), 'f', 'i', 'r', 'af', 'bc', 'de', 'hl', 'sp', 'ix', 'iy', 'ixh', 'ixl', 'iyh', 'iyl', ...COND]);

export const isCall = d => d.flow === 'call' || d.flow === 'callcc' || d.flow === 'rst';
export const isRet = d => d.flow === 'ret' || d.flow === 'retcc';
export const isUncondJump = d => d.flow === 'jmp';
// конец цепочки литералов калькулятора (RST $28): адрес за последним байтом или null.
// Литералы идут до $38 (end-calc); после $22 (stk-data) — ещё 5 байт числа. Включается только при ПЗУ с калькулятором.
export function calcEnd(a, rd) {
  a &= 0xFFFF;
  for (let n = 0; n < 256; n++) {
    const b = rd(a) & 0xFF;
    if (b === 0x38) return (a + 1) & 0xFFFF;
    a = (a + 1 + (b === 0x22 ? 5 : 0)) & 0xFFFF;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Мини-ассемблер: assemble('ld a,(hl)', addr, resolve) → Uint8Array. resolve(name) → число.
// ---------------------------------------------------------------------------
const R8N = { b: 0, c: 1, d: 2, e: 3, h: 4, l: 5, a: 7 };
const RPN = { bc: 0, de: 1, hl: 2, sp: 3 };
const RP2N = { bc: 0, de: 1, hl: 2, af: 3 };
const IDXP = { ix: 0xDD, iy: 0xFD };
const BLOCKS = { ldi: 0xA0, cpi: 0xA1, ini: 0xA2, outi: 0xA3, ldd: 0xA8, cpd: 0xA9, ind: 0xAA, outd: 0xAB, ldir: 0xB0, cpir: 0xB1, inir: 0xB2, otir: 0xB3, lddr: 0xB8, cpdr: 0xB9, indr: 0xBA, otdr: 0xBB };
const ROTN = { rlc: 0, rrc: 1, rl: 2, rr: 3, sla: 4, sra: 5, sll: 6, sl1: 6, srl: 7 };

function splitOps(s) {
  const out = [];
  let depth = 0, cur = '', q = null;
  for (const c of s) {
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function assemble(src, addr, resolve = () => undefined) {
  const body = src.replace(/;.*$/, '').replace(/^[A-Za-z_.][\w.]*:\s*/, '').trim();
  if (!body) return new Uint8Array(0);
  const m = /^(\.?[a-z][a-z0-9']*)\s*(.*)$/i.exec(body);
  if (!m) throw new Error(T("не понял «{0}»", (body)));
  const mn = m[1].toLowerCase().replace(/^\./, '');
  const ctx = { pc: addr, get: n => { const v = resolve(n); if (v === undefined || v === null) throw new Error(T("неизвестная метка «{0}»", (n))); return v; } };
  const ev = s => evaluate(s, ctx);
  const P = splitOps(m[2]).map(s => {
    const t = s.toLowerCase().replace(/\s+/g, '');
    if (/^[a-z']+$/.test(t)) {
      if (t === "af'" || t === 'af') return { k: 'rp2', name: t, code: 3 };
      if (t in IDXP) return { k: 'rp', name: t, code: 2, prefix: IDXP[t] };
      if (/^(ix|iy)[hl]$/.test(t)) return { k: 'r8x', name: t, code: t[2] === 'h' ? 4 : 5, prefix: IDXP[t.slice(0, 2)] };
      if (t in RPN) return { k: 'rp', name: t, code: RPN[t] };
      if (t in R8N && t !== 'c') return { k: 'r8', name: t, code: R8N[t] };
      if (t === 'i' || t === 'r' || t === 'f') return { k: 'r8', name: t, code: -1 };
      if (COND.includes(t)) return { k: 'cc', name: t, code: COND.indexOf(t) };
    }
    if (s[0] === '(') {
      if (s[s.length - 1] !== ')') throw new Error(T("ожидалась ) в «{0}»", (s)));
      const inner = s.slice(1, -1).trim();
      const it = inner.toLowerCase().replace(/\s+/g, '');
      if (['hl', 'bc', 'de', 'sp', 'c'].includes(it)) return { k: 'mreg', name: it };
      if (it === 'ix' || it === 'iy') return { k: 'mix', name: it, disp: 0 };
      const mm = /^(ix|iy)([+-].+)$/.exec(it);
      if (mm) return { k: 'mix', name: mm[1], disp: ev(mm[1].length === 2 ? mm[2] : mm[2]) };
      return { k: 'mnn', val: ev(inner) & 0xFFFF };
    }
    return { k: 'expr', val: ev(s) };
  });
  const K = P.map(o => o.k);
  const [A0, A1] = P;
  const need = (cond, msg) => { if (!cond) throw new Error(`${mn}: ${msg}`); };
  const b = (...a) => Uint8Array.from(a.flat().filter(v => v !== undefined && v !== null));
  const w = v => [v & 255, (v >> 8) & 255];
  const r8sel = o => {
    if (!o) return null;
    if (o.k === 'r8' && o.code >= 0) return { code: o.code };
    if (o.k === 'cc' && o.name === 'c') return { code: 1 };
    if (o.k === 'r8x') return { code: o.code, prefix: o.prefix };
    if (o.k === 'mreg' && o.name === 'hl') return { code: 6 };
    if (o.k === 'mix') return { code: 6, prefix: IDXP[o.name], disp: o.disp };
    return null;
  };
  const onePrefix = (a, c) => {
    const pa = a && a.prefix, pc = c && c.prefix;
    if (pa && pc && pa !== pc) throw new Error(T("{0}: смешаны ix и iy", (mn)));
    return pa || pc || null;
  };
  const relTo = target => { const d = target - (addr + 2); if (!Number.isFinite(d)) throw new Error(T('адрес')); if (d < -128 || d > 127) throw new Error(T('смещение jr вне диапазона −128..127')); return d & 0xFF; };
  const noOps = () => need(!P.length, T('без операндов'));
  // код регистра для операнда-регистра ('c' разбирается и как условие); f → 6 (флаги), иначе −1
  const rc = (o, exprIsZero = false) => {
    if (!o) return -1;
    if (o.k === 'cc') return o.name === 'c' ? 1 : -1;
    if (o.k === 'expr') return exprIsZero && o.val === 0 ? 6 : -1;
    if (o.name === 'f') return 6;
    return o.code;
  };

  switch (mn) {
    case 'nop': noOps(); return b(0x00);
    case 'halt': noOps(); return b(0x76);
    case 'exx': noOps(); return b(0xD9);
    case 'di': noOps(); return b(0xF3);
    case 'ei': noOps(); return b(0xFB);
    case 'rlca': noOps(); return b(0x07); case 'rrca': noOps(); return b(0x0F);
    case 'rla': noOps(); return b(0x17); case 'rra': noOps(); return b(0x1F);
    case 'daa': noOps(); return b(0x27); case 'cpl': noOps(); return b(0x2F);
    case 'scf': noOps(); return b(0x37); case 'ccf': noOps(); return b(0x3F);
    case 'neg': noOps(); return b(0xED, 0x44);
    case 'retn': noOps(); return b(0xED, 0x45);
    case 'reti': noOps(); return b(0xED, 0x4D);
    case 'rrd': need(!P.length || (K[0] === 'mreg' && A0.name === 'hl'), 'rrd (hl)'); return b(0xED, 0x67);
    case 'rld': need(!P.length || (K[0] === 'mreg' && A0.name === 'hl'), 'rld (hl)'); return b(0xED, 0x6F);
    case 'ldi': case 'cpi': case 'ini': case 'outi': case 'ldd': case 'cpd': case 'ind': case 'outd':
    case 'ldir': case 'cpir': case 'inir': case 'otir': case 'lddr': case 'cpdr': case 'indr': case 'otdr':
      noOps(); return b(0xED, BLOCKS[mn]);
    case 'ex':
      need(P.length === 2, 'ex af,af\' | de,hl | (sp),hl|ix|iy');
      if (K[0] === 'rp2' && A0.name === 'af' && K[1] === 'rp2' && A1.name === "af'") return b(0x08);
      if (K[0] === 'rp' && A0.name === 'de' && K[1] === 'rp' && A1.name === 'hl' && !A1.prefix) return b(0xEB);
      if (K[0] === 'mreg' && A0.name === 'sp' && K[1] === 'rp' && (A1.prefix || A1.name === 'hl')) return b(A1.prefix, 0xE3);
      throw new Error(T('ex: неверные операнды'));
    case 'djnz': need(K[0] === 'expr' || K[0] === 'mnn', T('адрес')); return b(0x10, relTo(A0.val));
    case 'jr':
      need(P.length === 1 || P.length === 2, 'jr addr | jr cc,addr');
      if (K.length === 1) { need(K[0] === 'expr' || K[0] === 'mnn', T('адрес')); return b(0x18, relTo(A0.val)); }
      need(K[0] === 'cc', 'jr cc,addr');
      return b(0x20 | A0.code << 3, relTo(P[1].val));
    case 'jp':
      need(P.length === 1 || P.length === 2, 'jp addr | jp cc,addr | jp (hl)|(ix)');
      if (K.length === 2 && K[0] === 'cc') return b(0xC2 | A0.code << 3, w(P[1].val));
      if (K[0] === 'mreg' && A0.name === 'hl') return b(0xE9);
      if (K[0] === 'rp' && A0.prefix) return b(A0.prefix, 0xE9);
      if (K[0] === 'mix') { need(!A0.disp, T('jp (ix) — без смещения')); return b(IDXP[A0.name], 0xE9); }   // jp (ix+d) не существует
      need(K[0] === 'expr' || K[0] === 'mnn', 'jp addr');
      return b(0xC3, w(A0.val));
    case 'call':
      if (K.length === 2 && K[0] === 'cc') return b(0xC4 | A0.code << 3, w(P[1].val));
      need(K[0] === 'expr' || K[0] === 'mnn', 'call addr | call cc,addr');
      return b(0xCD, w(A0.val));
    case 'ret':
      if (!P.length) return b(0xC9);
      need(K[0] === 'cc', 'ret cc');
      return b(0xC0 | A0.code << 3);
    case 'push': case 'pop':
      need(K[0] === 'rp2' || (K[0] === 'rp' && A0.name !== 'sp'), 'bc|de|hl|af|ix|iy');
      if (A0.prefix) return b(A0.prefix, mn === 'push' ? 0xE5 : 0xE1);
      return b((mn === 'push' ? 0xC5 : 0xC1) | RP2N[A0.name] << 4);
    case 'rst':
      need(K[0] === 'expr' && A0.val >= 0 && A0.val < 0x40 && A0.val % 8 === 0, T('адрес $00,$08,…,$38'));
      return b(0xC7 | A0.val);
    case 'im': need(K[0] === 'expr' && A0.val >= 0 && A0.val <= 2, 'im 0|1|2'); return b(0xED, [0x46, 0x56, 0x5E][A0.val]);
    case 'in': {
      need(P.length === 2 && (K[0] === 'r8' || K[0] === 'cc'), 'in r,(c) | in a,(n)');
      if (K[1] === 'mreg' && A1.name === 'c') return b(0xED, 0x40 | rc(A0) << 3);
      need(A0.name === 'a' && K[1] === 'mnn', 'in a,(n)');
      return b(0xDB, A1.val & 0xFF);
    }
    case 'out': {
      need(P.length === 2, 'out (c),r | out (n),a');
      if (K[0] === 'mreg' && A0.name === 'c') {
        return b(0xED, 0x41 | rc(A1, K[1] === 'expr') << 3);
      }
      need(K[0] === 'mnn' && K[1] === 'r8' && A1.name === 'a', 'out (n),a');
      return b(0xD3, A0.val & 0xFF);
    }
    case 'inc': case 'dec': {
      need(P.length === 1, 'r8|(hl)|(ix+d)|rp');
      if (K[0] === 'rp') return b(A0.prefix, (mn === 'inc' ? 0x03 : 0x0B) | A0.code << 4);
      const s = r8sel(A0);
      need(s, 'r8|(hl)|(ix+d)|rp');
      if (s.disp !== undefined) return b(s.prefix, mn === 'inc' ? 0x34 : 0x35, s.disp & 0xFF);
      return b(s.prefix, (mn === 'inc' ? 0x04 : 0x05) | s.code << 3);
    }
    case 'add': case 'adc': case 'sbc': case 'sub': case 'and': case 'xor': case 'or': case 'cp': {
      if (K[0] === 'rp' && (A0.prefix || A0.name === 'hl') && K[1] === 'rp') {   // 16-битные формы
        const pre = onePrefix(A0, A1);
        // add hl,rp и add ix,iy,rp: RP без HL — «add hl,ix» / «add ix,hl» не существует (иначе молча выходило add ix,ix)
        if (mn === 'add') { need(!(A1.prefix && A0.name === 'hl') && !(A0.prefix && A1.name === 'hl'), 'add hl,rp | add ix,rp  (rp = bc,de,sp,ix,iy; not hl with ix/iy)'); return b(pre, 0x09 | (A1.prefix ? 2 : A1.code) << 4); }
        need(!pre && ['adc', 'sbc'].includes(mn), 'adc/sbc hl,rp');
        return b(0xED, (mn === 'adc' ? 0x4A : 0x42) | A1.code << 4);
      }
      const k = ALU.indexOf(mn);
      const ops = P.length === 2 && K[0] === 'r8' && A0.name === 'a' ? [A1] : P;
      need(ops.length === 1, `${mn} a,r|n`);
      const o = ops[0];
      if (o.k === 'expr') return b(0xC6 | k << 3, o.val & 0xFF);
      const s = r8sel(o);
      need(s, 'a,r|n');
      if (s.disp !== undefined) return b(s.prefix, 0x80 | k << 3 | 6, s.disp & 0xFF);
      return b(s.prefix, 0x80 | k << 3 | s.code);
    }
    case 'ld': {
      need(P.length === 2, 'ld dst,src');
      const ds = r8sel(A0), ss = r8sel(A1);
      if (K[0] === 'r8' && A0.name === 'a' && K[1] === 'mreg' && (A1.name === 'bc' || A1.name === 'de')) return b(A1.name === 'bc' ? 0x0A : 0x1A);
      if (K[0] === 'mreg' && (A0.name === 'bc' || A0.name === 'de') && K[1] === 'r8' && A1.name === 'a') return b(A0.name === 'bc' ? 0x02 : 0x12);
      if (K[0] === 'r8' && K[1] === 'r8' && A0.name === 'a' && (A1.name === 'i' || A1.name === 'r')) return b(0xED, A1.name === 'i' ? 0x57 : 0x5F);
      if (K[0] === 'r8' && K[1] === 'r8' && A1.name === 'a' && (A0.name === 'i' || A0.name === 'r')) return b(0xED, A0.name === 'i' ? 0x47 : 0x4F);
      if (K[0] === 'rp' && K[1] === 'expr') return b(A0.prefix, 0x01 | A0.code << 4, w(A1.val));
      if (K[0] === 'rp' && K[1] === 'rp' && A0.name === 'sp' && (A1.name === 'hl' || A1.prefix)) return b(A1.prefix, 0xF9);
      if (K[0] === 'rp' && K[1] === 'mnn') return A0.name === 'hl' || A0.prefix ? b(A0.prefix, 0x2A, w(A1.val)) : b(0xED, 0x4B | A0.code << 4, w(A1.val));
      if (K[0] === 'mnn' && K[1] === 'rp') return A1.name === 'hl' || A1.prefix ? b(A1.prefix, 0x22, w(A0.val)) : b(0xED, 0x43 | A1.code << 4, w(A0.val));
      if (K[0] === 'r8' && A0.name === 'a' && K[1] === 'mnn') return b(0x3A, w(A1.val));
      if (K[0] === 'mnn' && K[1] === 'r8' && A1.name === 'a') return b(0x32, w(A0.val));
      if (K[0] === 'mreg' && A0.name === 'hl' && K[1] === 'expr') return b(0x36, A1.val & 0xFF);
      if (K[0] === 'mix' && K[1] === 'expr') return b(IDXP[A0.name], 0x36, A0.disp & 0xFF, A1.val & 0xFF);
      if (K[1] === 'expr' && ds) { need(K[0] !== 'r8' || A0.code >= 0, 'ld r,n'); return ds.disp !== undefined ? b(ds.prefix, 0x36, ds.disp & 0xFF, A1.val & 0xFF) : b(ds.prefix, 0x06 | ds.code << 3, A1.val & 0xFF); }
      need(ds && ss, T('ld: неверные операнды'));
      if (ds.disp !== undefined || ss.disp !== undefined) {   // форма с (ix+d): второй операнд — обычный регистр
        const pre = onePrefix(ds, ss);
        const plain = o => (o.k === 'r8' && o.code >= 0) || (o.k === 'cc' && o.name === 'c');
        if (ds.disp !== undefined) { need(plain(A1) && A1.code !== 6, 'ld (ix+d),r  (r = a,b,c,d,e,h,l)'); return b(pre, 0x70 | ss.code, ds.disp & 0xFF); }
        need(plain(A0) && A0.code !== 6, 'ld r,(ix+d)  (r = a,b,c,d,e,h,l)');
        return b(pre, 0x46 | ds.code << 3, ss.disp & 0xFF);
      }
      if (ds.prefix || ss.prefix) {                           // ixh/ixl/iyh/iyl
        const pre = onePrefix(ds, ss);
        const isHL = o => o.k === 'r8' && (o.name === 'h' || o.name === 'l');
        need(!isHL(A0) && !isHL(A1), T('ld: ixh/ixl нельзя смешивать с h/l'));
        return b(pre, 0x40 | ds.code << 3 | ss.code);
      }
      need(!(ds.code === 6 && ss.code === 6), T('(hl),(hl) не существует'));      // иначе молча выходил код $76 (halt)
      return b(0x40 | ds.code << 3 | ss.code);
    }
    case 'rlc': case 'rrc': case 'rl': case 'rr': case 'sla': case 'sra': case 'sll': case 'sl1': case 'srl':
    case 'bit': case 'res': case 'set': {
      const isRot = mn in ROTN;
      const ops = isRot ? P : P.slice(1);
      const bit = isRot ? 0 : (need(K[0] === 'expr' && A0.val >= 0 && A0.val < 8, T('номер бита 0..7')), A0.val);
      const base = isRot ? ROTN[mn] << 3 : mn === 'bit' ? 0x40 | bit << 3 : mn === 'res' ? 0x80 | bit << 3 : 0xC0 | bit << 3;
      const s = r8sel(ops[0]);
      need(s, 'r|(hl)|(ix+d)');
      const nOps = isRot ? 1 : 2;                            // операндов у обычной формы (rot r | bit/res/set n,r)
      // второй операнд — только у недокументированной формы «rot (ix+d),r» / «set n,(ix+d),r» (результат дублируется
      // в регистр, биты z); «rlc b,(ix+5)» не существует: раньше (ix+5) молча терялся и выходило «rlc b»
      need(P.length <= nOps || (s.prefix && P.length === nOps + 1), T('rot (ix+d),r — (ix+d) первым операндом'));
      const A2 = P[nOps];
      const z = A2 && (A2.k === 'r8' || A2.k === 'cc') && rc(A2) >= 0 ? rc(A2) : 6;
      if (s.prefix) return b(s.prefix, 0xCB, (s.disp ?? 0) & 0xFF, base | z);
      return b(0xCB, base | s.code);
    }
    case 'db': case 'defb': case 'byte': {
      const out = [];
      for (const s of splitOps(m[2])) {
        if (/^["']/.test(s)) { const q = s[0]; for (const c of s.slice(1, s.lastIndexOf(q))) out.push(c.charCodeAt(0) & 0xFF); }
        else out.push(ev(s) & 0xFF);
      }
      return Uint8Array.from(out);
    }
    case 'dw': case 'defw': case 'word':
      return Uint8Array.from(splitOps(m[2]).flatMap(s => w(ev(s))));
    case 'ds': case 'defs': {
      need(K[0] === 'expr', 'ds n[,fill]');
      return new Uint8Array(A0.val).fill(K[1] === 'expr' ? P[1].val & 0xFF : 0);
    }
  }
  throw new Error(T("неизвестная инструкция «{0}»", (mn)));
}

export const isPrint = v => v >= 32 && v <= 126;

// Строки листинга одного 16K-окна. От точек кода (codeAt(адрес)) инструкции декодируются подряд, остальные байты —
// печатная строка (≥ 4 знаков, до 48), заполнение (≥ 16 одинаковых байтов, одна строка) или db по 4 байта.
// Строка данных обрывается на ближайшей точке кода: таблица нечётной длины перед процедурой не должна проглатывать
// начала инструкций. ПЗУ 128K: за таблицей из трёх байт на $3A3F стоит «ld e,$80» на $3A42 — строки db по 4 съедали её
// и следующую «ld a,($5c78)», и код в листинге начинался с «and $01».
// bytes — страница; dataAt(адрес) — байт опознан как данные (иначе строка подсвечивается как неизвестная);
// expand — Map физ. адрес → адрес, вокруг которого свёрнутое заполнение показано по 4 байта
export function layoutRows({ page, base, bytes, codeAt, dataAt, decodeAt, expand = new Map() }) {
  const rows = [], PM = PAGE - 1, end = base + PAGE, clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  // до точки кода: room[смещение] — сколько байтов до ближайшей точки кода, не меньшей этого смещения (0 — сама точка)
  const room = new Uint16Array(PAGE + 1);
  for (let o = PAGE - 1; o >= 0; o--) room[o] = codeAt(base + o) ? 0 : room[o + 1] + 1;
  let a = base;
  while (a < end) {
    const off = a & PM, phys = (page << PAGE_SHIFT) | off, r = room[off];
    if (!r) {
      const dd = decodeAt(a);
      rows.push({ kind: 'ins', addr: a, page, len: dd.len, d: dd, phys });
      a += dd.len;
      continue;
    }
    let n = 0;
    while (n < r && n < 48 && isPrint(bytes[off + n])) n++;
    if (n >= 4) {
      rows.push({ kind: 'str', addr: a, page, len: n, phys, text: String.fromCharCode(...bytes.subarray(off, off + n)) });
      a += n;
      continue;
    }
    const v0 = bytes[off];
    let fn = 1;
    while (fn < r && bytes[off + fn] === v0) fn++;
    if (fn >= 16) {
      const runEnd = a + fn;
      const cut = expand.get(phys);
      if (cut === undefined) { rows.push({ kind: 'fill', addr: a, page, len: fn, phys, val: v0 }); a = runEnd; continue; }
      const dataRow = (x, l) => rows.push({ kind: 'data', addr: x, page, len: l, phys: phys + (x - a), unk: !dataAt(x) });
      const c0 = clamp(cut - 48, a, runEnd), c1 = Math.min(runEnd, c0 + 128);
      if (c0 - a >= 16) rows.push({ kind: 'fill', addr: a, page, len: c0 - a, phys, val: v0 }); else for (let x = a; x < c0; x += 4) dataRow(x, Math.min(4, c0 - x));
      for (let x = c0; x < c1; x += 4) dataRow(x, Math.min(4, c1 - x));
      if (runEnd - c1 >= 16) rows.push({ kind: 'fill', addr: c1, page, len: runEnd - c1, phys: phys + (c1 - a), val: v0 }); else for (let x = c1; x < runEnd; x += 4) dataRow(x, Math.min(4, runEnd - x));
      a = runEnd;
      continue;
    }
    const len = Math.min(4, r);
    rows.push({ kind: 'data', addr: a, page, len, phys, unk: !dataAt(a) });
    a += len;
  }
  return rows;
}

// разбор диапазона на инструкции (для отображения): пока count инструкций или до конца
export function disasmRange(start, count, mem, isCode) {
  const out = [];
  let a = start;
  while (out.length < count && a <= 0xFFFF) {
    const d = decode(a, mem);
    out.push(d);
    a += d.len;
  }
  return out;
}
