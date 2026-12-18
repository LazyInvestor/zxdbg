import { T } from './i18n.js';
// Минимальный raw-deflate декодер (RFC 1951) без зависимостей: нужен для сжатых блоков .z80-снапшотов.
// Возвращает данные и число съеденных байт (чтобы найти начало следующего блока).
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

class BitReader {
  constructor(u8, pos) { this.u = u8; this.p = pos; this.bit = 0; this.acc = 0; this.n = 0; }
  bits(k) {
    while (this.n < k) {
      if (this.p >= this.u.length) throw new Error(T('inflate: обрыв потока'));   // иначе undefined даёт бесконечный «пустой» блок
      this.acc |= (this.u[this.p++] << this.n); this.n += 8;
    }
    const v = this.acc & ((1 << k) - 1);
    this.acc >>>= k; this.n -= k;
    return v;
  }
  align() { this.acc = 0; this.n = 0; }
}

// канонический код Хаффмана по длинам
function build(lengths) {
  const counts = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i++) counts[lengths[i]]++;
  counts[0] = 0;
  const next = new Uint16Array(16);
  let code = 0;
  for (let b = 1; b < 16; b++) { code = (code + counts[b - 1]) << 1; next[b] = code; }
  const map = new Map();
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) map.set((lengths[i] << 16) | next[lengths[i]]++, i);
  return { counts, next, map, lens: lengths };
}
function decodeSym(br, h) {
  let code = 0, len = 0;
  for (;;) {
    code = (code << 1) | br.bits(1); len++;
    if (len > 15) throw new Error(T('inflate: неверный код'));
    const s = h.map.get((len << 16) | code);
    if (s !== undefined) return s;
  }
}

export function inflateRaw(u8, pos = 0) {
  const br = new BitReader(u8, pos);
  const out = [];
  let total = 0;
  const push = b => { out.push(b); total++; };
  for (;;) {
    const final = br.bits(1), type = br.bits(2);
    if (type === 0) {                                  // несжатый блок
      br.align();
      if (br.p + 4 > u8.length) throw new Error(T('inflate: обрыв потока'));
      const len = u8[br.p] | u8[br.p + 1] << 8; br.p += 4;
      if (br.p + len > u8.length) throw new Error(T('inflate: обрыв потока'));
      for (let i = 0; i < len; i++) push(u8[br.p + i]);
      br.p += len;
    } else {
      let lit, dist;
      if (type === 1) {                                // фиксированные коды
        const l = new Uint8Array(288); l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
        lit = build(l); dist = build(new Uint8Array(30).fill(5));
      } else if (type === 2) {                         // динамические коды
        const hlit = br.bits(5) + 257, hdist = br.bits(5) + 1, hclen = br.bits(4) + 4;
        const cl = new Uint8Array(19), clOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
        for (let i = 0; i < hclen; i++) cl[clOrder[i]] = br.bits(3);
        const clh = build(cl);
        const lengths = new Uint8Array(hlit + hdist);
        for (let i = 0; i < hlit + hdist;) {
          const s = decodeSym(br, clh);
          if (s < 16) lengths[i++] = s;
          else if (s === 16) { const n = 3 + br.bits(2), v = i ? lengths[i - 1] : 0; for (let k = 0; k < n; k++) lengths[i++] = v; }
          else if (s === 17) { const n = 3 + br.bits(3); i += n; }
          else { const n = 11 + br.bits(7); i += n; }
        }
        lit = build(lengths.subarray(0, hlit)); dist = build(lengths.subarray(hlit));
      } else throw new Error(T('inflate: тип блока 3'));
      for (;;) {
        const s = decodeSym(br, lit);
        if (s < 256) push(s);
        else if (s === 256) break;
        else {
          const li = s - 257;
          const len = LEN_BASE[li] + br.bits(LEN_EXTRA[li]);
          const di = decodeSym(br, dist);
          const d = DIST_BASE[di] + br.bits(DIST_EXTRA[di]);
          if (d > total) throw new Error(T('inflate: окно'));
          let src = total - d;
          for (let k = 0; k < len; k++) push(out[src++]);
        }
      }
    }
    if (final) break;
  }
  return { data: Uint8Array.from(out), consumed: br.p - pos };
}
