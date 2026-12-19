// Статический анализ: рекурсивный обход кода от точек входа по текущей карте памяти.
// Результат — в логических адресах этого 64K-пространства; xrefs дополнительно в физических.
import { decode, calcEnd } from './disasm.js';
import { PAGE, PAGE_SHIFT, ROM0 } from './consts.js';

export const XR = { call: 1, jmp: 2, jcc: 3, ref: 4, r: 5, w: 6, data: 7 };
export const XR_NAME = ['', 'call', 'jmp', 'jcc', 'ref', 'read', 'write', 'data'];

// opts: { seeds:[addr], labels: [addr] (именованные адреса — кандидаты в код), forceCode:[addr], forceData:[addr],
//         executed: Uint8Array bitmap по физическим адресам (исполнявшиеся PC),
//         calc28: после RST $28 пропускаются литералы калькулятора (ПЗУ 48K BASIC / редактор 128K) }
export function analyze(mem, map, opts = {}) {
  const phys = a => (map[a >> PAGE_SHIFT] << PAGE_SHIFT) | (a & (PAGE - 1));
  const rd = a => mem[phys(a)];
  const NB = 8192;
  const code = new Uint8Array(NB), bytes = new Uint8Array(NB), data = new Uint8Array(NB);
  const rw = new Uint8Array(65536);                       // флаги чтения/записи для данных
  const gb = (bm, a) => bm[a >> 3] >> (a & 7) & 1;
  const sb = (bm, a) => { bm[a >> 3] |= 1 << (a & 7); };
  const xrefsTo = new Map();                               // phys цели → [phys источника, kind, ...]
  const funcSet = new Set();                               // цели call/rst (логические адреса) → funcs
  const xrefsFrom = new Map();                             // логич. источника → [addr цели, kind, ...]
  const addX = (from, to, kind) => {
    const tp = phys(to);
    if (!xrefsTo.has(tp)) xrefsTo.set(tp, []);
    xrefsTo.get(tp).push(phys(from), kind);
    if (!xrefsFrom.has(from)) xrefsFrom.set(from, []);
    xrefsFrom.get(from).push(to, kind);
  };
  const dataMark = (a, kind) => { sb(data, a); rw[a] |= kind === 'w' ? 2 : kind === 'r' ? 1 : 3; };
  const forcedData = new Set(opts.forceData || []);
  const queue = [];
  const push = a => { a &= 0xFFFF; if (!gb(code, a) && !forcedData.has(a)) queue.push(a); };

  // точки входа
  const romBase = opts.romBase === undefined ? ROM0 : opts.romBase;
  if (map[0] >= romBase) for (const a of [0x0000, 0x0008, 0x0010, 0x0018, 0x0020, 0x0028, 0x0030, 0x0038, 0x0066]) push(a);
  for (const a of opts.seeds || []) push(a);
  for (const a of opts.forceCode || []) push(a);
  if (opts.executed) {                                     // динамические точки: все исполнявшиеся PC
    for (let w = 0; w < 4; w++) {
      const p = map[w], base = p * PAGE;
      for (let off = 0; off < PAGE; off++) if (opts.executed[(base + off) >> 3] >> ((base + off) & 7) & 1) push((w << PAGE_SHIFT) | off);
    }
  }

  const process = () => {
    while (queue.length) {
      let a = queue.pop();
      while (!gb(code, a) && !forcedData.has(a)) {
        // нулевая «прокладка» (nop + ещё ≥7 нулей подряд) — это данные/пустое место: код здесь кончился
        if (rd(a) === 0) {
          let z = 0;
          while (z < 12 && rd((a + z) & 0xFFFF) === 0) z++;
          if (z >= 8) { for (let i = 0; i < z; i++) sb(data, (a + i) & 0xFFFF); break; }
        }
        const d = decode(a, rd);
        sb(code, a);
        for (let i = 0; i < d.len; i++) sb(bytes, a + i);
        if (d.memAddr !== null) { dataMark(d.memAddr, d.memRW); addX(a, d.memAddr, d.memRW === 'w' ? XR.w : XR.r); }
        if (d.flow === 'jmp') { if (!d.indirect) { addX(a, d.target, XR.jmp); push(d.target); } break; }
        if (d.flow === 'jcc') { addX(a, d.target, XR.jcc); push(d.target); }
        else if (d.flow === 'call' || d.flow === 'callcc' || d.flow === 'rst') { addX(a, d.target, XR.call); funcSet.add(d.target); push(d.target); }
        else if (d.flow === 'ret') break;
        else if (d.flow === 'halt') push((a + d.len) & 0xFFFF);
        if (d.flow === 'rst' && d.target === 0x28 && opts.calc28) {   // литералы калькулятора — данные
          const end = calcEnd(a + 1, rd);
          if (end !== null) { for (let x = a + 1; x < end; x++) dataMark(x, 'r'); a = end; continue; }
        }
        a = (a + d.len) & 0xFFFF;
      }
    }
  };
  process();

  // второй проход: метки, стоящие сразу после ret/jp/halt — вероятные точки входа (вызовы через jp (hl), таблицы)
  for (const l of opts.labels || []) {
    if (gb(code, l)) continue;
    if (!gb(bytes, (l - 1) & 0xFFFF)) continue;            // перед меткой заканчивается инструкция
    for (let k = 1; k <= 6; k++) {
      const s2 = (l - k) & 0xFFFF;
      if (!gb(code, s2)) continue;
      const d = decode(s2, rd);
      if (((s2 + d.len) & 0xFFFF) === l && (d.flow === 'ret' || d.flow === 'jmp' || d.flow === 'halt')) push(l);
      break;
    }
  }
  process();

  // функции: цели call/rst
  const funcs = [...funcSet].sort((a, b) => a - b);

  return { map: [...map], code, bytes, data, rw, xrefsTo, xrefsFrom, funcs };
}

// имя авто-метки для адреса (phys) — если нет символа
export function autoLabel(phys, kind, romBase = ROM0) {
  const a = phys & (PAGE - 1);
  const p = phys >> PAGE_SHIFT;
  return `${kind === 'call' ? 'sub' : 'loc'}_${a.toString(16).padStart(4, '0')}${p < romBase ? '_' + p : ''}`;
}
