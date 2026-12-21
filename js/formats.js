import { T } from './i18n.js';
// Форматы файлов ZX Spectrum: лента (TAP/TZX → поток импульсов), диски (TRD/SCL),
// читы (POK), определение формата и сборка Z80-снапшота. Чистый ES-модуль: без DOM,
// без Node-API, единственный импорт — ./consts.js. Вёрстка сверена с исходниками:
//   TRD: fuse peripherals/disk/trdos.c (trdos_read_spec/trdos_read_dirent) — каталог
//        (имя 0-7, тип 8, param1 9-10, param2 11-12, длина в секторах 13, сектор 14,
//        дорожка 15) и системный сектор (225 первый свободный сектор, 226 дорожка,
//        227 тип диска, 228 число файлов, 229-230 свободные сектора, 231 id=0x10,
//        244 удалённые, 245-252 метка); линейный образ: смещение = (дорожка*16+сектор-1)*256
//        (UnrealSpeccyP devices/fdd/fdd_trd.cpp: cyl=pos/32, side=(pos/16)&1).
//   SCL: UnrealSpeccyP devices/fdd/fdd_scl.cpp (ReadScl/WriteScl): 'SINCLAIR', число файлов
//        (байт 8), записи по 14 байт (= первые 14 байт каталога TRDOS), данные подряд,
//        в конце контрольная сумма u32 LE по всем байтам. (Задание упоминало 0x00 и
//        16-байтные списки секторов — в реальном формате их нет.)
//   TZX: libspectrum tzx_read.c — поля блоков 0x10..0x5A (в 0x11 после «one pulse» идёт
//        число пилотных импульсов u16, а длительности в µs; 0x18 CSW: u32 размер, внутри
//        пауза/частота 24 бит/сжатие/число импульсов; 0x15: TSP, пауза, биты, длина u24).
//   Z80: спецификация z80-format.html (rk.nvg.ntnu.no) и libspectrum z80.c; сжатие блоков —
//        RLE «ED ED <число> <байт>» (не deflate/zlib); страницы 3-10 = ОЗУ 0-7, для 48K —
//        страницы 4,5,8 = $8000,$C000,$4000 (Fuse) или цельный блок. makeZ80 оставлен для
//        round-trip теста; приложение пишет снапшоты через Spectrum.saveZ80.
import { PAGE } from './consts.js';

const le16 = (u8, o) => u8[o] | u8[o + 1] << 8;
const str = (u8, o, n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(u8[o + i]); return s; };
const clean = s => s.replace(/[\x00\s]+$/, '').replace(/[\x00-\x1f]/g, '?');
// имя файла в наборе символов ZX Spectrum: 32–126 — ASCII (кроме 94 «↑», 96 «£», 127 «©»), 128–143 — UDG A..U,
// 144–159 — блоки 2×2, 160–164 — треугольники и круг. Остальные коды (165–255: на 48K это не глифы, на клонах —
// национальные шрифты со своей раскладкой) показываются как {xx}
// код 144 + n: биты n — 8 верхний левый, 4 верхний правый, 2 нижний левый, 1 нижний правый квадрант 2×2
const ZX_QUAD = [' ', '▗', '▖', '▄', '▝', '▐', '▞', '▟', '▘', '▚', '▌', '▙', '▀', '▜', '▛', '█'];
export function zxChar(b) {
  if (b === 0x5E) return '↑';
  if (b === 0x60) return '£';
  if (b === 0x7F) return '©';
  if (b >= 0x20 && b < 0x7F) return String.fromCharCode(b);
  if (b >= 0x80 && b < 0x90) return '{' + String.fromCharCode(0x41 + b - 0x80) + '}';
  if (b >= 0x90 && b < 0xA0) return ZX_QUAD[b - 0x90];
  if (b >= 0xA0 && b < 0xA5) return '◢◣◤◥●'[b - 0xA0];
  if (b < 0x20) return b ? '?' : '';
  return '{' + b.toString(16).toUpperCase().padStart(2, '0') + '}';
}
const zstr = (u8, o, n) => { let s = ''; for (let i = 0; i < n; i++) s += zxChar(u8[o + i]); return s; };
const hx = v => '0x' + v.toString(16).toUpperCase();
import { looksLikeCodeMap } from './codemap.js';

// стандартные тактовые durations ROM-загрузчика (3.5 МГц)
const PILOT_T = 2168, SYNC1_T = 667, SYNC2_T = 735, BIT0_T = 855, BIT1_T = 1710;
const PILOT_HDR = 8071, PILOT_DAT = 3223;       // по заданию (libspectrum: 8063/3223, USP: 8064)
const T_MS = 3500;                              // тактов в мс (3.5 МГц)
const PAUSE_T = 1000 * T_MS;                    // пауза между блоками TAP: 1 c
const HDR_TYPES = ['Program', 'Числовой массив', 'Символьный массив', 'Байты'];
const us2t = v => Math.round(v * 3.5);          // мкс → такты (TZX)

// декод 17-байтного заголовка BASIC: тип, имя, длина, param1, param2
function _hdrInfo(b) {
  const typeCode = b[0], param1 = le16(b, 13), param2 = le16(b, 15);
  return { typeCode, name: clean(zstr(b, 1, 10)), length: le16(b, 11), param1, param2,
           start: typeCode === 3 ? param1 : 0 };
}
// итоговая проверка: XOR флага и данных должен дать 0
function _parity(flag, body, crc) {
  let x = flag; for (let i = 0; i < body.length; i++) x ^= body[i];
  return x === crc;
}

// ---------- TAP ----------

// последовательность [len:u16][flag:u8][data len-1] → нормализованные блоки
export function parseTAP(u8) {
  const out = [];
  let p = 0, prevHeader = -1;
  while (p + 2 <= u8.length) {
    const len = le16(u8, p);
    if (len === 0) break;                                  // нулевая длина — конец
    if (p + 2 + len > u8.length) throw new Error(T("TAP: оборванный блок на смещении {0}", (p)));
    const flag = u8[p + 2];
    const raw = u8.slice(p + 3, p + 2 + len);              // данные + КС
    const body = raw.subarray(0, raw.length - 1);
    const hdr = flag === 0 && body.length === 17;
    const blk = {
      index: out.length, type: hdr ? 'header' : 'data', flag, name: '', typeCode: -1,
      start: 0, length: body.length, param1: 0, param2: 0, crc: raw[raw.length - 1],
      wire: u8.slice(p + 2, p + 2 + len),                  // что реально идёт в ленту: флаг + данные + КС
      parityOk: _parity(flag, body, raw[raw.length - 1]), data: body, offset: p,
    };
    if (hdr) { Object.assign(blk, _hdrInfo(body), { typeCode: body[0] }); prevHeader = blk.index; }
    else if (prevHeader >= 0) blk.headerIndex = prevHeader;
    blk.text = _blockText(blk);
    out.push(blk);
    p += 2 + len;
  }
  return out;
}

// ---------- TZX 1.20 ----------

// разбор блоков TZX (поля по tzx_read.c); каждый блок получает русское описание .text
export function parseTZX(u8) {
  if (u8.length < 10 || str(u8, 0, 7) !== 'ZXTape!') throw new Error(T('TZX: нет сигнатуры ZXTape!'));
  if (u8[7] !== 0x1a) throw new Error(T('TZX: нет маркера 0x1A после сигнатуры'));
  const out = [];
  let p = 10;
  const need = n => { if (p + n > u8.length) throw new Error(T("TZX: оборванный блок на смещении {0}", (p))); };
  const b8 = () => { need(1); return u8[p++]; };
  const b16 = () => { need(2); const v = le16(u8, p); p += 2; return v; };
  const b24 = () => { need(3); const v = u8[p] | u8[p + 1] << 8 | u8[p + 2] << 16; p += 3; return v; };
  const b32 = () => { need(4); const v = (u8[p] | u8[p + 1] << 8 | u8[p + 2] << 16 | u8[p + 3] << 24) >>> 0; p += 4; return v; };
  const bytes = n => { need(n); const s = u8.slice(p, p + n); p += n; return s; };
  const txt = n => str(bytes(n), 0, n);
  const jumpOf = v => v >= 32768 ? v - 65536 : v;          // 0x23 — знаковое смещение
  const normWire = (wire, bits) => {                        // «0 бит в последнем байте» → байт лишний
    return !bits && wire.length ? { wire: wire.subarray(0, wire.length - 1), bits: 8 }
                                 : { wire, bits: Math.min(bits || 8, 8) };
  };
  while (p < u8.length) {
    const id = b8(), offset = p - 1;
    const blk = { index: out.length, id, offset, type: 'meta', data: null, length: 0 };
    switch (id) {
      case 0x10: {                                        // стандартная скорость (как TAP)
        blk.pauseMs = b16();
        const raw = bytes(b16());                         // флаг + данные + КС
        blk.wire = raw;
        if (raw.length) {
          blk.flag = raw[0];
          blk.data = raw.subarray(1, raw.length - 1);
          blk.length = blk.data.length;
          blk.crc = raw[raw.length - 1];
          blk.parityOk = _parity(blk.flag, blk.data, blk.crc);
          if (blk.flag === 0 && blk.data.length === 17) Object.assign(blk, _hdrInfo(blk.data), { typeCode: blk.data[0] });
        } else { blk.flag = 0; blk.data = raw; blk.crc = 0; blk.parityOk = false; }   // пустой блок — обрыв, но не исключение
        blk.type = blk.flag === 0 && blk.data?.length === 17 ? 'header' : 'data';
        break;
      }
      case 0x11: {                                        // turbo: pilot,s1,s2,0,1,Nпилот,биты,пауза,len u24
        blk.pilot = b16(); blk.sync1 = b16(); blk.sync2 = b16(); blk.bit0 = b16(); blk.bit1 = b16();
        blk.pilotPulses = b16(); blk.bitsLast = b8(); blk.pauseMs = b16();
        const nb = normWire(bytes(b24()), blk.bitsLast);
        blk.wire = nb.wire; blk.bitsLast = nb.bits;
        if (blk.wire.length > 1) {                        // у turbo, как у TAP, есть флаг и байт КС
          blk.flag = blk.wire[0];
          blk.data = blk.wire.subarray(1, blk.wire.length - 1);
          blk.crc = blk.wire[blk.wire.length - 1];
          blk.length = blk.data.length;
          blk.parityOk = _parity(blk.flag, blk.data, blk.crc);
        } else { blk.flag = blk.wire[0] || 0; blk.data = new Uint8Array(0); blk.crc = 0; blk.parityOk = false; }
        blk.type = 'data';
        break;
      }
      case 0x12: blk.pulseLen = b16(); blk.count = b16(); blk.type = 'tone'; break;
      case 0x13: { blk.count = b8(); blk.pulses = []; for (let i = 0; i < blk.count; i++) blk.pulses.push(b16()); blk.type = 'pulses'; break; }
      case 0x14: {                                        // чистые данные: 0,1,биты,пауза,len u24
        blk.bit0 = b16(); blk.bit1 = b16(); blk.bitsLast = b8(); blk.pauseMs = b16();
        const nb = normWire(bytes(b24()), blk.bitsLast);
        blk.data = nb.wire; blk.bitsLast = nb.bits; blk.length = blk.data.length; blk.type = 'pure';
        break;
      }
      case 0x15: {                                        // прямая запись: TSP, пауза, биты, len u24
        blk.tsp = b16(); blk.pauseMs = b16(); blk.bitsLast = b8();
        const nb = normWire(bytes(b24()), blk.bitsLast);
        blk.data = nb.wire; blk.bitsLast = nb.bits; blk.length = blk.data.length; blk.type = 'direct';
        break;
      }
      case 0x18: {                                        // CSW: u32 размер, пауза, Гц 24б, сжатие, импульсы u32, RLE
        const size = b32();
        if (size < 10) throw new Error(T('TZX 0x18: слишком короткий блок'));
        blk.pauseMs = b16();
        blk.rate = b16() | b8() << 16;
        if (!(blk.rate > 0)) throw new Error(T('TZX 0x18: нулевая частота дискретизации CSW'));
        blk.compression = b8();
        blk.pulses = b32();
        blk.rle = bytes(size - 10);
        if (blk.compression === 2) throw new Error(T('TZX 0x18: zlib-сжатие CSW не поддерживается'));
        if (blk.compression !== 1) throw new Error(T("TZX 0x18: неизвестное сжатие {0}", (blk.compression)));
        blk.type = 'csw';
        break;
      }
      case 0x19: blk.skip = b32(); bytes(blk.skip); break;             // обобщённые данные — пропускаем
      case 0x20: blk.pauseMs = b16(); blk.type = 'pause'; break;       // пауза (0 = стоп ленты)
      case 0x21: blk.name = txt(b8()); break;                          // начало группы
      case 0x22: break;                                                // конец группы
      case 0x23: blk.jump = jumpOf(b16()); break;                      // относительный переход
      case 0x24: blk.count = b16(); break;                             // начало цикла
      case 0x25: break;                                                // конец цикла
      case 0x26: { const n = b16(); bytes(n * 2); break; }            // CALL: число вызовов и столько же знаковых смещений
      case 0x27: break;                                                // RETURN
      case 0x28: { const n = b16(); for (let i = 0; i < n; i++) bytes(b16()); break; }   // SELECT: число пунктов, затем [длина + данные]
      case 0x2A: bytes(b32()); blk.stop48 = true; break;               // стоп ленты в 48K — пропускаем
      case 0x2B: bytes(b32()); blk.level = b8() & 1; break;            // установить уровень сигнала
      case 0x30: blk.label = txt(b8()); break;                         // описание
      case 0x31: b8(); blk.label = txt(b8()); break;                   // сообщение
      case 0x32:                                                     // архивная информация
        bytes(2);
        const c = b8(); blk.items = [];
        for (let i = 0; i < c; i++) blk.items.push([b8(), txt(b8())]);
        blk.label = archiveLabel(blk.items);
        break;
      case 0x33: {                                                     // аппаратные типы
        const c = b8(); blk.items = [];
        for (let i = 0; i < c; i++) blk.items.push([b8(), b8(), b8()]);
        break;
      }
      case 0x34: bytes(8); break;                          // информация эмулятора (UNVERIFIED: 8 байт по спеке, в tzx_read.c блока нет)
      case 0x35: blk.label = txt(16); bytes(b32()); break; // свой блок: имя 16 байт + u32 размер
      case 0x36: b8(); bytes(b32()); break;                // снапшот (UNVERIFIED: формат u8 + размер u32)
      case 0x5A: bytes(9); break;                          // клей: 'ZXTape!' + версия (всего 64 байта)
      case 0xEA: bytes(9); break;                          // склейка файлов: сигнатура + версия
      default: throw new Error(T("TZX: неизвестный блок 0x{0} на смещении {1}", (id.toString(16)), (p - 1)));
    }
    blk.text = _blockText(blk);
    out.push(blk);
  }
  return out;
}

// ---------- описание блоков (по-русски) ----------

function _blockText(b) {
  switch (b.type) {
    case 'header': {
      const t = HDR_TYPES[b.typeCode] ? T(HDR_TYPES[b.typeCode], b.typeCode) : T("тип {0}", b.typeCode);
      let s = T("заголовок: {0} «{1}», {2} байт", (t), (b.name), (b.length));
      if (b.typeCode === 3) s += T(", старт {0}", (hx(b.param1)));
      else if (b.typeCode === 0 && b.param1 > 0 && b.param1 < 10000) s += T(", строка {0}", (b.param1));
      return s;
    }
    case 'data': return T("данные: {0} байт, флаг 0x{1}", (b.length), ((b.flag ?? 0).toString(16).padStart(2, '0').toUpperCase())) +
      (b.parityOk != null ? (b.parityOk ? T(', КС ок') : T(', ОШИБКА КС')) : '');
    case 'tone': return T("тон {0} мкс × {1}", (b.pulseLen), (b.count));
    case 'pulses': return T("импульсы ({0})", (b.count));
    case 'pure': return T("чистые данные: {0} байт", (b.length));
    case 'direct': return T("прямая запись: {0} сэмплов", (b.length));
    case 'csw': return T("CSW: до {0} импульсов, {1} Гц", (b.pulses), (b.rate));
    case 'pause': return T("пауза {0} мс{1}", (Number(b.pauseMs.toPrecision(4))), (b.pauseMs === 0 ? T(' (стоп ленты)') : ''));   // 1642.351429 → 1642, 0.000285714 → 0.0002857
    case 'stop': return T('стоп ленты') + (b.flags & 1 ? T(' (только 48K)') : '');
    case 'group': return T("группа «{0}»", (b.name));
    default: return b.label ? `«${b.label}»` : b.name ? `«${b.name}»` : T("блок TZX 0x{0}", (b.id?.toString(16)));
  }
}

// архивная информация (TZX 0x32, строки PZXT): [id | тег, текст]… → название и «тег: значение» через « · ».
// В TZX id от $10 — своё описание для следующего пункта; 0 — название
const ARCHIVE_TAGS = { 1: () => T('издатель'), 2: () => T('автор'), 3: () => T('год'), 4: () => T('язык'), 5: () => T('тип'), 6: () => T('цена'), 7: () => T('загрузчик'),
  8: () => T('происхождение'), 9: () => T('комментарий'), 0xff: () => T('комментарий') };
export function archiveLabel(items) {
  const out = [];
  let own = '';
  for (const [id, text] of items) {
    if (typeof id === 'number' && id >= 0x10) { own = text; continue; }
    const tag = own || (typeof id === 'number' ? (ARCHIVE_TAGS[id] || (() => id ? '#' + id : ''))() : id);
    out.push(tag ? `${tag}: ${text}` : text);
    own = '';
  }
  return out.join(' · ');
}

// ---------- класс Tape ----------

// Лента = поток импульсов (полупериодов) в тактах; уровень переключается на границе каждого.
// Уровень во время паузы — 0. После последнего импульса уровень 0 и done=true.
export class Tape {
  constructor(pulses, marks = [], blocks = [], meta = {}, _levels = null) {
    this.pulses = pulses;
    this.marks = marks;
    this.blocks = blocks;
    this.meta = meta;
    const n = pulses.length;
    const starts = this._starts = new Float64Array(n + 1);   // префиксные суммы: начало импульса i
    for (let i = 0; i < n; i++) starts[i + 1] = starts[i] + pulses[i];
    this._levels = _levels || Uint8Array.from({ length: n }, (_, i) => i & 1);
    this._blockAt = blocks.map(b => b.startPulse || 0);
    this._pos = 0;
    this._off = 0;                        // абсолютное время, отвечающее starts[0]
    this._anchor = true;                  // off зафиксирован
    this._playing = false;
    this._done = n === 0;
  }
  get playing() { return this._playing; }
  get done() { return this._done; }
  get pos() { return this._pos; }
  get block() {                            // текущий блок по позиции (двоичный поиск)
    const bs = this._blockAt;
    let lo = 0, hi = bs.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bs[m] <= this._pos) lo = m; else hi = m - 1; }
    return bs.length ? lo : -1;
  }
  // абсолютное время t (такты от сбора машины); не играет → 0
  levelAt(t) {
    if (!this._playing || this._done) return 0;
    if (!this._anchor) { this._off = t - this._starts[this._pos]; this._anchor = true; }
    const S = this._starts, n = this.pulses.length;
    if (this._off + S[n] <= t) return this._finish();      // конец ленты — тоже со сдвигом (иначе любая лента короче времени работы машины «кончалась» сразу)
    const at = this._off + S[this._pos];
    if (t < at || t - at > 350000) return this._seekTo(t);   // назад или далеко вперёд — поиск
    let pos = this._pos;
    while (pos < n && this._off + S[pos + 1] <= t) pos++;    // последовательное продвижение O(1)
    this._pos = pos;
    return this._levels[pos];
  }
  _seekTo(t) {
    const S = this._starts, n = this.pulses.length;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this._off + S[m] <= t) lo = m; else hi = m - 1; }
    this._pos = lo;
    return this._levels[lo];
  }
  _finish() { this._done = true; this._playing = false; this._pos = this.pulses.length; return 0; }
  play() { if (this._done) this.rewind(); this._playing = true; this._anchor = false; }
  pause() { this._playing = false; this._anchor = false; }
  stop() { this._playing = false; this.rewind(); }
  rewind() { this._pos = 0; this._off = 0; this._anchor = false; this._done = this.pulses.length === 0; }   // якорь переустановится на первом levelAt
  startBlock(i) { this.seekBlock(i); this.play(); }
  seekBlock(i) {                            // перемотка к началу блока i, состояние play/pause сохраняется
    const b = this.blocks[i];
    if (!b) return;
    this._pos = b.startPulse || 0;
    this._done = false;
    this._anchor = false;
  }
  state() {
    const p = Math.min(this._pos, this.pulses.length);
    return { playing: this._playing, block: this.block, pos: p, blocks: this.blocks.length,
             ms: this._starts[p] / T_MS };           // от начала ленты: якорь (_off — машинное время включения) в позицию не входит
  }
  static fromTAP(u8) { return tapeFromTAP(u8); }
  static fromTZX(u8) { return tapeFromTZX(u8); }
}

// строим импульсы одного ROM-блока (пилот, синхронизация, биты, терминирующий полутакт)
function _emit(builder, { pilotT, pilotPulses, sync, sync1 = SYNC1_T, sync2 = SYNC2_T,
                           data, bitsLast = 8, bit0 = BIT0_T, bit1 = BIT1_T, term, pauseT }) {
  const { pulse } = builder;
  for (let i = 0; i < pilotPulses; i++) pulse(pilotT);
  if (sync) { pulse(sync1); pulse(sync2); }
  let last = 0;
  if (data) for (let i = 0; i < data.length; i++) {
    const nb = i === data.length - 1 ? Math.min(bitsLast || 8, 8) : 8;
    for (let k = 7; k >= 8 - nb; k--) {
      const t = (data[i] >> k) & 1 ? bit1 : bit0;
      pulse(t); pulse(t);
      last = t;
    }
  }
  if (term && last) pulse(last >> 1);       // терминирующий полутакт после последнего бита
  builder.pause(pauseT);
}

// Импульсов в ленте не может быть сколько угодно: маленький TZX/TAP с огромными счётчиками (тон на 65535 импульсов
// × 2000 блоков = 10 КБ) разворачивался в сотни миллионов импульсов и гигабайты памяти. Оценка — до построения.
const MAX_PULSES = 48e6;                           // ≈ часы плотного сигнала; реальные ленты — миллионы
export function estimatePulses(t0) {
  if (!t0) return 0;
  return (t0.tone?.count || 0) + (t0.tone?.pulses?.length || 0) + (t0.csw ? t0.csw.rle.length : 0) + (t0.pilotPulses || 0)
    + (t0.sync ? 2 : 0) + (t0.data ? t0.data.length * 16 + 1 : 0) + (t0.pauseT > 0 ? 1 : 0);
}
function _checkTapeSize(summaries) {
  let n = 0;
  for (const b of summaries) { n += estimatePulses(b._timing); if (n > MAX_PULSES) break; }
  if (n > MAX_PULSES) throw new Error(T('лента слишком длинная: больше {0} млн импульсов', (MAX_PULSES / 1e6)));
}
// общий конструктор ленты из блоков: блоки получают startPulse, ms и метки начала/конца
function _buildTape(summaries, meta) {
  _checkTapeSize(summaries);
  const durs = [], lvls = [], marks = [], out = [];
  let lvl = 0, tAcc = 0;
  const builder = {
    pulse(t) { durs.push(t); lvls.push(lvl); lvl ^= 1; tAcc += t; },
    pause(t) { if (t > 0) { durs.push(t); lvls.push(0); tAcc += t; } lvl = 1; },
  };
  for (const b of summaries) {
    const startPulse = durs.length, startT = tAcc;
    b.startPulse = startPulse;
    _emit(builder, b._timing);
    delete b._timing;
    b.ms = (tAcc - startT) / T_MS;
    marks.push({ t: startPulse, block: b.index, kind: 'start' }, { t: Math.max(durs.length - 1, startPulse), block: b.index, kind: 'end' });
    out.push(b);
  }
  return new Tape(Int32Array.from(durs), marks, out, meta, Uint8Array.from(lvls));
}

export function tapeFromTAP(u8) {
  const blocks = parseTAP(u8).map(b => ({ ...b }));
  for (const b of blocks) {
    b._timing = {
      pilotT: PILOT_T, pilotPulses: b.type === 'header' ? PILOT_HDR : PILOT_DAT,
      sync: true, data: b.wire, term: true, pauseT: PAUSE_T,      // в ленту идёт флаг+данные+КС
    };
  }
  return _buildTape(blocks, { source: 'tap' });
}

export function tapeFromTZX(u8) {
  const all = parseTZX(u8);
  const blocks = [];
  let idx = 0, stopped = false, guard = 0;
  for (let j = 0; j < all.length && !stopped; j++) {
    if (++guard > 100000) throw new Error(T('TZX: слишком много переходов (цикл 0x23?)'));
    const src = all[j];
    if (src.id === 0x23) {                                        // относительный переход (следующий = j + jump)
      const to = j + src.jump;
      if (to < 0 || to > all.length) throw new Error(T('TZX: блок 0x23 переходит за пределы файла'));   // иначе все[j] === undefined
      j = to - 1; continue;
    }
    const b = { index: idx++, id: src.id, type: src.type, flag: src.flag ?? 0, name: src.name || '',
                label: src.label || '', start: 0, length: src.length || 0, param1: 0, param2: 0,
                parityOk: src.parityOk ?? null, data: src.data, offset: src.offset, text: src.text };
    let timing = null;
    switch (src.id) {
      case 0x10: case 0x11: {
        const std = src.id === 0x10;
        timing = {
          pilotT: std ? PILOT_T : us2t(src.pilot),
          pilotPulses: std ? (src.flag === 0 ? PILOT_HDR : PILOT_DAT) : src.pilotPulses,
          sync: true,
          sync1: std ? SYNC1_T : us2t(src.sync1), sync2: std ? SYNC2_T : us2t(src.sync2),
          data: src.wire, bitsLast: src.bitsLast,          // в ленту идёт флаг+данные+КС
          bit0: std ? BIT0_T : us2t(src.bit0), bit1: std ? BIT1_T : us2t(src.bit1),
          term: std,                          // у turbo терминатора нет
          pauseT: src.pauseMs * T_MS,
        };
        if (src.type === 'header') { Object.assign(b, _hdrInfo(src.data), { typeCode: src.data[0] }); }
        break;
      }
      case 0x12: {                            // чистый тон
        const t = us2t(src.pulseLen);
        timing = { pilotT: t, pilotPulses: 0, sync: false, data: null, term: false, pauseT: 0 };
        timing.tone = { t, count: src.count };
        b.type = 'tone';
        break;
      }
      case 0x13:                              // последовательность импульсов
        timing = { pilotT: 0, pilotPulses: 0, sync: false, data: null, term: false, pauseT: 0 };
        timing.tone = { t: 0, count: 0, pulses: src.pulses.map(us2t) };
        b.type = 'pulses';
        break;
      case 0x14:
        timing = { pilotT: 0, pilotPulses: 0, sync: false, data: src.data, bitsLast: src.bitsLast,
                   bit0: us2t(src.bit0), bit1: us2t(src.bit1), term: false, pauseT: src.pauseMs * T_MS };
        b.type = 'pure';
        break;
      case 0x15:
        timing = { pilotT: 0, pilotPulses: 0, sync: false, data: src.data, bitsLast: src.bitsLast,
                   bit0: us2t(src.tsp), bit1: us2t(src.tsp), term: false, pauseT: src.pauseMs * T_MS };
        b.type = 'direct';
        break;
      case 0x18: {                            // CSW RLE: 0 → экранированные 4 байта u32 LE
        b.type = 'csw';
        timing = { pilotT: 0, pilotPulses: 0, sync: false, data: null, term: false, pauseT: src.pauseMs * T_MS };
        timing.csw = { rle: src.rle, scale: 3500000 / src.rate };
        break;
      }
      case 0x20:
        b.type = 'pause';
        timing = { pilotT: 0, pilotPulses: 0, sync: false, data: null, term: false, pauseT: src.pauseMs * T_MS };
        if (src.pauseMs === 0) stopped = true;                 // 0 мс = стоп ленты
        break;
      case 0x2B:
        timing = { pilotT: 0, pilotPulses: 0, sync: false, data: null, term: false, pauseT: 0, setLevel: src.level };
        break;
      case 0x2A: stopped = true; break;      // стоп-в-48K: ленту обрываем (остальное игнорируем)
      default:                               // мета-блоки времени не занимают
        b.ms = 0;
        blocks.push(b);
        continue;
    }
    b._timing = timing;
    blocks.push(b);
  }
  return _buildTapeTZX(blocks, { source: 'tzx', stopped });
}

// вариант _buildTape с тонами/CSW/уровнем (у 0x12/0x13/0x15/0x18 нестандартная эмиссия)
function _buildTapeTZX(summaries, meta) {
  _checkTapeSize(summaries);
  const durs = [], lvls = [], marks = [], out = [];
  let lvl = 0, tAcc = 0;
  const pulse = (t, forced) => { durs.push(t); lvls.push(forced != null ? forced : lvl); lvl = (forced != null ? forced : lvl) ^ 1; tAcc += t; };
  const pause = t => { if (t > 0) { durs.push(t); lvls.push(0); tAcc += t; } lvl = 1; };
  for (const b of summaries) {
    const startPulse = durs.length, startT = tAcc;
    b.startPulse = startPulse;
    const t0 = b._timing;
    if (t0) {
      if (t0.setLevel != null) lvl = t0.setLevel;
      if (t0.tone?.count && !t0.tone.pulses) for (let i = 0; i < t0.tone.count; i++) pulse(t0.tone.t);
      if (t0.tone?.pulses) for (const p of t0.tone.pulses) pulse(p);
      if (t0.csw) {
        const { rle, scale } = t0.csw;
        let i = 0;
        while (i < rle.length) {
          const v = rle[i++];
          if (v) pulse(Math.round(v * scale));
          else {
            if (i + 4 > rle.length) throw new Error(T('TZX 0x18: оборванный RLE-эскейп'));
            pulse(Math.round(((rle[i] | rle[i + 1] << 8 | rle[i + 2] << 16 | rle[i + 3] << 24) >>> 0) * scale));     // u32: без >>> 0 длины ≥ 2^31 отрицательные
            i += 4;
          }
        }
      }
      if (t0.pilotPulses) for (let i = 0; i < t0.pilotPulses; i++) pulse(t0.pilotT);
      if (t0.sync) { pulse(t0.sync1 ?? SYNC1_T); pulse(t0.sync2 ?? SYNC2_T); }
      if (t0.data) {
        let last = 0;
        const single = t0.bit0 === t0.bit1;                     // 0x15: один импульс на бит, уровень = бит
        for (let i = 0; i < t0.data.length; i++) {
          const nb = i === t0.data.length - 1 ? Math.min(t0.bitsLast || 8, 8) : 8;
          for (let k = 7; k >= 8 - nb; k--) {
            const bit = (t0.data[i] >> k) & 1;
            const t = bit ? t0.bit1 : t0.bit0;
            if (single) pulse(t, bit); else { pulse(t); pulse(t); }
            last = t;
          }
        }
        if (t0.term && last) pulse(last >> 1);
      }
      pause(t0.pauseT);
    }
    delete b._timing;
    b.ms = (tAcc - startT) / T_MS;
    marks.push({ t: startPulse, block: b.index, kind: 'start' }, { t: Math.max(durs.length - 1, startPulse), block: b.index, kind: 'end' });
    out.push(b);
  }
  return new Tape(Int32Array.from(durs), marks, out, meta, Uint8Array.from(lvls));
}

// ---------- PZX ----------

// PZX (Fuse, ZEsarUX, pzxtools): блоки [id:4][длина:u32][данные], время — в тактах.
//   PZXT — версия ([ст.][мл.]) и произвольный текст; BRWS — описание; PAUS — dword: бит 31 — уровень, мл. 31 бит — длительность;
//   PULS — слова: меньше $8000 — один импульс такой длительности, иначе счётчик повторов (мл. 15 бит, 0 = 1) и
//   длительность (с битом 15 — длинная: (мл. 15 бит << 16) | следующее слово). Уровень переключается в конце каждого
//   импульса, в PULS начинается с 0;
//   DATA — [биты: dword, бит 31 — начальный уровень][хвост: word][p0][p1][p0 слов][p1 слов][байты, ст. бит первым]:
//   бит кодируется p0 или p1 импульсами, после последнего бита — ещё один («хвост»);
//   STOP — стоп-лента (флаги: бит 0 — «только 48K»): дальше лента не играется, как у 0x2A в TZX.
// Нечётное число нулевых импульсов в начале PULS — смена полярности (у нас получается само: импульс нулевой
// длительности переключает уровень, не тратя времени). Блок ROM (пилот, два разных синхроимпульса, DATA с двумя
// одинаковыми импульсами на бит) показываем как заголовок/данные; запись «как с кассеты» — только импульсами —
// разбирается по форме сигнала (decodeRomBlocks), один очень длинный импульс — это пауза.
const PAUSE_PULSE = 50000;                       // импульс длиннее (≈14 мс) — не сигнал, а промежуток: пауза

// Запись «как с кассеты» (PULS без DATA): блоки штатного ПЗУ узнаются по форме сигнала — пилот (не короче 16
// одинаковых импульсов), два синхроимпульса заметно короче, биты — по паре одинаковых импульсов: короткая — 0,
// длинная — 1. Длительности берутся из самих данных, как у реальной записи с джиттером: первая встреченная и
// вторая; если вторая не встретилась — все биты одинаковы (единичные импульсы длиннее половины пилота).
// Блок принимается, только если флаг — $00 или $FF и XOR всех байт, включая последний, равен 0 (сошлась сумма).
// → [{ from, to, wire }]: from — первый импульс пилота, to — за последним импульсом принятых байт
export function decodeRomBlocks(durs, from = 0, to = durs.length) {
  const out = [];
  let i = from;
  while (i + 50 <= to) {                                     // пилот 16 + синхроимпульсы 2 + флаг с контрольной суммой 32
    const d0 = durs[i];
    let j = i + 1;
    while (j < to && Math.abs(durs[j] - d0) <= d0 * 0.2) j++;
    const n = j - i;
    i = j;
    if (d0 < 200 || d0 > 10000 || n < 16 || durs[j] >= d0 * 0.7 || durs[j + 1] >= d0 * 0.7) continue;
    const k = j + 2, bits = [];                              // bits: 0 — длительность a, 1 — длительность b
    let a = 0, b = 0, p = k;
    for (; p + 1 < to; p += 2) {
      const x = durs[p], y = durs[p + 1];
      if (x < y * 0.85 || x > y * 1.15) break;               // в бите всегда два одинаковых импульса
      if (!a) { a = x; bits.push(0); }
      else if (Math.abs(x - a) <= a * 0.15) bits.push(0);
      else if (!b) { b = x; bits.push(1); }
      else if (Math.abs(x - b) <= b * 0.15) bits.push(1);
      else break;                                            // третья длительность — данные кончились
    }
    const val = q => b ? +((bits[q] ? b : a) === Math.max(a, b)) : +(a > d0 * 0.55);   // короче — ноль
    const bytes = [];
    let cur = 0, nb = 0, xor = 0, ok = 0;
    bits.forEach((_, q) => {
      const v = val(q);
      cur = cur << 1 | v;
      xor ^= v << (7 - nb);
      if (++nb === 8) { bytes.push(cur); cur = 0; nb = 0; if (!xor) ok = bytes.length; }
    });
    if (ok >= 2 && (bytes[0] === 0 || bytes[0] === 0xFF)) {   // самый длинный из вариантов, где сумма сошлась
      out.push({ from: k - 2 - n, to: k + ok * 16, wire: Uint8Array.from(bytes.slice(0, ok)) });
      i = k + ok * 16;
    }
  }
  return out;
}

export function tapeFromPZX(u8) {
  if (u8.length < 8 || str(u8, 0, 4) !== 'PZXT') throw new Error(T('не PZX: нет блока PZXT'));
  const segs = [];
  let p = 0;
  while (p + 8 <= u8.length) {
    const tag = str(u8, p, 4), len = (u8[p + 4] | u8[p + 5] << 8 | u8[p + 6] << 16 | u8[p + 7] << 24) >>> 0, s = p + 8;
    if (s + len > u8.length) throw new Error(T('PZX: блок {0} обрывается за концом файла', (tag)));
    segs.push({ tag, s, len });
    p = s + len;
  }
  if (p !== u8.length) throw new Error(T('PZX: оборванный заголовок блока'));
  const w = o => u8[o] | u8[o + 1] << 8, dw = o => (u8[o] | u8[o + 1] << 8 | u8[o + 2] << 16 | u8[o + 3] << 24) >>> 0;
  const need = (g, n) => { if (g.len < n) throw new Error(T('PZX: короткий блок {0}', (g.tag))); };
  const total = rs => rs.reduce((a, r) => a + r.cnt, 0);
  // PULS → [{ cnt, dur }]
  const runs = g => {
    const out = [];
    let q = g.s;
    const word = () => { if (q + 2 > g.s + g.len) throw new Error(T('PZX: оборванный блок PULS')); const v = w(q); q += 2; return v; };
    while (q < g.s + g.len) {
      let v = word(), cnt = 1;
      if (v > 0x8000) { cnt = (v & 0x7FFF) || 1; v = word(); }
      if (v >= 0x8000) v = ((v & 0x7FFF) << 16) | word();
      out.push({ cnt, dur: v });
    }
    return out;
  };
  const dataOf = g => {
    need(g, 8);
    const bits = dw(g.s), n0 = u8[g.s + 6], n1 = u8[g.s + 7];
    need(g, 8 + 2 * (n0 + n1));
    const p0 = [], p1 = [];
    for (let k = 0; k < n0 + n1; k++) (k < n0 ? p0 : p1).push(w(g.s + 8 + 2 * k));
    const at = g.s + 8 + 2 * (n0 + n1), nbytes = Math.ceil((bits & 0x7FFFFFFF) / 8);
    return { bits: bits & 0x7FFFFFFF, level: bits >>> 31, tail: w(g.s + 4), p0, p1, data: u8.slice(at, Math.min(at + nbytes, g.s + g.len)) };
  };
  // пилот + два разных синхроимпульса, данные — по два одинаковых импульса на бит, целое число байт
  const romLike = (rs, d) => rs.length >= 3 && rs[rs.length - 1].cnt === 1 && rs[rs.length - 2].cnt === 1 && rs[rs.length - 1].dur !== rs[rs.length - 2].dur &&
    d.p0.length === 2 && d.p0[0] === d.p0[1] && d.p1.length === 2 && d.p1[0] === d.p1[1] && d.p1[0] !== d.p0[0] && d.bits > 0 && d.bits % 8 === 0;

  let estimate = 0;
  const guard = n => { estimate += n; if (estimate > MAX_PULSES) throw new Error(T('лента слишком длинная: больше {0} млн импульсов', (MAX_PULSES / 1e6))); };
  const durs = [], lvls = [], marks = [], out = [];
  let lvl = 0, tAcc = 0, idx = 0, lastHeader = -1, info = '', stopped = false;
  const pulse = (t, forced) => { durs.push(t); lvls.push(forced != null ? forced : lvl); lvl = (forced != null ? forced : lvl) ^ 1; tAcc += t; };
  const open = () => ({ index: idx++, startPulse: durs.length, _t0: tAcc });
  const close = b => {
    b.ms = (tAcc - b._t0) / T_MS; delete b._t0; b.text = _blockText(b);
    marks.push({ t: b.startPulse, block: b.index, kind: 'start' }, { t: Math.max(durs.length - 1, b.startPulse), block: b.index, kind: 'end' });
    out.push(b);
  };
  const emitRuns = rs => { for (const r of rs) for (let k = 0; k < r.cnt; k++) pulse(r.dur); };
  const emitData = d => {
    lvl = d.level;
    for (let i = 0; i < d.bits && (i >> 3) < d.data.length; i++) {   // данных меньше, чем бит, — обрезанный файл: играем что есть
      const seq = (d.data[i >> 3] >> (7 - (i & 7))) & 1 ? d.p1 : d.p0;
      for (const t of seq) pulse(t);
    }
    if (d.tail) pulse(d.tail);
  };
  // байты блока (флаг, тело, контрольная сумма) — запись заголовка или данных, как у TAP
  const romBlock = (wire, offset) => {
    const flag = wire[0], body = wire.subarray(1, wire.length - 1), crc = wire[wire.length - 1];
    const b = { type: flag === 0 && body.length === 17 ? 'header' : 'data', flag, name: '', typeCode: -1, start: 0, length: body.length, param1: 0, param2: 0,
      crc, wire, parityOk: _parity(flag, body, crc), data: body };
    if (offset !== undefined) b.offset = offset;
    if (b.type === 'header') Object.assign(b, _hdrInfo(body), { typeCode: body[0] });
    return b;
  };
  // импульсы [from, конец) уже в потоке: очень длинный — пауза, узнанный блок — заголовок/данные, остальное — как есть
  const split = from => {
    const end = durs.length;
    const emit = (a, b, props) => {
      const o = { index: idx++, startPulse: a, ...props };
      let t = 0;
      for (let q = a; q < b; q++) t += durs[q];
      o.ms = t / T_MS; o.text = _blockText(o);
      marks.push({ t: a, block: o.index, kind: 'start' }, { t: Math.max(b - 1, a), block: o.index, kind: 'end' });
      out.push(o);
      return o;
    };
    let a = from;
    for (const r of [...decodeRomBlocks(durs, from, end), { from: end, to: end }]) {
      for (; a < r.from;) {                                   // перед блоком: длинный импульс — пауза, короткие — одним куском
        if (durs[a] >= PAUSE_PULSE) { emit(a, a + 1, { type: 'pause', pauseMs: Math.round(durs[a] / T_MS * 1e6) / 1e6 }); a++; }
        else { let q = a + 1; while (q < r.from && durs[q] < PAUSE_PULSE) q++; emit(a, q, { type: 'pulses', count: q - a }); a = q; }
      }
      if (r.to > r.from) {
        const b = emit(r.from, r.to, romBlock(r.wire));
        if (b.type === 'header') lastHeader = b.index; else if (lastHeader >= 0) b.headerIndex = lastHeader;
      }
      a = r.to;
    }
  };
  for (let i = 0; i < segs.length; i++) {
    const g = segs[i];
    if (g.tag === 'PULS') {
      const rs = runs(g), nx = segs[i + 1];
      const d = nx && nx.tag === 'DATA' ? dataOf(nx) : null, rom = !!d && romLike(rs, d);
      guard(total(rs) + (rom ? d.bits * Math.max(d.p0.length, d.p1.length, 1) + 1 : 0));
      if (rom) {
        const b = open();
        lvl = 0;
        emitRuns(rs);
        emitData(d);
        i++;                                                  // DATA вошёл в этот же блок
        Object.assign(b, romBlock(d.data, g.s));
        if (b.type === 'header') lastHeader = b.index; else if (lastHeader >= 0) b.headerIndex = lastHeader;
        close(b);
        continue;
      }
      const from = durs.length;
      lvl = 0;
      emitRuns(rs);
      split(from);                                            // запись «как с кассеты»: паузы и блоки штатного ПЗУ
    } else if (g.tag === 'DATA') {
      const d = dataOf(g);
      guard(d.bits * Math.max(d.p0.length, d.p1.length, 1) + 1);
      const b = open();
      emitData(d);
      Object.assign(b, { type: 'pure', length: d.data.length, bitsLast: d.bits & 7, data: d.data, flag: d.level ? 0xFF : 0 });
      close(b);
    } else if (g.tag === 'PAUS') {
      need(g, 4);
      const v = dw(g.s), level = v >>> 31, dur = v & 0x7FFFFFFF;
      const b = open();
      if (dur > 0) pulse(dur, level);
      Object.assign(b, { type: 'pause', pauseMs: Math.round(dur / T_MS * 1e6) / 1e6 });
      close(b);
    } else if (g.tag === 'BRWS') {
      const name = clean(str(u8, g.s, g.len).split('\x00')[0]);
      if (name) { const b = open(); Object.assign(b, { type: 'group', name }); close(b); }   // пустое описание блока не создаёт
    } else if (g.tag === 'STOP') {
      need(g, 0);
      const b = open();                                   // времени не занимает; что за ним — не играется
      Object.assign(b, { type: 'stop', flags: g.len >= 2 ? w(g.s) : 0 });
      close(b);
      stopped = true;
      break;
    } else if (g.tag === 'PZXT') {                        // за версией: название и пары «тег» «значение» через $00
      const ss = str(u8, g.s + 2, Math.max(0, g.len - 2)).split('\x00').map(clean).filter(Boolean);
      const items = [];
      for (let k = 0; k < ss.length; k++) {
        if (!k) items.push([0, ss[k]]);
        else if (k + 1 < ss.length) items.push([ss[k], ss[++k]]);
        else items.push(['', ss[k]]);
      }
      info = archiveLabel(items);
      if (info) { const b = open(); b.label = info; close(b); }
    }
  }
  return new Tape(Int32Array.from(durs), marks, out, { source: 'pzx', stopped, version: segs[0].len >= 2 ? `${u8[segs[0].s]}.${u8[segs[0].s + 1]}` : '', info }, Uint8Array.from(lvls));
}

export function describeTapeBlocks(tape) {
  return tape.blocks.map(b => `#${b.index} ${b.text || ''}`);
}

// ---------- TRD ----------

const DISK_GEO = { 0x16: [80, 2], 0x17: [80, 1], 0x18: [40, 2], 0x19: [40, 1] };

// образ TR-DOS: линейная цепочка 256-байтных секторов (дорожка 0 = начало файла).
// Запись каталога: имя (8), тип, старт (2), длина (2), длина в секторах, сектор первого блока (0–15), дорожка.
// Принимаем и «обрезанные» образы (только занятая часть диска — частый формат в демо):
// файл, чьи сектора выходят за конец файла, получает data покороче и truncated: true.
export function parseTRD(u8) {
  if (u8.length % 256) throw new Error(T('TRD: размер не кратен 256'));
  const info = 8 * 256;                                   // системный сектор: дорожка 0, сектор 9
  if (u8.length < 10 * 256) throw new Error(T('TRD: слишком маленький образ (нет каталога/инфо)'));
  if (u8[info + 231] !== 0x10) throw new Error(T('TRD: нет метки TR-DOS (байт 231 ≠ 0x10)'));
  const files = [];
  let done = false;
  for (let s = 0; s < 8 && !done; s++) {                  // каталог: сектора 1-8 дорожки 0
    for (let e = 0; e < 16; e++) {
      const o = s * 256 + e * 16;
      const c0 = u8[o];
      if (c0 === 0x00) { done = true; break; }            // конец каталога
      if (c0 === 0x01) continue;                          // удалённый файл — пропускаем
      const nSec = u8[o + 13];
      const pos = u8[o + 15] * 16 + Math.min(16, u8[o + 14]);  // логический номер первого сектора = дорожка × 16 + сектор; сектор в каталоге считается с 0 (0–15)
      const off = pos * 256;
      files.push({
        index: files.length, name: clean(zstr(u8, o, 8)), type: String.fromCharCode(u8[o + 8]),
        param1: le16(u8, o + 9), param2: le16(u8, o + 11), start: le16(u8, o + 9),
        length: nSec * 256, sectors: nSec, track: u8[o + 15], sector: u8[o + 14],
        offset: off, deleted: false, truncated: off + nSec * 256 > u8.length,
        data: u8.slice(off, off + nSec * 256),            // slice сам обрежет по краю образа
      });
    }
  }
  // загрузочный BASIC-файл: имя начинается с цифры (или «boot»); строка автостарта = param1
  const boot = files.find(f => f.type === 'B' && /^[0-9]/.test(f.name)) ||
               files.find(f => f.type === 'B' && /^boot/i.test(f.name));
  const geo = DISK_GEO[u8[info + 227]] || [40, 1];
  return {
    files,
    bootLine: boot ? boot.param1 : null,
    info: {
      label: clean(zstr(u8, info + 245, 8)),               // метка по fuse trdos.c (байты 245-252)
      firstFreeSector: u8[info + 225], firstFreeTrack: u8[info + 226],
      diskType: u8[info + 227], fileCount: u8[info + 228],
      freeSectors: le16(u8, info + 229), id: u8[info + 231],
      deletedFiles: u8[info + 244], tracks: geo[0], sides: geo[1],
    },
  };
}

// ---------- SCL ----------

// 'SINCLAIR' + число файлов + 14-байтные записи (первые 14 байт каталога TRDOS) + данные + КС u32
export function parseSCL(u8) {
  if (u8.length < 10 || str(u8, 0, 8) !== 'SINCLAIR') throw new Error(T('SCL: нет сигнатуры SINCLAIR'));
  const n = u8[8];
  if (9 + n * 14 > u8.length) throw new Error(T('SCL: каталог оборван'));
  const files = [];
  let p = 9 + n * 14;
  for (let i = 0; i < n; i++) {
    const o = 9 + i * 14, nSec = u8[o + 13];
    if (p + nSec * 256 > u8.length) throw new Error(T('SCL: данные файла за краем'));
    files.push({
      index: i, name: clean(zstr(u8, o, 8)), type: String.fromCharCode(u8[o + 8]),
      param1: le16(u8, o + 9), param2: le16(u8, o + 11), start: le16(u8, o + 9),
      sectors: nSec, length: nSec * 256, offset: p, data: u8.slice(p, p + nSec * 256),
    });
    p += nSec * 256;
  }
  let sum = 0;
  for (let i = 0; i < p; i++) sum = (sum + u8[i]) >>> 0;
  const stored = p + 4 <= u8.length ? (u8[p] | u8[p + 1] << 8 | u8[p + 2] << 16 | u8[p + 3] << 24) >>> 0 : null;
  return { files, checksum: stored, checksumOk: stored != null && stored === sum };
}

// .scl → образ TR-DOS 640K для контроллера: сектора 0–7 — каталог (записи по 16 байт, добавляются дорожка и сектор),
// сектор 8 — информационный, данные файлов подряд с дорожки 0, сектора 8 (нумерация с 0, по 16 секторов на дорожку)
export function sclToTrd(u8, info = parseSCL(u8)) {
  if (info.files.length > 128) throw new Error(T('SCL: больше 128 файлов'));
  const img = new Uint8Array(80 * 2 * 16 * 256);
  let p = 8 * 256, sec = 8, trk = 0;
  info.files.forEach((f, i) => {
    const o = i * 16;
    img.set(u8.subarray(9 + i * 14, 9 + i * 14 + 14), o);
    img[o + 14] = sec; img[o + 15] = trk;
    if (p + f.sectors * 256 > img.length) throw new Error(T('SCL: данные не помещаются на диск 640K'));
    img.set(f.data, p);
    for (let k = 0; k < f.sectors; k++) { p += 256; if (++sec >= 16) { sec = 0; trk++; } }
  });
  const s = 8 * 256;
  img[s + 225] = sec; img[s + 226] = trk;                   // первый свободный сектор, дорожка
  img[s + 227] = 0x16;                                      // тип: 80 дорожек, двусторонний
  img[s + 228] = info.files.length;
  const free = 2544 - (trk * 16 + sec - 8);                 // на стандартном диске 2544 сектора данных
  img[s + 229] = free & 255; img[s + 230] = free >> 8;
  img[s + 231] = 0x10;                                      // признак TR-DOS
  return img;
}

// ---------- POK ----------

const _num = s => {
  s = s.toLowerCase();
  if (s.endsWith('h')) return parseInt(s.slice(0, -1), 16);
  if (s.startsWith('$')) return parseInt(s.slice(1), 16);
  if (s.startsWith('0x')) return parseInt(s.slice(2), 16);
  return parseInt(s, 10);
};

// текст POK: Name:, Y/N/Z/M адрес,значение; ';' — комментарии
export function parsePOK(pok) {
  const text = typeof pok === 'string' ? pok : new TextDecoder().decode(pok);
  let title = '';
  const pokes = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';')) continue;
    const mName = /^name\s*:\s*(.+)$/i.exec(line);
    if (mName) { title = mName[1].trim(); continue; }
    const m = /^([ynzm])\s+(\S+)\s*,\s*(\S+)\s*$/i.exec(line);
    if (m) pokes.push({ addr: _num(m[2]), val: _num(m[3]) & 255, kind: m[1].toUpperCase(), on: /^y$/i.test(m[1]) });
  }
  return { title, pokes };
}

// ---------- detectFormat ----------

const _textOf = u8 => new TextDecoder('latin1').decode(u8.subarray(0, Math.min(u8.length, 65536)));
function _sniffText(u8) {
  const t = _textOf(u8);
  try { if (JSON.parse(new TextDecoder().decode(u8.subarray(0, Math.min(u8.length, 4096))))?.format === 'zxdbg-annotations/1') return 'zxdbg'; } catch { /* не JSON */ }
  if (/^\|.*\|[LT]\|/m.test(t)) return 'sld';
  if (/^name\s*:/im.test(t) || /^\s*[YN]\s*\d+\s*,\s*\d+/m.test(t)) return 'pok';
  // SkoolKit: skool — `c49152 LD A,1`, `c$80E8 …`, ` 49155 …`, `*32819 …`; ctl — `c 49152 Титул`, `B 40000,8`, `R 49152 I:HL`, `@ 49152 label=`
  if (/^(?:[*bcgistuw]\$?[0-9A-Fa-f]{1,5}| \d{1,5}) +\S/m.test(t)) return 'skool';
  if (/^[BCDEGNLMR] \$?\d/m.test(t) || /^@ \$?\d+ +\S/m.test(t) || /^[bcgistuw] \$?\d{1,5}(?: .*)?$/m.test(t)) return 'ctl';
  if (/^\[[A-Za-z]+(?::[^]\n]*)?\][ \t]*$/m.test(t)) return 'ref';       // настройки skool2html: [Config], [Game], [Poke:…]…
  if (/\b[eE][qQ][uU]\b/.test(t) && /\S+\s+[eE][qQ][uU]\s+\S+/.test(t)) return 'sym';
  if (/^\s*\d+\s+[0-9A-Fa-f]{2,5}h?\s+(?:[0-9A-Fa-f]{2}\s){1,4}\S/m.test(t)) return 'lst';
  return null;
}

export function detectFormat(name = '', u8 = null) {
  const em = /\.([a-z0-9]+)$/i.exec(name.toLowerCase());
  const ext = em ? em[1] : '';
  const gz = u8 && u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b;
  const z80ok = u8 && u8.length >= 34 && !gz &&
    (le16(u8, 6) !== 0 || (u8[6] === 0 && u8[7] === 0 && [23, 54, 55].includes(le16(u8, 30))));
  const snasize = u8 && (u8.length === 49179 || u8.length >= 131102);
  const trdsize = u8 && u8.length % 256 === 0 && u8.length >= 163840 &&
    u8.length > 8 * 256 + 231 && u8[8 * 256 + 231] === 0x10;
  const trdShort = u8 && u8.length % 256 === 0 && u8.length >= 10 * 256 &&
    u8.length > 8 * 256 + 231 && u8[8 * 256 + 231] === 0x10;   // обрезанный образ (только занятая часть)
  const scl = u8 && u8.length >= 10 && str(u8, 0, 8) === 'SINCLAIR';
  const tzx = u8 && u8.length >= 10 && str(u8, 0, 7) === 'ZXTape!' && u8[7] === 0x1a;
  const szx = u8 && u8.length >= 8 && str(u8, 0, 4) === 'ZXST';
  const pzx = u8 && u8.length >= 8 && str(u8, 0, 4) === 'PZXT';
  switch (ext) {
    case 'tap': return 'tap';
    case 'tzx': return tzx || !u8 ? 'tzx' : 'unknown';
    case 'sna': return !u8 || snasize ? 'sna' : 'unknown';
    case 'z80': return z80ok || !u8 ? 'z80' : 'unknown';
    case 'szx': return szx || !u8 ? 'szx' : 'unknown';
    case 'pzx': return pzx || !u8 ? 'pzx' : 'unknown';
    case 'trd': return !u8 || trdShort ? 'trd' : 'unknown';
    case 'scl': return scl || !u8 ? 'scl' : 'unknown';
    case 'pok': return 'pok';
    case 'rom': return 'rom';
    case 'map': return !u8 ? 'map' : (looksLikeCodeMap(u8) ? 'map' : 'unknown');   // карта исполнения; прочие .map (source map, карта символов) — не наши
    case 'bin': case 'zx': return 'bin';
    case 'lst': return 'lst';                        // листинг ассемблера: расширение важнее содержания — строки « 5    0000   ; комментарий» похожи на skool
    case 'sym': case 'skool': case 'ctl': case 'ref': case 'sld': case 'zxdbg':
      return !u8 ? ext : (_sniffText(u8) || ext);
  }
  if (gz) return 'unknown';                       // gzip — не наш формат
  if (tzx) return 'tzx';
  if (pzx) return 'pzx';
  if (szx) return 'szx';
  if (scl) return 'scl';
  if (snasize) return 'sna';
  if (trdsize || trdShort) return 'trd';
  if (u8) return _sniffText(u8) || 'unknown';
  return 'unknown';
}

// ---------- makeZ80 (устарело: приложение использует Spectrum.saveZ80) ----------

// RLE формата .z80: «ED ED <число> <байт>» = число копий; серии короче 5 (кроме ED) — буквально.
// Тот же алгоритм, что Spectrum.z80Pack в machine.js (и z80.c libspectrum).
function _z80Rle(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const b = src[i];
    let run = 1;
    while (i + run < src.length && src[i + run] === b && run < 255) run++;
    if (run >= 5 || (b === 0xED && run >= 2)) out.push(0xED, 0xED, run, b);
    else for (let k = 0; k < run; k++) out.push(b);
    i += run;
  }
  return Uint8Array.from(out);
}

const _concat = arrs => {
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};

// УСТАРЕЛО (приложение пишет снапшоты через Spectrum.saveZ80). Оставлено для round-trip
// теста и внешних инструментов: собирает .z80 v3 по официальному формату — ровно то, что
// читает Spectrum.loadZ80 (machine.js): базовый заголовок 30 байт, расширенный 54,
// страницы [len:u16][page:u8][RLE «ED ED n b»]; не сжалось — len 0xFFFF + сырые 16K.
//   pages: 128K — массив из 8 Uint8Array(PAGE) (банки 0-7);
//          48K — один Uint8Array(49152) (RAM 4000-FFFF) или массив из 8/3 (сойдёмся в 5,2,0).
//   regs: {A,F,B,C,D,E,H,L,A2,F2,B2,C2,D2,E2,H2,L2,IX,IY,SP,PC,I,R,IFF1,IFF2,IM,border,p7,ay?,aySel?}
//   mode: 0/1 = 48K, иначе 128K; machineId — официальный байт машины v3 (4 = 128K, 7 = +3…).
export function makeZ80({ regs = {}, pages = null, port7ffd = null, mode = 0, machineId = null } = {}) {
  const r = regs;
  if (!pages) throw new Error(T('makeZ80: нет pages'));
  const mb = machineId != null ? machineId & 255 : (mode > 1 ? 4 : 0);   // 4 = 128K в v3
  const is128 = [3, 4, 5, 6, 7, 8, 12, 13].includes(mb);                 // 128K-семейство v3
  const out = [];
  const b = v => out.push(v & 255), w = v => { out.push(v & 255, (v >> 8) & 255); };
  // базовый заголовок (30 байт): пары little-endian (C,L,E…), DE 13-14, BC' 15-16,
  // DE' 17-18, HL' 19-20, A'F' 21-22, IFF1/2 27/28, IM 29; байт 12: бит 0 R7, биты 1-3 рамка
  b(r.A); b(r.F); w(r.B << 8 | r.C); w(r.H << 8 | r.L);
  w(0);                                                                  // PC = 0 → v2/v3
  w(r.SP); b(r.I); b(r.R & 0x7f);
  const fl12 = ((r.border & 7) << 1) | (r.R & 0x80 ? 1 : 0);
  b(fl12);
  w(r.D << 8 | r.E); w(r.B2 << 8 | r.C2); w(r.D2 << 8 | r.E2); w(r.H2 << 8 | r.L2);
  b(r.A2); b(r.F2); w(r.IY); w(r.IX); b(r.IFF1 ? 255 : 0); b(r.IFF2 ? 255 : 0); b((r.IM || 0) & 3);
  // расширенный заголовок (54 байта): PC, машина, 7FFD, флаги, AY, такты кадра, флаги ПЗУ
  w(54);
  w(r.PC); b(mb); b((port7ffd != null ? port7ffd : r.p7) || 0);
  b(0); b(0);                                    // IF1 не странирован, флаги эмуляции
  b(r.aySel != null ? r.aySel & 15 : 0);
  const ay = r.ay instanceof Uint8Array && r.ay.length === 16 ? r.ay : new Uint8Array(16);
  for (let i = 0; i < 16; i++) b(ay[i]);
  w(r.tLo != null && r.tLo >= 0 ? r.tLo : 0); b(r.tHi || 0);
  b(0); b(0); b(0);                              // spectator, MGT, multiface — выключены
  b(0xff); b(0xff);                              // 0-16383 и 16384-24575 — ПЗУ
  for (let i = 0; i < 23; i++) b(0);             // джойстик (20) и MGT-тип (3)
  if (is128) {
    if (!Array.isArray(pages) || pages.length !== 8) throw new Error(T('makeZ80: ждут 8 страниц для 128K'));
    for (let i = 0; i < 8; i++) {                // страницы 3-10 = ОЗУ 0-7
      const d = pages[i];
      if (!(d instanceof Uint8Array) || d.length !== PAGE) throw new Error(T("makeZ80: страница {0} не {1} байт", (i), (PAGE)));
      const enc = _z80Rle(d);
      if (enc.length < PAGE) { w(enc.length); b(i + 3); for (const x of enc) out.push(x); }
      else { w(0xffff); b(i + 3); for (const x of d) out.push(x); }
    }
  } else {
    // 48K: три постраничных блока по Fuse/libspectrum — 4,5,8 = $8000,$C000,$4000
    let b5, b2, b0;
    if (Array.isArray(pages)) {
      if (pages.length === 8) { b5 = pages[5]; b2 = pages[2]; b0 = pages[0]; }
      else if (pages.length === 3) { [b5, b2, b0] = pages; }
      else throw new Error(T('makeZ80: 3 или 8 страниц для 48K'));
    } else {
      if (!(pages instanceof Uint8Array) || pages.length !== 3 * PAGE) throw new Error(T('makeZ80: 48K RAM = 49152 байт'));
      b5 = pages.subarray(0, PAGE); b2 = pages.subarray(PAGE, 2 * PAGE); b0 = pages.subarray(2 * PAGE);
    }
    for (const [pg, d] of [[4, b2], [5, b0], [8, b5]]) {
      const enc = _z80Rle(d);
      if (enc.length < PAGE) { w(enc.length); b(pg); for (const x of enc) out.push(x); }
      else { w(0xffff); b(pg); for (const x of d) out.push(x); }
    }
  }
  return Uint8Array.from(out);
}
