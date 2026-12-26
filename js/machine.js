import { T } from './i18n.js';
// ZX Spectrum для отладчика: модели машин (профили), память/пейджинг, contention и тайминги портов
// по модели Fuse, ULA (порт #FE, клавиатура, рамка, бипер, «плавающая шина»), AY, лента (EAR),
// загрузка/сохранение SNA и Z80, рендер экрана с учётом положения луча.
import { Z80 } from './z80.js';
import { AY } from './ay.js';
import { PAGE, PAGE_SHIFT, LINE_T, W, H, DISP_X, DISP_Y, SR } from './consts.js';
import { profileOf } from './profiles.js';
import { BetaFdc } from './fdc.js';

const PM = PAGE - 1;
const LINE = 224;

// классическая палитра (0xFFBBGGRR для little-endian Uint32)
const BASE = [0x000000, 0x0000d8, 0xd80000, 0xd800d8, 0x00d800, 0x00d8d8, 0xd8d800, 0xd8d8d8];
const toU32 = (r, g, b) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
export const PALETTE = new Uint32Array(16);
export const PALETTE_RGB = [];
for (let i = 0; i < 8; i++) {
  const r = BASE[i] & 0xff, g = (BASE[i] >> 8) & 0xff, b = (BASE[i] >> 16) & 0xff;
  PALETTE[i] = toU32(r, g, b);
  PALETTE[i + 8] = toU32(Math.min(255, r * 1.19) | 0, Math.min(255, g * 1.19) | 0, Math.min(255, b * 1.19) | 0);
  PALETTE_RGB.push([r, g, b]);
}
const INK = [new Uint32Array(256), new Uint32Array(256)], PAPER = [new Uint32Array(256), new Uint32Array(256)];
for (let fl = 0; fl < 2; fl++) for (let a = 0; a < 256; a++) {
  let ink = a & 7, paper = (a >> 3) & 7;
  if (fl && (a & 0x80)) [ink, paper] = [paper, ink];
  const bright = (a & 0x40) ? 8 : 0;
  INK[fl][a] = PALETTE[bright | ink];
  PAPER[fl][a] = PALETTE[bright | paper];
}

export class Spectrum {
  // rom: 32K 128.rom (совместимость со старым интерфейсом) — попадает в образ '128'
  constructor(profileId = 's128', rom = null) {
    if (profileId && typeof profileId !== 'string') { rom = profileId; profileId = 's128'; }   // Spectrum(rom) — совместимость
    this.prof = profileOf(profileId);
    this.romImg = new Map();                      // id образа → Uint8Array
    this.map = new Uint8Array(4);
    this.cont = new Uint8Array(4);
    this.keys = new Uint8Array(8).fill(0xFF);              // матрица клавиатуры как у ULA: 255 = ничего не нажато, 0 в бите = нажата
    this.hook = null;                             // { mem(addr,page,val,isWrite), port(port,val,isRead) } или null
    this.audio = false;
    this.bipLevel = 0;
    this.bipChanges = [];
    this.frames = 0;
    this.name = '';
    this.tape = null;                             // объект ленты (formats.js): { playing, levelAt(absT) }
    this.fdc = null;                              // контроллер диска (необязательно)
    this.ayAddOn = false;                         // AY как расширение для машин без AY
    this.contention = true;
    this.imgLast = new Uint32Array(W * H);
    this.imgCur = new Uint32Array(W * H);
    this.cpu = new Z80(null);
    this.cpu.onFrame = () => this.endFrame();
    if (rom && rom.length >= 2 * PAGE) this.romImg.set('128', rom.subarray(0, 2 * PAGE));
    this.port7ffd = 0; this.port1ffd = 0;
    this.setupProfile();
    this.reset(true);
  }
  get romBase() { return this.prof.ramPages; }
  get romCount() { return this.prof.roms.length; }
  get ramPages() { return this.prof.ramPages; }
  get totalPages() { return this.prof.ramPages + this.prof.roms.length; }
  get frameT() { return this.prof.frameT; }
  get lines() { return this.prof.lines; }
  get screenLine() { return this.prof.screenLine; }
  get hasAy() { return this.prof.ay !== 'none' || this.ayAddOn; }
  get has7ffd() { return this.prof.paging !== 'none'; }
  get has1ffd() { return this.prof.paging === 'scorpion' || this.prof.paging === 'plus3'; }
  // ULA отвечает на все чётные порты (48K/128K) или только на точный #FE (Pentagon/Scorpion)
  isUla(p) { return this.prof.ulaDecode === 'full' ? (p & 0xFF) === 0xFE : (p & 1) === 0; }
  // порт пейджинга #7FFD: 128K — (p & #8002) = 0; +2A/+3, Scorpion, Pentagon-1024 — (p & #C002) = #4000
  is7ffd(p) { const P = this.prof; return (P.paging === 'plus3' || P.paging === 'scorpion' || P.paging === '7ffd-ext1m') ? (p & 0xC002) === 0x4000 : (p & 0x8002) === 0; }
  // окно TR-DOS: включить/выключить ПЗУ TR-DOS в $0000
  trdosMap(on) {
    if (on && this.trdosPage < 0) return;
    if (on && this.map[0] < this.ramPages) return;          // в $0000 ОЗУ (all-RAM) — окно не действует
    this.trdosOn = on;
    if (on) this.map[0] = this.trdosPage; else this.applyMap();
    this.updateCont();
  }

  // целый образ машины из ZEsarUX/Fuse → { роль: номер банка 16K }: страницы ПЗУ в файле лежат не по порядку
  //   plus3:   p2a40.rom / p2a41.rom (64K) — +3 BASIC, (не используется), +3DOS, 48K BASIC; p2f.rom / p2s.rom (32K) — +3 BASIC, 48K BASIC
  //   pentagon: pentagon.rom (32K) — редактор 128 (страница 1), 48K BASIC (страница 0, с него начинается сброс)
  static wholeRomParts(id, img) {
    if (!img || img.length < 2 * PAGE) return null;
    if (id === 'plus3') return img.length >= 4 * PAGE ? { b3: 0, dos: 2, b48: 3 } : { b3: 0, b48: 1 };
    if (id === 'pentagon') return { ed: 0, b48: 1 };
    return null;
  }
  // ---------- профиль ----------
  setRomImage(id, data) {
    if (data && data.length) this.romImg.set(id, data instanceof Uint8Array ? data : new Uint8Array(data));
    else this.romImg.delete(id);
    this.fillRoms();
  }
  // чем реально заполнен каждый слот ПЗУ: null — ничего, иначе { id: образ, role: 'b48' 48K BASIC | 'ed' редактор 128K | 'b3' +3 BASIC | 'dos' +3DOS | 'svc' }
  static romRole(id, part) {
    if (id === '128') return part === 0 ? 'ed' : 'b48';
    if (id === '48') return 'b48';
    if (id === '3basic') return 'b3';
    if (id === '3dos') return 'dos';
    if (id === 'scorp-svc') return 'svc';
    return null;
  }
  fillRoms() {
    const P = this.prof, rb = this.romBase;
    this.missingRoms = [];
    this.standInRoms = [];
    this.romSrc = [];
    const bank = (id, part) => { const img = this.romImg.get(id); return img && img.length >= (part + 1) * PAGE ? img.subarray(part * PAGE, (part + 1) * PAGE) : null; };
    P.roms.forEach((s, i) => {
      let d = null, standIn = false, src = null;
      // целый образ машины, если загружен, точнее отдельных файлов: у +2A/+3 и Pentagon это их собственные версии ПЗУ
      if (s.from) { const parts = Spectrum.wholeRomParts(s.from[0], this.romImg.get(s.from[0])); if (parts && parts[s.from[1]] !== undefined) { d = bank(s.from[0], parts[s.from[1]]); if (d) src = { id: s.from[0], role: s.from[1] }; } }
      if (!d && s.id) { const part = s.part === undefined ? 0 : s.part; d = bank(s.id, part); if (d) src = { id: s.id, role: Spectrum.romRole(s.id, part) }; }
      if (!d && s.id === '48' && (d = bank('128', 1))) { standIn = true; src = { id: '128', role: 'b48' }; }   // вместо 48.rom — вторая половина 128.rom (48K BASIC версии 128K; первая половина — редактор)
      if (!d && s.alt && (d = bank(s.alt[0], s.alt[1]))) { standIn = true; src = { id: s.alt[0], role: Spectrum.romRole(s.alt[0], s.alt[1]) }; }
      if (d) this.mem.set(d, (rb + i) * PAGE); else this.missingRoms.push(s.name);
      if (standIn) this.standInRoms.push(s.name);
      this.romSrc[i] = src;
    });
    this.hasRom = !this.missingRoms.includes(P.roms[0].name);
    // ПЗУ TR-DOS — отдельная страница за слотами (включается окном $3D00)
    const td = P.trdos ? this.romImg.get(P.trdos.rom) : null;
    this.trdosPage = td && td.length >= PAGE ? rb + P.roms.length : -1;
    if (this.trdosPage >= 0) this.mem.set(td.subarray(0, PAGE), this.trdosPage * PAGE);
    this.trdosOn = false;
  }
  setupProfile() {
    const P = this.prof;
    if (P.trdos && !this.fdc) this.fdc = new BetaFdc();   // контроллер диска — у машин с Beta 128; образ в нём переживает смену модели
    this.mem = new Uint8Array((this.totalPages + (P.trdos ? 1 : 0)) * PAGE);
    this.dirty = new Uint8Array(P.ramPages);
    this.wrev = new Uint32Array(P.ramPages);          // счётчик записей в страницу: по нему видно, менялось ли содержимое банка с прошлого анализа
    this.fillRoms();
    this.contStart = P.contStart !== undefined ? P.contStart : P.screenLine * LINE - 1;   // первый задержанный такт
    const CP = P.contPattern || [6, 5, 4, 3, 2, 1, 0, 0];
    this.D = new Uint8Array(P.frameT + 64);
    // contention — только 128 тактов выборки ULA в каждой из 192 строк (правая рамка и обратный ход свободны);
    // фаза паттерна — по номеру такта в строке (fuse: timings[tstates_through_line % 8]): первый такт окна — без задержки
    for (let l = 0; l < 192; l++) for (let j = 0; j < 128; j++) this.D[this.contStart + l * LINE + j] = CP[(this.contStart + j) & 7];
    this.cpu.frameLen = P.frameT;
    this.cpu.intWindow = P.intLen;
    this.bL = new Uint8Array(P.lines); this.bR = new Uint8Array(P.lines);
    this.pBL = new Uint8Array(P.lines); this.pBR = new Uint8Array(P.lines);
    this.ay = new AY(P.ayHz);
    this.spfExact = SR * P.frameT / P.cpuHz;            // сэмплов на кадр (тоное) — высота звука не «плывёт»
    this.spfAcc = 0;
    this.cdlog = new Uint8Array(this.mem.length);       // code/data logger: 1 код, 2 чтение, 4 запись
    this.cdOn = false;
    this.cdVersion = 0;
    this.cpu.bus = this.makeBus();
  }
  setProfile(id) {
    const old = this.prof;
    const P = profileOf(id);
    if (P.ramPages === old.ramPages && P.roms.length === old.roms.length && P.id === old.id) return false;
    const keep = this.mem.subarray(0, Math.min(old.ramPages, P.ramPages) * PAGE);
    this.prof = P;
    this.setupProfile();
    this.mem.set(keep, 0);
    this.dirty.fill(1);
    return true;
  }
  dirtyAll() { this.dirty.fill(1); }
  touchPage(p) { if (p >= 0 && p < this.ramPages) { this.dirty[p] = 1; this.wrev[p]++; } }
  absT() { return this.cpu.frame * this.frameT + this.cpu.t; }

  // ---------- шина Z80 ----------
  makeBus() {
    const self = this, M = this.mem, map = this.map, cont = this.cont, D = this.D, keys = this.keys, RP = this.ramPages;
    return {
      m1(a) {                                         // окно TR-DOS — только по выборке команды: код в окне ($3D00-$3DFF, на 48K $3C00-$3DFF) → ПЗУ TR-DOS; код из ОЗУ ($4000 и выше) → под ним снова та ПЗУ, что выбрана портом #7FFD
        if (self.trdosPage < 0) return;               // чтение данных ПЗУ TR-DOS ничего не переключает: его программы читают переменные в ОЗУ, не выключая себя
        const T = self.prof.trdos;
        if (!self.trdosOn) { if ((a & T.mask) === T.window) self.trdosMap(true); }
        else if (a >= 0x4000) self.trdosMap(false);
      },
      rd(a) {
        const pg = map[a >> PAGE_SHIFT];
        const v = M[(pg << PAGE_SHIFT) | (a & PM)];
        const h = self.hook; if (h) h.mem(a, pg, v, false);
        return v;
      },
      peek(a) { return M[(map[a >> PAGE_SHIFT] << PAGE_SHIFT) | (a & PM)]; },
      wr(a, v) {
        const pg = map[a >> PAGE_SHIFT];
        if (pg < RP) { M[(pg << PAGE_SHIFT) | (a & PM)] = v; self.dirty[pg] = 1; self.wrev[pg]++; }
        const h = self.hook; if (h) h.mem(a, pg, v, true);
      },
      contend(a) { return cont[a >> PAGE_SHIFT] ? D[self.cpu.t] : 0; },
      contendPort(p) { return cont[p >> PAGE_SHIFT] ? D[self.cpu.t] : 0; },
      contendPortLate(p) {
        if ((p & 1) === 0) return self.prof.portContention ? D[self.cpu.t] : 0;   // ULA-порт: задержка всегда (на 128K)
        if (!cont[p >> PAGE_SHIFT]) return 0;
        let t = self.cpu.t, extra = 0;
        for (let i = 0; i < 3; i++) { const d = D[t]; extra += d; t += d + 1; }
        return extra;
      },
      in(p) {
        let v;
        if (self.isUla(p)) v = self.readUla(p);
        // чтение портов AY (fuse: ay_registerport_read): IN #FFFD — значение выбранного регистра; IN #BFFD на 128K/+2
        // не подключено (плавающая шина), у +2A/+3 порт данных тоже читается
        else if (self.hasAy && (p & 0xC002) === 0xC000) v = self.ayRead();
        else if (self.hasAy && (p & 0xC002) === 0x8000) v = self.prof.paging === 'plus3' ? self.ayRead() : (self.prof.noFloatingBus ? 0xFF : self.floating(p));
        else if (self.fdc && self.prof.trdos && self.fdc.handles(p)) v = self.fdc.read(p, self.absT(), self.frameT);   // порты Beta128 — на любой ПЗУ: так работают копии драйвера в ОЗУ
        else v = self.prof.noFloatingBus ? 0xFF : self.floating(p);
        const h = self.hook; if (h) h.port(p, v, true);
        if (self.prof.quirk7ffd && self.is7ffd(p)) self.set7ffd(v);              // квирк 128K/+2: чтение #7FFD-порта записывает значение
        return v;
      },
      out(p, v) {
        const h = self.hook; if (h) h.port(p, v, false);
        if (self.isUla(p)) self.ulaWrite(v);
        if (self.has7ffd && self.is7ffd(p)) self.set7ffd(v);
        else if (self.has1ffd && (p & 0xF002) === 0x1000) self.set1ffd(v);
        else if (self.fdc && self.prof.trdos && self.fdc.handles(p)) self.fdc.write(p, v, self.absT(), self.frameT);
        if (self.hasAy) {
          if ((p & 0xC002) === 0xC000) self.ay.sel = v & 15;
          else if ((p & 0xC002) === 0x8000) self.ayWrite(v);
        }
      },
    };
  }

  // ---------- состояние ----------
  reset(hard = true) {
    this.cpu.reset(true);
    this.port7ffd = 0; this.port1ffd = 0;
    this.nmiPending = false;
    this.trdosOn = false;                           // обычный сброс — со стандартной ПЗУ; ПЗУ TR-DOS подключает bootDisk или окно
    this.applyMap();
    this.ulaLast = 0; this.border = 0;
    this.bipLevel = 0; this.bipChanges.length = 0;
    this.bL.fill(0); this.bR.fill(0); this.pBL.fill(0); this.pBR.fill(0);
    this.imgLast.fill(PALETTE[0]); this.imgCur.fill(PALETTE[0]); this.drawnRow = 0; this.drawnFrame = undefined;
    if (hard) this.ay.reset();
    if (this.fdc) this.fdc.reset();               // диск остаётся в дисководе
  }
  // загрузиться с дискеты (fuse: beta_from_128k): сброс, с $0000 — ПЗУ TR-DOS, под ним — слот с 48K BASIC (TR-DOS ходит
  // в его процедуры через RST $20/DW), PC = 0. false — ПЗУ TR-DOS не загружено. Запуск — дело вызывающего
  bootDisk() {
    if (this.trdosPage < 0) return false;
    this.reset(true);
    const b48 = this.romSrc.findIndex(s => s && s.role === 'b48');
    if (this.has7ffd && b48 === 1) { this.port7ffd = 0x10; this.applyMap(); }
    this.trdosMap(true);
    this.cpu.pc = 0;
    return true;
  }
  updateCont() {
    const P = this.prof, RP = P.ramPages;
    for (let w = 0; w < 4; w++) {
      const p = this.map[w];
      this.cont[w] = (this.contention && P.contention && p < RP && (P.contPages ? P.contPages.includes(p) : (p & 1))) ? 1 : 0;
    }
  }
  setContention(on) {
    this.contention = on;
    if (!on) this.cont.fill(0); else this.updateCont();
  }
  setAyAddOn(on) { this.ayAddOn = !!on; if (on) this.ay.reset(); }
  set7ffd(b) {
    if (!this.has7ffd) return;
    const P = this.prof;
    if ((P.paging === 'plus3') && (this.port1ffd & 1)) { this.port7ffd = (this.port7ffd & ~8) | (b & 8); return; }   // спец. режим +2A/+3: меняется только экран
    if ((P.paging === '7ffd' || P.paging === '7ffd-ext' || P.paging === 'scorpion' || P.paging === 'plus3') && (this.port7ffd & 0x20)) return;   // блокировка пейджинга
    this.port7ffd = b;
    this.applyMap();
  }
  set1ffd(b) {
    this.port1ffd = b;
    this.applyMap();
  }
  // карта памяти по регистрам пейджинга профиля
  applyMap() {
    const P = this.prof, v = this.port7ffd, v1 = this.port1ffd, rb = this.romBase, m = this.map;
    let rom = 0, page = 0, ram0 = false;
    switch (P.paging) {
      case '7ffd': rom = (v >> 4) & 1; page = v & 7; break;
      case '7ffd-ext': rom = (v >> 4) & 1; page = (v & 7) | ((v >> 3) & 0x18); break;               // Pentagon 512: биты 6-7 значения #7FFD — биты страницы 3-4
      case '7ffd-ext1m': rom = (v >> 4) & 1; page = (v & 7) | ((v >> 3) & 0x18) | (v & 0x20); break; // Pentagon 1024: + бит 5 → бит страницы 5
      case 'scorpion': rom = (v1 & 2) ? 2 : (v >> 4) & 1; page = (v & 7) | ((v1 >> 1) & 8); ram0 = !!(v1 & 1); break;
      case 'plus3': rom = ((v >> 4) & 1) | ((v1 >> 1) & 2); page = v & 7; break;
    }
    m[0] = ram0 ? 0 : rb + Math.min(rom, this.romCount - 1);
    m[1] = 5; m[2] = 2; m[3] = page & (P.ramPages - 1);
    if (this.trdosOn && !ram0 && m[0] >= rb) m[0] = this.trdosPage;
    if (P.paging === 'plus3' && (v1 & 1)) { const S = [[0, 1, 2, 3], [4, 5, 6, 7], [4, 5, 6, 3], [4, 7, 6, 3]][(v1 >> 1) & 3]; m[0] = S[0]; m[1] = S[1]; m[2] = S[2]; m[3] = S[3]; }
    this.updateCont();
  }
  pageOf(a) { return this.map[a >> PAGE_SHIFT]; }
  phys(a) { return (this.map[a >> PAGE_SHIFT] << PAGE_SHIFT) | (a & PM); }
  screenPage() { return (this.port7ffd & 8) ? 7 : 5; }          // бит 3 порта #7FFD выбирает экран 5/7
  // NMI — кнопка NMI / MAGIC на клонах: вектор $0066. Возвращает 'taken' | 'deferred' (Scorpion: запрос ждёт первой
  // выборки команды из ОЗУ — см. nmiFire) | 'none' (запрос проигнорирован)
  nmi() {
    if (this.prof.paging === 'scorpion') { this.nmiPending = true; return 'deferred'; }
    this.nmiFire();
    return 'taken';
  }
  // сам переход на $0066. С подключённым TR-DOS до выборки вектора включается ПЗУ TR-DOS — его обработчик $0066 выводит
  // меню TR-DOS (pentagon); на Scorpion вместо этого подключается сервисное ПЗУ (монитор): в #1FFD ставится бит 1 (ПЗУ 2)
  // и снимается бит 0 (ОЗУ в $0000), TR-DOS выключается. Без сервисного ПЗУ монитор вызывать некуда — тогда TR-DOS
  // (zesarux: scorpion_nmi, nmi_handle_pending_prepost_fetch)
  nmiFire() {
    if (this.prof.paging === 'scorpion' && (this.romSrc || []).some(s => s && s.role === 'svc')) {
      this.trdosOn = false;
      this.port1ffd = (this.port1ffd & ~1) | 2;
      this.applyMap();
    } else if (this.trdosPage >= 0) this.trdosMap(true);
    this.nmiPending = false;
    this.cpu.nmi();
  }

  readUla(p) {
    const tape = this.tape;
    let ear;
    if (tape && tape.playing) ear = tape.levelAt(this.absT()) ? 0x40 : 0;
    else ear = this.ulaLast & 0x10 ? 0x40 : 0;
    // клавиатура: нулевой бит старшего байта порта (A8…A15) выбирает полустроку с тем же номером
    // (0 = Caps/Z/X/C/V … 7 = Space/SS/M/N/B); несколько нулевых битов — ряды объединяются (И).
    // keys[r] хранит значение полустроки как его отдаёт ULA: 0 в бите = клавиша нажата.
    const keys = this.keys;
    const sel = ~(p >> 8) & 0xFF;
    let v = 0xFF;
    if (sel) for (let r = 0; r < 8; r++) if (sel & (1 << r)) v &= keys[r];
    return ear | (v & 0x1F) | 0xA0;                 // биты 5 и 7 всегда 1, бит 6 = EAR (лента); клавиши — биты 0–4
  }
  ulaWrite(v) {
    this.ulaLast = v;
    const c = v & 7;
    const t = this.cpu.t, L = (t / LINE) | 0;
    if (c !== this.border) {
      this.border = c;
      if (L < this.lines) {
        const lt = t - L * LINE;
        if (lt < 24) this.bL[L] = this.bR[L] = c;
        else if (lt < 208) this.bR[L] = c;
        else if (L + 1 < this.lines) this.bL[L + 1] = this.bR[L + 1] = c;
      }
    }
    if (this.audio) {
      const lv = ((v >> 4) & 1) | ((v >> 2) & 2);            // бит 0 = EAR, бит 1 = MIC
      if (lv !== this.bipLevel) { this.bipChanges.push(t, lv); this.bipLevel = lv; }
    }
  }
  ayWrite(v) {
    const ay = this.ay;
    ay.regs[ay.sel] = v;
    if (ay.sel === 13) ay.restart();
  }
  // чтение выбранного регистра AY (fuse ay_registerport_read). Порты ввода-вывода: порт A (R14) в режиме вывода читается
  // как «значение & $BF» (бит 6 всегда 1 — выход последовательного порта), в режиме ввода — $BF; у 8912 порта B нет,
  // поэтому R15 в режиме ввода читается как $FF
  ayRead() {
    const r = this.ay.regs, n = this.ay.sel & 15;
    if (n === 14) return r[7] & 0x40 ? r[14] & 0xBF : 0xBF;
    if (n === 15 && !(r[7] & 0x80)) return 0xFF;
    return r[n];
  }
  // «плавающая шина»: байт, который ULA в этот момент читает из экранной памяти (иначе #FF).
  // Модель как в fuse/Ramsoft: окно выборки — 128 тактов отображаемой строки; в каждом 8-тактовом слоте
  // такты 2 и 4 — биты двух колонок, 3 и 5 — их атрибуты, 0, 1, 6, 7 — шина свободна.
  floating(p) {
    const t = this.cpu.t, L = (t / LINE) | 0, F = this.screenLine;
    if (L < F || L >= F + 192) return 0xFF;
    const w = t - L * LINE;
    if (w < 0 || w >= 128) return 0xFF;
    const k = w & 7;
    if (k < 2 || k > 5) return 0xFF;
    const y = L - F, col = (w >> 2) & 0x3E | (k >> 2);
    const base = this.screenPage() * PAGE;
    return (k & 1) ? this.mem[base + 0x1800 + (y >> 3) * 32 + col]
                   : this.mem[base + ((y & 7) << 8) + ((y >> 3) & 7) * 32 + (y >> 6) * 2048 + col];
  }

  // ---------- кадр ----------
  endFrame() {
    this.frames++;
    if (this.tape && this.tape.playing) this.tape.levelAt(this.absT());     // поддерживаем позицию ленты
    if (this.audio) this.genAudio();
    if (this.autoRender) this.renderFull();
    else if (this.needRender) { this.renderFull(); this.needRender = false; }
    this.bL.fill(this.border); this.bR.fill(this.border);
  }
  runFrame() {
    const c = this.cpu, f = c.frame;
    do c.step(); while (c.frame === f);
  }
  beamRow() { return Math.max(0, Math.min(H, ((this.cpu.t / LINE) | 0) - (this.screenLine - DISP_Y))); }   // строка изображения под лучом
  renderFull() {
    this.renderRows(this.imgLast, 0, H, this.cpu.frame - 1);
    this.imgCur.set(this.imgLast);
    this.pBL.set(this.bL); this.pBR.set(this.bR);
    this.drawnRow = this.beamRow(); this.drawnFrame = this.cpu.frame;   // всё изображение актуально на момент луча
  }
  // текущее состояние для интерфейса: изображение ведётся инкрементально — строка перерисовывается из памяти,
  // когда луч проходит по ней (как у телевизора). Раньше низ брался из «прошлого полного кадра», который при
  // свободном беге никто не обновлял — ниже луча вечно висел чёрный/старый кадр.
  compose() {
    const upto = this.beamRow(), fr = this.cpu.frame, prev = this.drawnFrame;
    const last = prev === fr ? (this.drawnRow || 0) : 0;
    if (prev !== fr) {                               // новый кадр: хвост прошлого (память уже новая — компромисс) и верх нового
      if (prev !== undefined) this.renderRows(this.imgLast, this.drawnRow || 0, H, fr - 1);
      if (upto > 0) this.renderRows(this.imgLast, 0, upto, fr);
    } else if (upto > last) this.renderRows(this.imgLast, last, upto, fr);
    else if (upto < last) this.renderRows(this.imgLast, upto, H, fr);     // время пошло назад (перемотка) — перерисовать хвост
    this.drawnRow = upto; this.drawnFrame = fr;
    this.imgCur.set(this.imgLast);
    return upto;
  }
  renderRows(img, from, to, frameNo) {
    const M = this.mem, scrBase = this.screenPage() * PAGE, F = this.screenLine;
    const flash = (frameNo >> 4) & 1, ink = INK[flash], paper = PAPER[flash];
    const rowBytes = W, bL = this.bL, bR = this.bR;
    for (let r = from; r < to; r++) {
      const o = r * rowBytes, L = r + (F - DISP_Y);
      const cl = PALETTE[bL[L]], cr = PALETTE[bR[L]];
      const y = r - DISP_Y;                          // строка экрана 0..191
      if (y < 0 || y >= 192) {
        img.fill(cl, o, o + (W >> 1));
        img.fill(cr, o + (W >> 1), o + W);
        continue;
      }
      const bitAddr = scrBase + ((y & 7) << 8) + ((y >> 3) & 7) * 32 + (y >> 6) * 2048;
      const attrAddr = scrBase + 0x1800 + (y >> 3) * 32;
      img.fill(cl, o, o + DISP_X);
      let p = o + DISP_X;
      for (let i = 0; i < 32; i++) {
        const bits = M[bitAddr + i], a = M[attrAddr + i], ci = ink[a], cp = paper[a];
        for (let b = 7; b >= 0; b--) { const c = (bits >> b) & 1 ? ci : cp; img[p++] = c; }
      }
      img.fill(cr, p, o + W);
    }
  }

  // ---------- аудио ----------
  genAudio() {
    this.spfAcc += this.spfExact;
    const n = Math.floor(this.spfAcc);
    this.spfAcc -= n;
    if (!this.audioBuf || this.audioBuf.length !== n) this.audioBuf = new Float32Array(n);
    const out = this.audioBuf;
    out.fill(0);
    const ch = this.bipChanges;
    let ci = 0, lv = this.bipStart || 0;
    let hp = this.bipHp || 0, px = this.bipPx || 0;
    for (let s = 0; s < n; s++) {
      const ts = s * this.frameT / n;
      while (ci < ch.length && ch[ci] <= ts) { lv = ch[ci + 1]; ci += 2; }
      const x = (lv & 1 ? 0.6 : 0) + (lv & 2 ? 0.2 : 0);
      hp += 0.02 * (x - px); px = x;
      out[s] += hp;
    }
    this.bipHp = hp; this.bipPx = px;
    this.bipStart = this.bipLevel;
    ch.length = 0;
    this.ay.synth(out);
    return out;
  }

  // ---------- загрузка ----------
  // u8: SNA 48/128K; возвращает { is128, pc, border, wide } (wide — в снапшоте больше памяти, чем у модели)
  loadSNA(u8) {
    const len = u8.length;
    if (len !== 49179 && len < 131102) throw new Error(T("не SNA: размер {0}", (len)));
    const is128 = len > 49179;
    const w = o => u8[o] | u8[o + 1] << 8;
    // SNA-128: за 48K-блоком идут PC (49179), порт 7FFD (49181), флаг TR-DOS (49182; в файлах длиной 131102 его нет) и остальные банки
    const blk = 27, p7 = 49181, banks = len >= 131103 ? 49183 : 49182;
    const c = this.cpu;
    c.reset(true);
    this.ay.reset();
    c.i = u8[0]; c.l2 = u8[1]; c.h2 = u8[2]; c.e2 = u8[3]; c.d2 = u8[4]; c.c2 = u8[5]; c.b2 = u8[6]; c.f2 = u8[7]; c.a2 = u8[8];
    c.l = u8[9]; c.h = u8[10]; c.e = u8[11]; c.d = u8[12]; c.c = u8[13]; c.b = u8[14];
    c.iy = w(15); c.ix = w(17);
    const iff = (u8[19] >> 2) & 1;
    c.iff1 = iff; c.iff2 = iff;
    c.r = (u8[20] & 0x7F) | ((u8[19] & 0x20) << 2);
    c.f = u8[21]; c.a = u8[22]; c.sp = w(23); c.im = Math.min(2, u8[25] & 3);
    c.wz = 0; c.q = 0; c.eiLock = 0; c.halted = false;
    const M = this.mem, RP = this.ramPages;
    M.fill(0, 0, RP * PAGE);
    M.set(u8.subarray(blk, blk + PAGE), 5 * PAGE);
    M.set(u8.subarray(blk + PAGE, blk + 2 * PAGE), 2 * PAGE);
    if (!is128) M.set(u8.subarray(blk + 2 * PAGE, blk + 3 * PAGE), 0);
    let border = 0;
    this.port1ffd = 0;
    if (is128) {
      // раскладка как у libspectrum/ZEsarUX: третий блок 16K — банк, отображённый в $C000 (биты 0–2 порта 7FFD),
      // за ним остальные банки по возрастанию (кроме 5, 2 и этого); рамка — в байте 26, как и у 48K
      c.pc = w(49179);
      border = u8[26] & 7;
      const b = u8[p7], paged = b & 7;
      this.port7ffd = 0;
      this.set7ffd(b);
      if (paged !== 5 && paged !== 2 && paged < RP) M.set(u8.subarray(blk + 2 * PAGE, blk + 3 * PAGE), paged * PAGE);
      const order = [0, 1, 3, 4, 6, 7].filter(pg => pg !== paged);
      for (let k = 0; k < order.length; k++) if (order[k] < RP && banks + (k + 1) * PAGE <= len) M.set(u8.subarray(banks + k * PAGE, banks + (k + 1) * PAGE), order[k] * PAGE);
    } else {
      border = u8[26] & 7;
      this.port7ffd = 0;
      this.applyMap();
      // 48K SNA: PC лежит на вершине стека (два последних байта файла — это просто память $FFFE-$FFFF)
      c.pc = M[this.phys(c.sp)] | M[this.phys((c.sp + 1) & 0xFFFF)] << 8;
      c.sp = (c.sp + 2) & 0xFFFF;
    }
    this.ulaLast = border;
    this.border = border;
    this.bL.fill(border); this.bR.fill(border);
    this.frames = 0;
    this.dirtyAll();
    // позиция в кадре в снапшоте не хранится: считаем, что импульс /INT этого кадра уже прошёл
    c.t = this.prof.intLen;
    return { is128, pc: c.pc, border, wide: RP < 8 };
  }
  saveSNA() {
    const c = this.cpu, M = this.mem, is128 = this.prof.paging !== 'none';
    // в $C000 банк 5 или 2 (all-RAM): он записан дважды, остальные шесть банков не помещаются в 131103 — файл длиннее на банк (как у libspectrum)
    const dup = is128 && ((this.port7ffd & 7) === 5 || (this.port7ffd & 7) === 2);
    const out = new Uint8Array(is128 ? 131103 + (dup ? PAGE : 0) : 49179);
    const w = (o, v) => { out[o] = v & 255; out[o + 1] = v >> 8; };
    out[0] = c.i; w(1, c.h2 << 8 | c.l2); w(3, c.d2 << 8 | c.e2); w(5, c.b2 << 8 | c.c2); w(7, c.a2 << 8 | c.f2);
    w(9, c.h << 8 | c.l); w(11, c.d << 8 | c.e); w(13, c.b << 8 | c.c); w(15, c.iy); w(17, c.ix);
    out[19] = (c.iff2 ? 4 : 0) | ((c.r & 0x80) >> 2) | ((this.border & 3) << 6);
    out[20] = c.r & 0x7F; w(21, c.a << 8 | c.f); w(23, c.sp); out[25] = c.im & 3; out[26] = this.border & 7;
    out.set(M.subarray(5 * PAGE, 6 * PAGE), 27);
    out.set(M.subarray(2 * PAGE, 3 * PAGE), 27 + PAGE);
    out.set(M.subarray(0, PAGE), 27 + 2 * PAGE);
    if (!is128) {                                      // 48K SNA: PC проталкивается в стек
      const sp2 = (c.sp - 2) & 0xFFFF;
      const put = (ph, v) => { const b = (ph >> 14) === 5 ? 0 : (ph >> 14) === 2 ? 1 : 2; out[27 + b * PAGE + (ph & (PAGE - 1))] = v; };
      put(this.phys(sp2), c.pc & 255); put(this.phys((sp2 + 1) & 0xFFFF), c.pc >> 8);
      w(23, sp2);
      return out;
    }
    // как libspectrum: третий блок — банк в $C000, байт 49181 — значение 7FFD целиком (с битами банка), далее — остальные банки по возрастанию
    const paged = this.port7ffd & 7;
    out.set(M.subarray(paged * PAGE, (paged + 1) * PAGE), 27 + 2 * PAGE);
    w(49179, c.pc);
    out[49181] = this.port7ffd;
    out[49182] = 0;
    const order = [0, 1, 3, 4, 6, 7].filter(pg => pg !== paged && pg < this.ramPages && (dup || (pg !== 5 && pg !== 2)));
    for (let k = 0; k < order.length; k++) out.set(M.subarray(order[k] * PAGE, (order[k] + 1) * PAGE), 49183 + k * PAGE);
    return out;
  }

  // ---------- .z80 (v1/v2/v3) ----------
  // Сжатие блоков .z80 — RLE «ED ED <число> <байт>» (как в libspectrum; это не zlib!)
  static z80Unpack(src, limit = PAGE) {
    const out = new Uint8Array(limit);
    let o = 0;
    for (let i = 0; i < src.length && o < limit; i++) {
      if (src[i] === 0xED && i + 1 < src.length && src[i + 1] === 0xED) {
        if (i + 3 >= src.length) break;
        const n = src[i + 2], b = src[i + 3];
        for (let k = 0; k < n && o < limit; k++) out[o++] = b;
        i += 3;
      } else out[o++] = src[i];
    }
    if (o < limit) throw new Error(T('не Z80: блок короче 16K'));
    return out;
  }
  static z80Pack(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
      const b = src[i];
      let run = 1;
      while (i + run < src.length && src[i + run] === b && run < 255) run++;
      if (run >= 5 || (b === 0xED && run >= 2)) { out.push(0xED, 0xED, run, b); }
      else for (let k = 0; k < run; k++) out.push(b);
      i += run;
    }
    return Uint8Array.from(out);
  }
  // таблицы машин .z80 (libspectrum z80.c): байт 34
  static get Z80_V3_MACHINE() { return { 0: 's48', 1: 's48', 2: 's48', 3: 's48', 4: 's128', 5: 's128', 6: 's128', 7: 'plus3', 8: 'plus3', 9: 'pentagon', 10: 'scorpion', 12: 'plus2', 13: 'plus3', 14: 's48', 15: 's48', 128: 's48' }; }
  static get Z80_V2_MACHINE() { return { 0: 's48', 1: 's48', 2: 's48', 3: 's128', 4: 's128' }; }
  static get Z80_MACHINE_BYTE() { return { s48: 0, s128: 4, plus2: 12, pentagon: 9, pentagon512: 9, pentagon1024: 9, scorpion: 10, plus3: 7 }; }
  // → { regs, pages: [[страница ОЗУ, Uint8Array 16K]], machine: id профиля, version }
  static loadZ80(u8) {
    if (u8.length < 30) throw new Error(T('не Z80: короткий файл'));
    const r16 = o => u8[o] | u8[o + 1] << 8;
    const fl = u8[12];
    const regs = {
      A: u8[0], F: u8[1], B: u8[3], C: u8[2], D: u8[14], E: u8[13], H: u8[5], L: u8[4],
      A2: u8[21], F2: u8[22], B2: u8[16], C2: u8[15], D2: u8[18], E2: u8[17], H2: u8[20], L2: u8[19],
      IX: r16(25), IY: r16(23), SP: r16(8), PC: r16(6), I: u8[10], R: (u8[11] & 0x7F) | ((fl & 1) << 7),
      IFF1: u8[27] ? 1 : 0, IFF2: u8[28] ? 1 : 0, IM: u8[29] & 3, border: (fl >> 1) & 7,
      p7: 0, p1ffd: 0, ay: null, aySel: 0, tLo: -1, tHi: 0,
    };
    const pages = [];
    const whole48 = d => { pages.push([5, d.subarray(0, PAGE)], [2, d.subarray(PAGE, 2 * PAGE)], [0, d.subarray(2 * PAGE, 3 * PAGE)]); };
    if (regs.PC !== 0) {                               // v1: 48K одним блоком сразу за 30-байтным заголовком
      if (fl & 0x10) whole48(Spectrum.z80Unpack(u8.subarray(30), 3 * PAGE));
      else { if (u8.length - 30 < 3 * PAGE) throw new Error(T('не Z80: мало данных')); whole48(u8.subarray(30, 30 + 3 * PAGE)); }
      return { regs, pages, machine: 's48', version: 1 };
    }
    const len = r16(30);
    if (len !== 23 && len !== 54 && len !== 55) throw new Error(T("не Z80: неизвестная длина расширенного заголовка ({0})", (len)));
    const version = len === 23 ? 2 : 3;
    regs.PC = r16(32);
    const mb = u8[34], xfl = u8[37];
    regs.p7 = u8[35];
    regs.aySel = u8[38] & 15; regs.ay = u8.slice(39, 55);
    regs.p1ffd = len === 55 ? u8[86] : 0;
    if (version === 3) { regs.tLo = r16(55); regs.tHi = u8[57]; }
    let machine = (version === 2 ? Spectrum.Z80_V2_MACHINE : Spectrum.Z80_V3_MACHINE)[mb];
    if (!machine) throw new Error(T("не Z80: неизвестный тип машины ({0})", (mb)));
    if (xfl & 0x80 && machine === 's128') machine = 'plus2';     // Spectaculator: «модифицированное железо»
    let pos = 32 + len;
    const looksPaged = () => {
      if (pos + 3 > u8.length) return false;
      const d = r16(pos), pg = u8[pos + 2];
      return pg >= 3 && pg <= 66 && (d === 0xFFFF ? pos + 3 + PAGE <= u8.length : pos + 3 + d <= u8.length);
    };
    if (machine === 's48' && !looksPaged()) {          // v2, 48K: один блок без заголовка (как в v1)
      if (u8.length - pos < 3 * PAGE) throw new Error(T('не Z80: мало данных'));
      whole48((fl & 0x10) ? Spectrum.z80Unpack(u8.subarray(pos), 3 * PAGE) : u8.subarray(pos, pos + 3 * PAGE));
      return { regs, pages, machine, version };
    }
    const blocks = new Map();                          // страница файла → данные
    let cut = false;                                   // блок, не поместившийся в файл (обрыв)
    while (pos + 3 <= u8.length) {
      if (u8[pos] === 0 && u8[pos + 1] === 0 && u8[pos + 2] === 0 && u8[pos + 3] === 0x53 && u8[pos + 4] === 0x4C && u8[pos + 5] === 0x54) break;   // .slt-хвост
      const d = r16(pos), pg = u8[pos + 2];
      if (d === 0xFFFF) { if (pos + 3 + PAGE > u8.length) { cut = true; break; } blocks.set(pg, u8.slice(pos + 3, pos + 3 + PAGE)); pos += 3 + PAGE; }
      else { if (pos + 3 + d > u8.length) { cut = true; break; } blocks.set(pg, Spectrum.z80Unpack(u8.subarray(pos + 3, pos + 3 + d))); pos += 3 + d; }
    }
    if (!blocks.size) throw new Error(T('не Z80: нет блоков памяти'));
    if (machine === 's48') {
      // 48K постранично: Fuse/libspectrum — страницы 4,5,8 = $8000,$C000,$4000; «адресный» вариант (другие эмуляторы) — 4,5,6
      const m = blocks.has(8) ? { 4: 2, 5: 0, 8: 5 } : blocks.has(6) ? { 4: 5, 5: 2, 6: 0 } : { 4: 2, 5: 0, 8: 5 };
      for (const [fp, d] of blocks) if (m[fp] !== undefined) pages.push([m[fp], d]);
    } else {
      for (const [fp, d] of blocks) if (fp >= 3 && fp !== 11) pages.push([fp - 3, d]);    // 3..10 = ОЗУ 0..7; 11 — ПЗУ Multiface
    }
    // обрыв в середине хвоста страниц — не валидный снимок с обнулёнными банками (как у v1: «мало данных»);
    // если все страницы на месте, а за ними обрезан чужой довесок — не мешает
    if (cut && pages.length < (machine === 's48' ? 3 : 8)) throw new Error(T('не Z80: файл оборван — страниц памяти {0} из {1}', (pages.length), (machine === 's48' ? 3 : 8)));
    // Pentagon 512/1024 не имеют своего кода: узнаём по числу страниц
    if (machine === 'pentagon') { const mx = Math.max(...pages.map(p => p[0])); if (mx >= 32) machine = 'pentagon1024'; else if (mx >= 8) machine = 'pentagon512'; }
    return { regs, pages, machine, version };
  }
  applyZ80(snap) {
    const r = snap.regs, c = this.cpu, RP = this.ramPages;
    c.reset(true);
    this.ay.reset();
    c.a = r.A; c.f = r.F; c.b = r.B; c.c = r.C; c.d = r.D; c.e = r.E; c.h = r.H; c.l = r.L;
    c.a2 = r.A2; c.f2 = r.F2; c.b2 = r.B2; c.c2 = r.C2; c.d2 = r.D2; c.e2 = r.E2; c.h2 = r.H2; c.l2 = r.L2;
    c.ix = r.IX; c.iy = r.IY; c.sp = r.SP; c.pc = r.PC; c.i = r.I; c.r = r.R; c.iff1 = r.IFF1; c.iff2 = r.IFF2; c.im = Math.min(2, r.IM);
    c.wz = 0; c.q = 0; c.eiLock = 0; c.halted = false;
    if (r.wz !== undefined) { c.wz = r.wz & 0xFFFF; c.eiLock = r.eiLock ? 1 : 0; c.halted = !!r.halted; }   // SZX: memptr, последняя инструкция — EI, HALT
    this.mem.fill(0, 0, RP * PAGE);
    for (const [p, d] of snap.pages) if (p < RP) this.mem.set(d.subarray(0, PAGE), p * PAGE);
    this.port7ffd = (r.p7 || 0) & 255; this.port1ffd = r.p1ffd || 0;
    this.applyMap();
    if (r.ay) { this.ay.regs.set(r.ay.subarray(0, 16)); this.ay.sel = r.aySel & 15; }
    const border = r.border & 7;
    this.ulaLast = border; this.border = border;
    this.bL.fill(border); this.bR.fill(border);
    this.frames = 0;
    this.dirtyAll();
    // позиция в кадре: из заголовка v3 (или такты от прерывания в SZX); иначе считаем, что /INT этого кадра уже прошёл
    if (r.tStates !== undefined) c.t = r.tStates % this.frameT;
    else if (r.tLo >= 0) {
      const q = Math.floor(this.frameT / 4);
      const t = ((r.tHi + 1) % 4 + 1) * q - (r.tLo + 1);
      c.t = t >= 0 && t < this.frameT ? t : 0;
    } else c.t = this.prof.intLen;
    return { is128: this.prof.paging !== 'none', pc: c.pc, border, machine: snap.machine, version: snap.version, wide: RP < 8 };
  }
  // сохранить .z80 v3 (страницы 16K; RLE-сжатие — если короче)
  // full — все банки (Pentagon 512/1024, Scorpion: иначе старшие банки теряются; Fuse/libspectrum такие файлы не читает)
  saveZ80(opts = {}) {
    const c = this.cpu, P = this.prof, out = [], full = !!opts.full;
    const b = v => out.push(v & 255), w = v => { out.push(v & 255, v >> 8 & 255); };
    b(c.a); b(c.f); w(c.b << 8 | c.c); w(c.h << 8 | c.l); w(0); w(c.sp); b(c.i); b(c.r & 0x7F); b((c.r >> 7) + ((this.border & 7) << 1));
    w(c.d << 8 | c.e); w(c.b2 << 8 | c.c2); w(c.d2 << 8 | c.e2); w(c.h2 << 8 | c.l2); b(c.a2); b(c.f2); w(c.iy); w(c.ix);
    b(c.iff1 ? 255 : 0); b(c.iff2 ? 255 : 0); b(c.im & 3);
    const has1ffd = this.has1ffd;
    w(has1ffd ? 55 : 54); w(c.pc); b(Spectrum.Z80_MACHINE_BYTE[P.id] === undefined ? 0 : Spectrum.Z80_MACHINE_BYTE[P.id]);
    b(this.port7ffd); b(0); b(0); b(this.ay.sel & 15); for (let i = 0; i < 16; i++) b(this.ay.regs[i]);
    const q = Math.floor(this.frameT / 4);
    w(q - (c.t % q) - 1); b((Math.floor(c.t / q) + 3) % 4);
    b(0); b(0); b(0); b(0xFF); b(0xFF);                       // spectator, MGT, Multiface, «0-8191/8192-16383 — ПЗУ»
    for (let i = 0; i < 20; i++) b(0);                        // пользовательский джойстик
    b(0); b(0); b(0);                                         // тип MGT, Disciple
    if (has1ffd) b(this.port1ffd);
    const page = (num, data) => {
      const z = Spectrum.z80Pack(data);
      if (z.length < PAGE) { w(z.length); b(num); for (const x of z) out.push(x); }
      else { w(0xFFFF); b(num); for (const x of data) out.push(x); }
    };
    if (P.paging === 'none') { page(4, this.mem.subarray(2 * PAGE, 3 * PAGE)); page(5, this.mem.subarray(0, PAGE)); page(8, this.mem.subarray(5 * PAGE, 6 * PAGE)); }
    else for (let i = 0; i < (full ? P.ramPages : Math.min(P.ramPages, 16)); i++) page(i + 3, this.mem.subarray(i * PAGE, (i + 1) * PAGE));
    return Uint8Array.from(out);
  }

}
