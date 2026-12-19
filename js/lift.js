import { T } from './i18n.js';
// Псевдо-декомпилятор: функция (funcs.js) → C-подобные строки, по одной на инструкцию.
// Регистры — переменные (a,b,c,d,e,h,l; пары bc,de,hl,ix,iy,sp; альтернативные — с суффиксом _),
// память — mem[addr] (байт) / mem16[addr] (слово), порты — in()/out(). Флаги отслеживаются
// символически в пределах базового блока: после cp/or a/bit/inc условные переходы печатаются
// как выражения (if (a == 7) goto L9340;), иначе — if (Z) goto ...;.
import { PAGE } from './consts.js';
import { describeFeatures } from './funcs.js';

const PM = PAGE - 1;
const hx = v => '0x' + (v & 0xFFFF).toString(16);
const h8 = v => '0x' + (v & 0xFF).toString(16).padStart(2, '0');
const PAIRP = { bc: ['b', 'c'], de: ['d', 'e'], hl: ['h', 'l'], ix: ['ix'], iy: ['iy'], sp: ['sp'], af: ['a'], "af'": ['a'] };
const KOF = { b: 'bc', c: 'bc', d: 'de', e: 'de', h: 'hl', l: 'hl', a: 'a', ix: 'ix', ixh: 'ix', ixl: 'ix', iy: 'iy', iyh: 'iy', iyl: 'iy' };
const ROT = { rlc: 'rol8', rrc: 'ror8', rl: 'rl_c', rr: 'rr_c', sla: 'sla', sra: 'sra', sll: 'sll', srl: 'srl' };

// какие регистры пишет инструкция (для сброса отслеживаемых констант)
function effWr(d) {
  const w = [], O = d.ops;
  switch (d.mnem) {
    case 'ld': if (O[0].k === 'r8') w.push(O[0].text); else if (O[0].k === 'rp') w.push(...(PAIRP[O[0].text] || [O[0].text])); break;
    case 'add': case 'adc': case 'sbc': if (O[0].k === 'rp') w.push(...(PAIRP[O[0].text] || [O[0].text])); else w.push('a'); break;
    case 'sub': case 'and': case 'xor': case 'or': case 'rlca': case 'rrca': case 'rla': case 'rra': case 'daa': case 'cpl': case 'neg': case 'rrd': case 'rld': w.push('a'); break;
    case 'inc': case 'dec': w.push(...(O[0].k === 'rp' ? PAIRP[O[0].text] || [O[0].text] : O[0].k === 'r8' && O[0].text !== '(hl)' ? [O[0].text] : [])); break;
    case 'rlc': case 'rrc': case 'rl': case 'rr': case 'sla': case 'sra': case 'sll': case 'srl': w.push(...(O[0].k === 'r8' && O[0].text !== '(hl)' ? [O[0].text] : O[1] && O[1].k === 'r8' ? [O[1].text] : [])); break;
    case 'set': case 'res': if (O[1].k === 'r8' && O[1].text !== '(hl)') w.push(O[1].text); break;
    case 'ex': if (O[0].text === 'af') w.push('a'); else if (O[0].text === 'de') w.push('d', 'e', 'h', 'l'); else w.push(...(PAIRP[O[1].text] || [O[1].text])); break;
    case 'exx': w.push('b', 'c', 'd', 'e', 'h', 'l'); break;
    case 'in': w.push(O[0].text); break;
    case 'pop': w.push(...(PAIRP[O[0].text] || [O[0].text])); break;
    case 'ldi': case 'ldir': case 'ldd': case 'lddr': case 'cpi': case 'cpir': case 'cpd': case 'cpdr': w.push('b', 'c', 'd', 'e', 'h', 'l'); break;
    case 'ini': case 'inir': case 'ind': case 'indr': case 'outi': case 'otir': case 'outd': case 'otdr': w.push('b', 'c', 'h', 'l'); break;
    case 'djnz': w.push('b'); break;
  }
  return w;
}

export function lift(f, prog, ctx = {}) {
  const w = f.win, page = f.page, ins = f.insns;
  const labelOf = la => (ctx.label ? ctx.label(la) : null) || `L${(la & 0xFFFF).toString(16).padStart(4, '0')}`;
  const targetLa = t => { const tp = prog.resolve(t, w, page); return tp === null ? null : (w << 14) | (tp & PM); };
  const inside = la => la !== null && ins.some(x => x.off === (la & PM));
  // предшественники лидеров
  const preds = new Map();
  for (const b of f.blocks) for (const s of b.succ) { const st = f.blocks[s].start; if (!preds.has(st)) preds.set(st, []); preds.get(st).push(b.insns[b.insns.length - 1].off); }
  // циклы do-while: обратная условная передача, голова входит только «снаружи» (до цикла), внутренние метки — только изнутри
  const loopAt = new Map();                 // off задней передачи → голова (off)
  for (const { off, d } of ins) {
    if (d.flow !== 'jcc' && d.flow !== 'djnz') continue;
    const la = targetLa(d.target), t = la === null ? -1 : la & PM;
    if (t < 0 || t >= off || !ins.some(x => x.off === t)) continue;
    const ps = preds.get(t) || [];
    if (!ps.includes(off) || ps.some(p => p !== off && p > t && p < off)) continue;
    let ok = true;
    for (const [st, pl] of preds) if (st > t && st <= off && pl.some(x => x < t || x > off)) { ok = false; break; }
    if (ok) loopAt.set(off, t);
  }
  const loopHeads = new Map(loopAt.size ? [...loopAt].map(([back, head]) => [head, back]) : []);
  const labelTargets = new Map();           // off → метка (цели переходов внутри функции)
  for (const { d } of ins) if ((d.flow === 'jcc' || d.flow === 'jmp') && !d.indirect) { const la = targetLa(d.target); if (inside(la)) labelTargets.set(la & PM, labelOf(la)); }
  const out = [];
  const K = { bc: null, de: null, hl: null, ix: null, iy: null, a: null };   // константы в блоке (аргументы вызовов, порты)
  let F = {};
  const resetK = () => { for (const k in K) K[k] = null; };
  const invalidate = wr => { for (const r of wr) { const p = KOF[r]; if (p) K[p] = null; } };
  const addrExpr = (nn, wide) => {
    const ph = prog.resolve(nn, w, page);
    const nm = ph !== null && ctx.varName ? ctx.varName(ph) : null;
    return nm || `${wide ? 'mem16' : 'mem'}[${hx(nn)}]`;
  };
  const val = (o, d, wide) => {
    switch (o.k) {
      case 'r8': return o.text === '(hl)' ? '*hl' : o.text;
      case 'rp': case 'rp2': return o.text.replace("'", '_');
      case 'n': return h8(o.val);
      case 'nn': return hx(o.val);
      case 'mreg': return { '(hl)': '*hl', '(de)': '*de', '(bc)': '*bc' }[o.text] || o.text;
      case 'mix': return `${d.idx === 2 ? 'iy' : 'ix'}[${o.disp}]`;
      case 'mnn': return addrExpr(o.val, wide);
      default: return o.text === undefined ? '?' : o.text;
    }
  };
  const cond = c => {
    const neg = c === 'nz' || c === 'nc' || c === 'po' || c === 'p';
    const key = c === 'nz' || c === 'z' ? 'Z' : c === 'nc' || c === 'c' ? 'C' : c === 'po' || c === 'pe' ? 'PV' : 'S';
    const e = F[key];
    if (e === undefined) return neg ? `!${key}` : key;
    if (e === '1' || e === '0') return (e === '1') !== neg ? '1' : '0';
    return neg ? `!(${e})` : `(${e})`;
  };
  const flagsCmp = x => { F = { ...F, Z: `a == ${x}`, C: `a < ${x}`, S: `((a - ${x}) & 0x80) != 0` }; };
  const flagsLogic = () => { delete F.PV; delete F.H; delete F.N; F = { ...F, Z: 'a == 0', S: '(a & 0x80) != 0', C: '0' }; };
  const flagsUnknown = () => { F = {}; };
  const drop = (...ks) => { F = { ...F }; for (const k of ks) delete F[k]; };
  let depth = 0;
  for (let i = 0; i < ins.length; i++) {
    const { off, d } = ins[i];
    if (i === 0 || f.blocks.some(b => b.start === off)) { flagsUnknown(); resetK(); }   // граница блока
    const O = d.ops, M = d.mnem, IX = d.idx === 2 ? 'iy' : 'ix';
    let stmt = '', note = '';
    const next = ins[i + 1];
    // цикл do-while: голова (off) и задняя условная передача (off)
    const laT = d.flow === 'jcc' ? targetLa(d.target) : null, tT = laT === null ? -1 : laT & PM;
    const isBack = d.flow === 'jcc' && loopAt.get(off) === tT;
    const isHead = loopHeads.has(off);
    if (isBack) depth--;
    const mergePtr = reg => {                // ld r,(hl); inc hl → r = *hl++
      if (!next || next.off !== off + d.len) return false;
      if (next.d.mnem === 'inc' && next.d.ops[0].text === reg) { stmt = stmt.replace(`*${reg}`, `*${reg}++`); i++; return true; }
      if (next.d.mnem === 'dec' && next.d.ops[0].text === reg) { stmt = stmt.replace(`*${reg}`, `*${reg}--`); i++; return true; }
      return false;
    };
    switch (M) {
      case 'ld': {
        const dst = O[0], src = O[1], wide = dst.k === 'rp' || src.k === 'rp';
        stmt = `${val(dst, d, wide)} = ${val(src, d, wide)};`;
        if (src.k === 'r8' && src.text === 'i') { F = { ...F, Z: 'a == 0' }; }
        else if (src.k === 'r8' && src.text === 'r') { F = { ...F, Z: 'a == 0' }; }
        else if (src.k === 'r8' && src.text === '(hl)') mergePtr('hl');
        else if (src.k === 'r8' && src.text === '(de)') mergePtr('de');
        else if (dst.k === 'r8' && dst.text === '(hl)') mergePtr('hl');
        else if (dst.k === 'r8' && dst.text === '(de)') mergePtr('de');
        else if (dst.k === 'mix') mergePtr(IX);
        break;
      }
      case 'add': case 'adc': case 'sbc': {
        if (O[0].k === 'rp') { stmt = M === 'add' ? `${O[0].text} += ${O[1].text};` : M === 'adc' ? `${O[0].text} = ${O[0].text} + ${O[1].text} + C;` : `${O[0].text} = ${O[0].text} - ${O[1].text} - C;`; drop('C', 'H'); }
        else { const x = val(O[1], d); stmt = M === 'add' ? `a += ${x};` : M === 'adc' ? `a = a + ${x} + C;` : `a = a - ${x} - C;`; drop('C', 'H', 'PV', 'N'); F = { ...F, Z: 'a == 0', S: '(a & 0x80) != 0' }; }
        break;
      }
      case 'sub': { const x = val(O[0], d); stmt = `a -= ${x};`; flagsCmp(x); break; }
      case 'and': { stmt = `a &= ${val(O[0], d)};`; flagsLogic(); break; }
      case 'or': { const x = val(O[0], d); stmt = x === 'a' ? 'test(a);' : `a |= ${x};`; flagsLogic(); break; }
      case 'xor': { const x = val(O[0], d); if (x === 'a') { stmt = 'a = 0;'; F = { Z: '1', S: '0', C: '0' }; } else { stmt = `a ^= ${x};`; flagsLogic(); } break; }
      case 'cp': { const x = val(O[0], d); stmt = `cmp(a, ${x});`; flagsCmp(x); break; }
      case 'inc': case 'dec': {
        const o = O[0], op = M === 'inc' ? '++' : '--';
        if (o.k === 'rp') stmt = `${o.text}${op};`;
        else { const x = val(o, d); stmt = `${x}${op};`; drop('H', 'PV', 'N'); F = { ...F, Z: `x == 0`.replace('x', x), S: `(${x} & 0x80) != 0` }; }
        break;
      }
      case 'rlc': case 'rrc': case 'rl': case 'rr': case 'sla': case 'sra': case 'sll': case 'srl': {
        const x = val(O[0], d);
        stmt = O[1] && O[1].k === 'r8' ? `${val(O[1], d)} = ${x} = ${ROT[M]}(${x});` : `${x} = ${ROT[M]}(${x});`;
        flagsUnknown(); break;
      }
      case 'rlca': stmt = 'a = rol8(a);'; flagsUnknown(); break;
      case 'rrca': stmt = 'a = ror8(a);'; flagsUnknown(); break;
      case 'rla': stmt = 'a = rl_c(a);'; flagsUnknown(); break;
      case 'rra': stmt = 'a = rr_c(a);'; flagsUnknown(); break;
      case 'bit': { const x = val(O[1], d), m = h8(1 << O[0].val); stmt = `test(${x} & ${m});`; F = { Z: `!(${x} & ${m})` }; break; }
      case 'set': stmt = `${val(O[1], d)} |= ${h8(1 << O[0].val)};`; break;
      case 'res': stmt = `${val(O[1], d)} &= ~${h8(1 << O[0].val)};`; break;
      case 'daa': stmt = 'a = daa(a);'; flagsUnknown(); break;
      case 'cpl': stmt = 'a = ~a;'; break;
      case 'neg': stmt = 'a = 0 - a;'; flagsUnknown(); break;
      case 'ccf': stmt = 'C = !C;'; drop('H', 'N'); break;
      case 'scf': stmt = 'C = 1;'; F.C = '1'; break;
      case 'push': stmt = `push(${O[0].text.replace("'", '_')});`; break;
      case 'pop': stmt = `${O[0].text.replace("'", '_')} = pop();`; break;
      case 'call': case 'rst': {
        const la = targetLa(d.target);
        const nm = M === 'rst' ? `rst_${d.target.toString(16)}` : (la !== null && ctx.label ? ctx.label(la) : null) || `sub_${(d.target & 0xFFFF).toString(16)}`;
        const args = Object.entries(K).filter(([, v]) => v !== null).map(([r, v]) => `${r}=${/^(a|f|i|r)$/.test(r) ? h8(v) : hx(v)}`).join(' ');   // пары — целиком, не байт
        const tp = prog.resolve(d.target, w, page), callee = tp !== null ? prog.functionAt(tp) : null;
        const cr = callee !== f ? prog.regsAt(tp) : null;           // рутина ПЗУ — по таблице (js/romfx.js), точно
        note = [args, cr ? `in: ${cr.in.join(' ') || '-'} → out: ${cr.out.join(' ') || '-'}` : '', cr && cr.altIn.length ? `alt-in: ${cr.altIn.join(' ')}` : '', cr && cr.altMod.length ? `alt-mod: ${cr.altMod.join(' ')}` : '']
          .filter(Boolean).join(' · ');
        stmt = d.cond ? `if (${cond(d.cond)}) ${nm}();` : `${nm}();`;
        break;
      }
      case 'ret': case 'reti': case 'retn': stmt = d.cond ? `if (${cond(d.cond)}) return;` : 'return;'; if (M !== 'ret') note = T('из прерывания'); break;
      case 'jp': case 'jr': {
        if (d.indirect) { stmt = `goto *${{ '(hl)': 'hl', '(ix)': 'ix', '(iy)': 'iy' }[O[0].text] || O[0].text};`; break; }
        const la = targetLa(d.target), t = la === null ? -1 : la & PM;
        if (isBack) { stmt = `} while (${cond(d.cond)});`; }
        else { stmt = d.flow === 'jcc' ? `if (${cond(d.cond)}) goto ${labelOf(la ?? d.target)};` : `goto ${labelOf(la ?? d.target)};`; if (!inside(la)) note = T('выход из функции'); }
        break;
      }
      case 'djnz': { const la = targetLa(d.target); if (isBack) stmt = '} while (--b);'; else stmt = `if (--b) goto ${labelOf(la ?? d.target)};`; break; }
      case 'halt': stmt = 'halt();'; note = T('ожидание INT'); break;
      case 'di': stmt = 'di();'; break;
      case 'ei': stmt = 'ei();'; break;
      case 'im': stmt = `im = ${O[0].val};`; break;
      case 'ex': { const a = O[0].text; if (a === 'af') stmt = 'swap(af, af_);'; else if (a === 'de') stmt = 'swap(de, hl);'; else stmt = `swap(${O[1].text}, mem16[sp]);`; break; }
      case 'exx': stmt = 'exx();'; note = T('bc,de,hl ↔ теневые'); break;
      case 'in': {
        const port = O[1].k === 'mreg' ? (K.bc !== null ? hx(K.bc) : 'bc') : (K.a !== null ? hx(K.a << 8 | O[1].val) : `(a << 8) | ${h8(O[1].val)}`);
        stmt = `${O[0].text} = in(${port});`;
        flagsUnknown(); break;
      }
      case 'out': {
        const r = O[1].k === 'r8' ? val(O[1], d) : '0';
        const port = O[0].k === 'mreg' ? (K.bc !== null ? hx(K.bc) : 'bc') : (K.a !== null ? hx(K.a << 8 | O[0].val) : `(a << 8) | ${h8(O[0].val)}`);
        stmt = `out(${port}, ${r});`;
        break;
      }
      case 'rrd': stmt = 'rrd(hl, a);'; flagsUnknown(); break;
      case 'rld': stmt = 'rld(hl, a);'; flagsUnknown(); break;
      case 'ldi': stmt = '*de++ = *hl++; --bc;'; drop('H', 'PV', 'N'); F = { ...F, Z: 'bc == 0' }; break;
      case 'ldir': stmt = 'do *de++ = *hl++; while (--bc);'; drop('H', 'PV', 'N'); F = { ...F, Z: '1' }; break;
      case 'ldd': stmt = '*de-- = *hl--; --bc;'; drop('H', 'PV', 'N'); F = { ...F, Z: 'bc == 0' }; break;
      case 'lddr': stmt = 'do *de-- = *hl--; while (--bc);'; drop('H', 'PV', 'N'); F = { ...F, Z: '1' }; break;
      case 'cpi': stmt = 'cmp(a, *hl++); --bc;'; break;
      case 'cpir': stmt = 'do { cmp(a, *hl++); --bc; } while (!Z && bc != 0);'; flagsUnknown(); break;
      case 'cpd': stmt = 'cmp(a, *hl--); --bc;'; break;
      case 'cpdr': stmt = 'do { cmp(a, *hl--); --bc; } while (!Z && bc != 0);'; flagsUnknown(); break;
      case 'ini': stmt = '*hl++ = in(bc); b--;'; flagsUnknown(); break;
      case 'ind': stmt = '*hl-- = in(bc); b--;'; flagsUnknown(); break;
      case 'inir': stmt = 'do *hl++ = in(bc); while (--b);'; flagsUnknown(); break;
      case 'indr': stmt = 'do *hl-- = in(bc); while (--b);'; flagsUnknown(); break;
      case 'outi': stmt = 'out(bc, *hl++); b--;'; flagsUnknown(); break;
      case 'outd': stmt = 'out(bc, *hl--); b--;'; flagsUnknown(); break;
      case 'otir': stmt = 'do out(bc, *hl++); while (--b);'; flagsUnknown(); break;
      case 'otdr': stmt = 'do out(bc, *hl--); while (--b);'; flagsUnknown(); break;
      case 'nop': stmt = 'nop();'; break;
      default: stmt = `/* ${M} */`;
    }
    if (/^(call|rst|push|pop|ret)/.test(M)) invalidate(['sp']);
    else if (!/^(jp|jr|djnz)/.test(M)) {
      invalidate(effWr(d));
      if (M === 'ld' && O[0].k === 'rp' && O[1].k === 'nn') K[O[0].text] = O[1].val;
      else if (M === 'ld' && O[0].k === 'r8' && O[0].text === 'a' && O[1].k === 'n') K.a = O[1].val;
      else if (M === 'xor' && O[0].text === 'a') K.a = 0;
    }
    const pre = isHead ? [(labelTargets.get(off) || `L${off.toString(16).padStart(4, '0')}`) + ': do {'] : [];
    const line = { off, pre, text: stmt, depth: depth + (isHead ? 1 : 0), d, phys: f.entry - f.off + off };
    if (note) line.note = note;
    out.push(line);
    if (isHead) depth++;
  }
  for (const l of out) {
    const lb = labelTargets.get(l.off);
    if (lb !== undefined && !(l.pre.length && l.pre[0].startsWith(lb + ':'))) l.pre.unshift(lb + ':');
  }
  return out;
}

// текст функции: заголовок (имя, IN/OUT/MOD, признаки) + строки
export function liftText(f, prog, ctx = {}) {
  const name = ctx.name || `sub_${f.off.toString(16).padStart(4, '0')}`;
  const r = prog.regs(f), callers = prog.callersOf(f.entry).length;
  const head = [T("// {0}  {1}{2}  {3} инстр.{4}", (name), (ctx.where || ''), (f.kind === 'block' ? T('  [код без статических вызовов]') : ''), (f.insns.length), (callers ? T("  вызовов: {0}", (callers)) : '')),
    `// IN: ${r.in.join(' ') || '-'}   OUT: ${r.out.join(' ') || '-'}   MOD: ${r.mod.join(' ') || '-'}${r.keep.length ? T('   сохраняет: ') + r.keep.join(' ') : ''}`];
  for (const l of describeFeatures(f, prog)) if (!/^(IN|OUT|MOD):/.test(l)) head.push('// ' + l);
  const body = [];
  for (const l of lift(f, prog, ctx)) {
    for (const p of l.pre) body.push('  '.repeat(Math.max(0, l.depth - (p.endsWith('do {') ? 1 : 0))) + p);
    body.push('  '.repeat(Math.max(0, l.depth)) + l.text + (l.note ? '   // ' + l.note : ''));
  }
  return { head, body, text: head.join('\n') + '\n' + body.join('\n') };
}
