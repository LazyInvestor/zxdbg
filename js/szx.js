// SZX (zx-state: Spectaculator, Fuse/libspectrum, SkoolKit…): подпись ZXST, версия (ст., мл.), код машины, флаги —
// затем блоки [id:4][длина:u32][данные]. Читаются регистры (Z80R: AF — слово, то есть первым байтом идёт F),
// порты и рамка (SPCR), AY (AY), страницы ОЗУ (RAMP; флаг 1 — сжатие zlib) и создатель (CRTR: libspectrum до
// 0.5.0 включительно писала AF в обратном порядке). Остальные блоки
// (диски, интерфейсы, ПЗУ) пропускаются. Результат — той же формы, что Spectrum.loadZ80 (machine.js), поэтому
// применяется Spectrum.applyZ80; дополнительно — halted/eiLock/wz (биты флагов Z80R) и такты от прерывания.
import { T } from './i18n.js';
import { inflateRaw } from './inflate.js';

const PAGE = 16384;
// код машины в заголовке SZX → профиль zxdbg: 16K и Timex грузим как 48K (16K-страницы 5 и 2 те же)
const MACHINE = { 0: 's48', 1: 's48', 2: 's128', 3: 'plus2', 4: 'plus3', 5: 'plus3', 6: 'plus3', 7: 'pentagon', 10: 'scorpion', 13: 'pentagon512', 14: 'pentagon1024', 15: 's48', 16: 's128' };
const HAS_1FFD = new Set(['plus3', 'scorpion', 'pentagon1024']);   // порт $1FFD есть у +2A/+3, Scorpion, Pentagon 1024
const latin1 = u8 => new TextDecoder('latin1').decode(u8);
const tagAt = (u8, o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);

export function parseSZX(u8) {
  if (u8.length < 8 || tagAt(u8, 0) !== 'ZXST') throw new Error(T('не SZX: нет подписи ZXST'));
  const major = u8[4], minor = u8[5];
  if (major !== 1) throw new Error(T('не SZX: неподдерживаемая версия {0}.{1}', (major), (minor)));
  const version = (major << 8) | minor;
  let machine = MACHINE[u8[6]];
  if (!machine) throw new Error(T('не SZX: машина не поддерживается (код {0})', (u8[6])));
  const r16 = o => u8[o] | u8[o + 1] << 8;
  const regs = {
    A: 0, F: 0, B: 0, C: 0, D: 0, E: 0, H: 0, L: 0, A2: 0, F2: 0, B2: 0, C2: 0, D2: 0, E2: 0, H2: 0, L2: 0,
    IX: 0, IY: 0, SP: 0, PC: 0, I: 0, R: 0, IFF1: 0, IFF2: 0, IM: 0, border: 0, p7: 0, p1ffd: 0, ay: null, aySel: 0, tLo: -1, tHi: 0,
  };
  const pages = [];
  let swapAF = false, haveRegs = false;

  // обход блоков; fn(id, начало данных, длина)
  const each = fn => {
    let p = 8;
    while (p + 8 <= u8.length) {
      const id = tagAt(u8, p), len = (u8[p + 4] | u8[p + 5] << 8 | u8[p + 6] << 16 | u8[p + 7] << 24) >>> 0, start = p + 8;
      if (start + len > u8.length) throw new Error(T('SZX: блок {0} обрывается за концом файла', (id)));
      fn(id, start, len);
      p = start + len;
    }
    if (p !== u8.length) throw new Error(T('SZX: оборванный заголовок блока'));
  };
  // создатель: libspectrum до 0.5.0 включительно писала AF и AF\' в обратном порядке — A первым; распознаётся
  // только по её тексту в CRTR (как в libspectrum: «libspectrum: 0.5.0.uname…»), иначе порядок предполагается верным
  each((id, s, len) => {
    if (id !== 'CRTR' || len < 36) return;
    const m = /libspectrum: (\d+)\.(\d+)\.(\d+)/.exec(latin1(u8.subarray(s + 36, s + len)));
    if (m && +m[1] === 0 && (+m[2] < 5 || (+m[2] === 5 && +m[3] === 0))) swapAF = true;
  });
  each((id, s, len) => {
    if (id === 'Z80R') {
      if (len !== 37) throw new Error(T('SZX: неизвестная длина блока регистров ({0})', (len)));
      const af = o => (swapAF ? [u8[s + o], u8[s + o + 1]] : [u8[s + o + 1], u8[s + o]]);   // → [A, F]; AF — слово: младший байт F
      [regs.A, regs.F] = af(0);
      [regs.A2, regs.F2] = af(8);
      regs.C = u8[s + 2]; regs.B = u8[s + 3]; regs.E = u8[s + 4]; regs.D = u8[s + 5]; regs.L = u8[s + 6]; regs.H = u8[s + 7];
      regs.C2 = u8[s + 10]; regs.B2 = u8[s + 11]; regs.E2 = u8[s + 12]; regs.D2 = u8[s + 13]; regs.L2 = u8[s + 14]; regs.H2 = u8[s + 15];
      regs.IX = r16(s + 16); regs.IY = r16(s + 18); regs.SP = r16(s + 20); regs.PC = r16(s + 22);
      regs.I = u8[s + 24]; regs.R = u8[s + 25];
      regs.IFF1 = u8[s + 26] ? 1 : 0; regs.IFF2 = u8[s + 27] ? 1 : 0; regs.IM = u8[s + 28] & 3;
      regs.tStates = (u8[s + 29] | u8[s + 30] << 8 | u8[s + 31] << 16 | u8[s + 32] << 24) >>> 0;   // такты от последнего прерывания
      if (version >= 0x0101) {
        const fl = u8[s + 34];
        regs.eiLock = fl & 1 ? 1 : 0;                 // последняя инструкция — EI: прерывание допустится через одну
        regs.halted = !!(fl & 2);
        if (version >= 0x0104) regs.wz = r16(s + 35); // memptr
      }
      haveRegs = true;
    } else if (id === 'SPCR') {
      if (len !== 8) throw new Error(T('SZX: неизвестная длина блока портов ({0})', (len)));
      regs.border = u8[s] & 7;
      regs.p7 = u8[s + 1];
      if (HAS_1FFD.has(machine)) regs.p1ffd = u8[s + 2];
    } else if (id === 'AY\0\0') {
      if (len !== 18) throw new Error(T('SZX: неизвестная длина блока AY ({0})', (len)));
      regs.aySel = u8[s + 1];
      regs.ay = u8.slice(s + 2, s + 18);
    } else if (id === 'RAMP') {
      if (len < 3) throw new Error(T('SZX: короткий блок страницы памяти'));
      const flags = r16(s), page = u8[s + 2];
      if (page > 63) throw new Error(T('SZX: неверный номер страницы памяти ({0})', (page)));
      let data;
      if (flags & 1) {
        const r = inflateRaw(u8, s + 3 + 2);          // zlib: два байта заголовка, затем deflate; контрольная сумма в конце не нужна
        data = r.data;
      } else {
        if (len < 3 + PAGE) throw new Error(T('SZX: страница памяти {0} короче 16K', (page)));
        data = u8.slice(s + 3, s + 3 + PAGE);
      }
      if (data.length !== PAGE) throw new Error(T('SZX: страница памяти {0} развернулась в {1} байт', (page), (data.length)));
      pages.push([page, data]);
    }
  });
  if (!haveRegs) throw new Error(T('не SZX: нет блока регистров Z80R'));
  if (!pages.length) throw new Error(T('не SZX: нет страниц памяти (RAMP)'));
  // Pentagon 512/1024 не имеют своего кода: узнаём по номерам страниц
  if (machine === 'pentagon') { const mx = Math.max(...pages.map(p => p[0])); if (mx >= 32) machine = 'pentagon1024'; else if (mx >= 8) machine = 'pentagon512'; }
  return { regs, pages, machine, version: `${major}.${minor}`, format: 'szx' };
}
