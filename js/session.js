import { T, setLang } from './i18n.js';
// Сессия отладчика: машина + движок + статический анализ + экспорт + обработка сообщений UI.
// Без worker-обвязки (postMessage/таймеры/аудио) — тестируется в Node; js/worker.js — тонкая оболочка.
import { Spectrum } from './machine.js';
import { Debugger, J_MASK } from './debug.js';
import { PAGE, PAGE_SHIFT, W, H } from './consts.js';
import { autoLabel, analyze } from './analyze.js';
import { decode, text as fmtText } from './disasm.js';
import { Program, describeFeatures } from './funcs.js';
import { lift, liftText } from './lift.js';
import { exportAsm } from './export.js';
import { buildBlocks, writeSkool, writeCtl } from './skool.js';
import { exportHtml } from './htmlexport.js';
import { listProgram, listVars, basicAreas, listBlock } from './basic.js';
import { VERSION } from './version.js';
import { PROFILES, PROFILE_ORDER, defaultProfileForSnapshot } from './profiles.js';
import { tapeFromTAP, tapeFromTZX, tapeFromPZX, parseTRD, parseSCL, sclToTrd, detectFormat, describeTapeBlocks } from './formats.js';
import { parseSZX } from './szx.js';
import { writeCodeMap } from './codemap.js';
import { fileGroup, romIdFor, tapeReport } from './openplan.js';

const PM = PAGE - 1;
const SENT = { __sent: true }, SENT_RUN = { __sent: true, fx: 'run' };   // ответ уже отправлен; второй — машина запущена, worker будит свой квант
// учёт загрузки с ленты: вход LD-BYTES стандартного ПЗУ (inc d / ex af,af' / dec d / di) и переход на машинный код из USR
// (ld hl,$2d2b / push hl / push bc / ret — зонд на последнем ret). Подписи отделяют ПЗУ BASIC от редактора 128K и TR-DOS в $0000
const LD_BYTES = 0x0556, LD_BYTES_SIG = [0x14, 0x08, 0x15, 0xF3], USR_CODE = 0x34B6, USR_JUMP = 0x34BB, USR_SIG = [0x21, 0x2B, 0x2D, 0xE5];
const TAPE_LOADED = () => ({ data: {}, headers: [], entries: [] });     // data — номер блока → { name, typeCode, length, start, page, declared }; headers — прочитанные заголовки (номера); entries — входы USR { page, addr, n }
const KIND_BY_EXT = { sna: 'sna', z80: 'z80', szx: 'szx', sym: 'sym', lst: 'lst', tap: 'tap', tzx: 'tzx', pzx: 'pzx', trd: 'trd', scl: 'scl', pok: 'pok', rom: 'rom', zxdbg: 'ann', skool: 'skool', ctl: 'ctl', ref: 'ref' };
const u8of = d => d instanceof Uint8Array ? d : new Uint8Array(d || 0);

export class Session {
  // post(msg, transfer?) — отправка сообщения UI
  constructor(post) {
    this.post = post;
    this.m = new Spectrum('s128', null);
    this.dbg = new Debugger(this.m);
    this.m.autoRender = false;
    this.m.needRender = true;
    this.loadedName = '';
    this.loaded = null;                          // что записано в память машины: { kind: 'snap'|'tape'|'disk'|'bin', name }; null — память пуста, никто ничего не грузил
    this.entry = null;                           // точка старта загруженного: { page, addr, why: 'pc'|'tape'|'usr'|'boot'|'file'|'bin'|'code' }
    this.landRev = 0;                            // выросло — точка старта новая, дизасемблер один раз показывает её
    this.entryWhy = 'code'; this.entryTape = false;
    this.dbg.onEntry = phys => this.entryFound(phys);
    this.romRev = 0;                           // счётчик смены набора образов ПЗУ (для кэша доступности по моделям)
    this.autoModel = true;                     // модель выбирается по снимку, пока пользователь не выберет сам
    this.lastAnalysis = null;                 // код/данные последних 4 окон (логические карты)
    this.romDirty = true;                     // переслать страницы ПЗУ в UI
    this.mediaRev = 1; this._mediaSent = 0;   // версия «лента/диск»: описание пересылается в UI только при изменении
    this.tapeTurbo = false;                  // загрузка с ленты идёт без ограничения темпа, пока лента играет
    this._prog = null;
    this._code = new Map();                   // страница → карта кода (для страниц вне текущей карты)
    this._cdata = new Map();                  // страница → карта данных (для страниц вне текущей карты)
    // аннотации из UI (физические адреса): метки/комментарии/пометки кода и данных/функции/переменные
    this.ann = { labels: new Map(), comments: new Map(), code: new Set(), data: new Set(), functions: new Map(), vars: new Map() };
    this.romImgs = new Map();                 // id образа → Uint8Array (для повторного заполнения после смены модели)
  }

  // ---------- эффекты для worker'а ----------
  fx(kind) { return kind ? { __fx: kind } : {}; }
  stopped() { return { __fx: 'stopped' }; }
  // ---------- служебное ----------
  profileInfo() { return this.dbg.profileInfo(); }
  romPages() {
    const out = [], m = this.m;
    for (let p = m.romBase; p < m.mem.length / PAGE; p++) out.push({ page: p, buf: m.mem.slice(p * PAGE, (p + 1) * PAGE).buffer });
    this.romDirty = false;
    return out;
  }
  journal(from, count) {
    const dbg = this.dbg;
    from = Math.max(from, dbg.seq - dbg.jcount);
    count = Math.max(0, Math.min(from + count, dbg.seq) - from);
    const out = new Uint32Array(count * 8), banks = new Uint8Array(count);
    for (let i = 0; i < count; i++) { const k = (from + i) & J_MASK, src = k << 3; out.set(dbg.jbuf.subarray(src, src + 8), i * 8); banks[i] = dbg.jbank[k * 2] & 255; }
    return { from, count, buf: out.buffer, banks: banks.buffer };
  }
  // кадр для UI: изображение + лёгкие живые данные
  framePayload() {
    const m = this.m, c = m.cpu, dbg = this.dbg;
    if (m.needRender) { m.renderFull(); m.needRender = false; }
    const upto = m.compose();
    const img = m.imgCur.buffer.slice(0);
    const fm = { type: 'frame', img, beamRow: upto, w: W, h: H, regs: c.regs(), t: c.t, frame: c.frame, pc: c.pc, pcPhys: dbg.physOf(c.pc), map: Array.from(m.map),
      port7ffd: m.port7ffd, port1ffd: m.port1ffd, border: m.border, ulaLast: m.ulaLast, ay: Array.from(m.ay.regs), aySel: m.ay.sel, running: dbg.running, seq: dbg.seq, mt: dbg.mt,
      watches: dbg.watchValues, frameT: m.frameT, lines: m.lines, screenLine: m.screenLine, speed: dbg.speed, reason: dbg.reason, detail: dbg.detail,
      tape: this.tapeNow(), trdosOn: !!m.trdosOn, hasAy: m.hasAy };
    const tr = [img];
    return { fm, tr };
  }
  statePayload(withMem, all = false, extra = {}) {
    const m = this.m;
    if (all) m.dirtyAll();
    const st = this.dbg.state(withMem);
    const tr = [];
    if (st.mem) { st.mem = st.mem.slice(0); tr.push(st.mem); }
    if (this.romDirty) {
      const rp = this.romPages();
      st.romPages = rp.map(r => r.page); st.romData = rp.map(r => r.buf); for (const r of rp) tr.push(r.buf);
    }
    st.console = this.dbg.consoleOut.splice(0);
    if (this.dbg.romRev !== this.dbg.romSent) {       // встроенные метки ПЗУ — только когда они изменились (модель, образы ПЗУ)
      this.dbg.romSent = this.dbg.romRev;
      const pages = {}; for (const [p, l] of this.dbg.symbols.rom) pages[p] = l;
      const fx = {}; for (const [p, t] of this.dbg.romFx) fx[p] = t;
      st.romLabels = { pages, sysExtra: this.dbg.symbols.extra.map(s => [s.value, s.name]), fx };
    }
    st.tape = this.tapeNow();                      // лента — с именем и полной длительностью (tapeNow)
    st.loaded = this.loaded; st.entry = this.entry; st.landRev = this.landRev;
    if (this.mediaRev !== this._mediaSent) {       // состав ленты/диска — только когда он изменился
      this._mediaSent = this.mediaRev;
      st.tapeInfo = this.tapeInfo; st.disk = this.disk ? this.diskState().disk : null;
    }
    Object.assign(st, extra);
    if (extra.journal) tr.push(extra.journal.buf, extra.journal.banks);
    return { msg: { type: 'state', ...st }, tr };
  }
  postState(withMem, all, extra) { const { msg, tr } = this.statePayload(withMem, all, extra); this.post(msg, tr); }
  postFrame(force) { const { fm, tr } = this.framePayload(); this.post(fm, tr); }
  flushConsole() { if (!this.dbg.consoleOut.length) return false; this.post({ type: 'console', lines: this.dbg.consoleOut.splice(0) }); return true; }
  // полное состояние после остановки; msg/result — ответ на запрос, вызвавший остановку
  stoppedAll(msg, result) {
    this.dbg.fast = false;                            // остановились — шаги снова пишутся в журнал
    if (msg && msg.rid !== undefined) this.post({ type: 'id', rid: msg.rid, result: result || {} });
    this.m.needRender = true;
    this.postFrame(true);
    const jt = this.journal(this.dbg.seq - 600, 600);
    this.postState(true, false, { journal: jt });
    this.flushConsole();
  }
  invalidate() { this._prog = null; this._code.clear(); this._cdata.clear(); this.dbg.xrMemo = null; }   // память менялась извне — ссылки по банкам начинаем заново

  // ---------- метки ----------
  // логический адрес страницы в «типовом» окне: банк 5 → $4000, банк 2 → $8000, ПЗУ → как есть, остальные → $C000
  logicalOfPhys(phys) {
    const pg = phys >> 14, off = phys & PM, rb = this.m.romBase;
    return pg === 5 ? 0x4000 | off : pg === 2 ? 0x8000 | off : pg >= rb ? off : 0xC000 | off;
  }
  labelAt(phys) {
    if (phys === null || phys === undefined) return null;
    return this.ann.labels.get(phys) || this.dbg.symbols.label(phys >> 14, this.logicalOfPhys(phys)) || null;
  }
  // карта кода страницы (page-relative bitmap 2048 Б) или null
  pageCode(page) {
    if (page === null || page === undefined || page < 0 || page >= this.m.mem.length / PAGE) return null;
    if (this._code.has(page)) return this._code.get(page);
    const m = this.m, dbg = this.dbg, A = this.lastAnalysis;
    let bm = null;
    if (A) { const w = A.map.indexOf(page); if (w >= 0) bm = A.code.subarray(w * 2048, (w + 1) * 2048); }
    if (!bm) {
      // страница вне текущей карты: seeds — исполнявшиеся PC, метки, пользовательские пометки
      const base = page * PAGE, syms = dbg.symbols.list;
      let any = false;
      for (let off = 0; off < PAGE && !any; off++) if (dbg.hits[base + off]) any = true;
      const labels = [], forceCode = [], forceData = [];
      if (!any) for (const s of syms) if (!s.sys && s.value >= 0x4000 && (!s.pages || s.pages.includes(page))) { labels.push(0x8000 | (s.value & PM)); any = true; }
      for (const p of this.ann.code) if ((p >> 14) === page) { forceCode.push(p); any = true; }
      if (!any && page < m.romBase) return null;
      for (const p of this.ann.data) if ((p >> 14) === page) forceData.push(p);
      const map = [page, page, page, page];
      const r = analyze(m.mem, map, { seeds: [], labels, forceCode, forceData, romBase: m.romBase, executed: this.execBitmap(), calc28: this.dbg.romCalc.has(map[0]) });
      bm = r.code.subarray(2 * 2048, 3 * 2048);
      this._cdata.set(page, r.data.subarray(2 * 2048, 3 * 2048));
    }
    this._code.set(page, bm);
    return bm;
  }
  // карта данных страницы (адреса, на которые ссылались как на данные, и нулевые прогонки) или null
  pageData(page) {
    if (page === null || page === undefined || page < 0 || page >= this.m.mem.length / PAGE) return null;
    const A = this.lastAnalysis;
    if (A) { const w = A.map.indexOf(page); if (w >= 0) return A.data.subarray(w * 2048, (w + 1) * 2048); }
    this.pageCode(page);                                  // анализ страницы вне карты заодно заполняет _cdata
    return this._cdata.get(page) || null;
  }
  execBitmap() {
    if (!this._exec) {
      const N = this.m.mem.length, b = new Uint8Array(N >> 3);
      for (let p = 0; p < N; p++) if (this.dbg.hits[p]) b[p >> 3] |= 1 << (p & 7);
      this._exec = b;
    }
    return this._exec;
  }
  program() {
    if (!this._prog) {
      const m = this.m;
      this._exec = null;
      this._prog = new Program({ mem: m.mem, romBase: m.romBase, ramPages: m.ramPages, map: () => m.map,
        label: (page, off) => this.labelAt(page * PAGE + off), codeOf: page => this.pageCode(page), ...this.progEnv() });
      if (this.lastAnalysis) this.setCodeFrom(this.lastAnalysis);
    }
    return this._prog;
  }
  // эффекты рутин ПЗУ (js/romfx.js) и пропуск литералов калькулятора — общие для всех Program этой сессии
  progEnv() {
    return {
      fx: phys => { const t = this.dbg.romFx.get(phys >> PAGE_SHIFT); return t ? t[phys & (PAGE - 1)] || null : null; },
      calc28: this.dbg.romCalc,
    };
  }
  setCodeFrom(A) {
    if (!this._prog) return;
    for (let w = 0; w < 4; w++) this._prog.setCode(A.map[w], A.code.subarray(w * 2048, (w + 1) * 2048));
  }

  // ---------- загрузка ----------
  kindOf(name, u8) {
    const ext = (name.lastIndexOf('.') >= 0 ? name.slice(name.lastIndexOf('.') + 1) : '').toLowerCase();
    try { const k = detectFormat(name, u8); if (k && k !== 'unknown' && k !== 'bin') return k; } catch { /* по расширению */ }
    return KIND_BY_EXT[ext] || null;
  }
  // описание файла для мастера открытия — что в нём известно до загрузки; разборщики те же, что при загрузке
  peek(name, u8) {
    const kind = this.kindOf(name, u8) || detectFormat(name, u8) || 'unknown';
    const r = { name, kind, group: fileGroup(kind), size: u8.length };
    try {
      if (kind === 'sna') {
        const is128 = u8.length > 49179;
        if (is128) r.pc = u8[49179] | u8[49180] << 8;
        else { const sp = u8[23] | u8[24] << 8, at = a => { a &= 0xFFFF; return a >= 0x4000 && 27 + a - 0x4000 < u8.length ? u8[27 + a - 0x4000] : 0; }; r.pc = at(sp) | at(sp + 1) << 8; }   // 48K: PC на вершине стека, как в loadSNA
        r.ramKb = is128 ? 128 : 48; r.modelHint = defaultProfileForSnapshot({ is128 }, null);
      } else if (kind === 'z80' || kind === 'szx') {
        const s = kind === 'z80' ? Spectrum.loadZ80(u8) : parseSZX(u8);
        r.pc = s.regs.PC; r.machine = s.machine; r.ramKb = (PROFILES[s.machine] || {}).ramKb; r.pages = s.pages.length;
        r.modelHint = defaultProfileForSnapshot({ machine: s.machine }, null);
      } else if (kind === 'tap' || kind === 'tzx' || kind === 'pzx') {
        const t = kind === 'tap' ? tapeFromTAP(u8) : kind === 'pzx' ? tapeFromPZX(u8) : tapeFromTZX(u8);
        const heads = t.blocks.filter(b => b.type === 'header');
        r.blocks = t.blocks.length; r.totalMs = Math.round(t.blocks.reduce((a, b) => a + (b.ms || 0), 0));
        r.programs = heads.filter(b => b.typeCode === 0).length;
        r.headers = heads.slice(0, 16).map(b => ({ index: b.index, typeCode: b.typeCode, name: b.name || '', length: b.length, param1: b.param1, start: b.start }));
        r.from = heads.map(b => ({ index: b.index, typeCode: b.typeCode, name: b.name || '' }));   // все заголовки: с какого блока начать LOAD ""
      } else if (kind === 'trd' || kind === 'scl') {
        const d = kind === 'trd' ? parseTRD(u8) : parseSCL(u8);
        r.files = d.files.map(f => ({ index: f.index, name: f.name, type: f.type, start: f.start, length: f.length, param1: f.param1 }));
        r.bootLine = d.bootLine || ''; r.checksumOk = d.checksumOk;
      } else if (kind === 'rom') r.slot = romIdFor(name, u8);
    } catch (e) { r.error = e.message; }
    return r;
  }
  // чем заполнены слоты ПЗУ у модели id с теми же образами: чего не хватает, что заменено, есть ли TR-DOS —
  // для списка моделей в мастере. Текущая машина — как есть; другая — временная Spectrum с теми же образами
  // (тот же fillRoms), кэш живёт до смены набора образов
  romStatus(id) {
    const m = this.m;
    if (id === m.prof.id) return { missing: m.missingRoms.slice(), standIn: m.standInRoms.slice(), trdos: m.trdosPage >= 0 };
    if (!this._romStat || this._romStat.rev !== this.romRev) this._romStat = { rev: this.romRev, by: {} };
    if (!this._romStat.by[id]) {
      const sm = new Spectrum(id);
      for (const [k, d] of this.romImgs) sm.setRomImage(k, d);
      this._romStat.by[id] = { missing: sm.missingRoms.slice(), standIn: sm.standInRoms.slice(), trdos: sm.trdosPage >= 0 };
    }
    return this._romStat.by[id];
  }
  // ---------- что загружено и с чего программа начинается ----------
  // «загружено» знает только ядро: снимок, блоки ленты, загрузка с дискеты, бинарник (UI пишет его порциями через poke и сообщает отдельным
  // сообщением). Вставленная лента или диск — ещё не «загружено»: память они не трогают. Сброс и смена модели память сохраняют — отметка остаётся
  markLoaded(kind, name) {
    if (!this.loaded || this.loaded.kind !== kind || this.loaded.name !== name) this.loaded = { kind, name };
  }
  setEntry(page, addr, why) {
    const old = this.entry;
    this.entry = { page, addr, why };
    if (!old || old.page !== page || old.addr !== addr) this.landRev++;      // тот же адрес (зонд USR подтвердил найденный) — не дёргаем лишний раз
  }
  armEntry(why) { this.dbg.entryArm = true; this.entryWhy = why; }
  entryFound(phys) {
    const page = phys >> PAGE_SHIFT, off = phys & PM, w = this.m.map.indexOf(page);      // адрес — логический: окно страницы + смещение
    this.entryTape = this.entryWhy === 'tape';
    this.setEntry(page, w >= 0 ? (w << PAGE_SHIFT) | off : off, this.entryWhy);
  }
  // лента дочитана или остановлена, а точка старта не встретилась (BASIC без USR, блоки загружены без запуска): как в отчёте мастера —
  // выполняемый код в ОЗУ, вход USR или первый код-блок
  tapeSettle() {
    const t = this.m.tape, L = this.tapeInfo && this.tapeInfo.loaded, m = this.m;
    if (!t || !L || this.entryTape || !Object.keys(L.data).length) return;
    const rep = tapeReport(L, { pcPage: m.map[m.cpu.pc >> 14], pcAddr: m.cpu.pc, ramPages: m.ramPages, errNr: m.mem[(5 << PAGE_SHIFT) | 0x5C3A] });
    if (rep.target) { this.entryTape = true; this.setEntry(rep.target.page, rep.target.addr, rep.why); }
  }
  loadSnapshot(name, u8, model = null) {
    const m = this.m, dbg = this.dbg;
    const kind = this.kindOf(name, u8);
    // модель из снапшота (Z80): другая → переключаем до загрузки памяти
    // 48K-снимок на модели с ПЗУ 128K (Spectrum 128K/+2) с прерываниями IM 1 не работает: обработчик ПЗУ уходит в $5B00,
    // где в 48K-памяти снимка его нет. Как в Fuse/ZEsarUX, модель берётся из снимка, пока пользователь не выберет её сам
    const snap = kind === 'z80' ? Spectrum.loadZ80(u8) : kind === 'szx' ? parseSZX(u8) : null;
    const want = defaultProfileForSnapshot(snap ? { machine: snap.machine } : kind === 'sna' ? { is128: u8.length > 49179 } : null, m.prof.id);
    // model — выбор мастера открытия: 'auto' — по файлу, только на этот раз; id — модель пользователя (автовыбор выключается)
    const pick = model === 'auto' ? want : model && PROFILES[model] ? (this.autoModel = false, model) : this.autoModel ? want : null;
    let switched = false;
    if (pick && pick !== m.prof.id) { dbg.setMachine(pick); switched = true; }
    const info = snap ? m.applyZ80(snap) : m.loadSNA(u8);
    this.loadedName = name;
    dbg.afterLoad();
    dbg.stop('load');
    this.markLoaded('snap', name);
    this.entry = null; this.entryTape = false;
    const pg = m.map[m.cpu.pc >> 14];
    if (pg < m.ramPages) this.setEntry(pg, m.cpu.pc, 'pc'); else this.armEntry('pc');      // PC в ПЗУ (снимок из редактора) — точка старта будет первой командой в ОЗУ
    this.invalidate();
    this.lastAnalysis = null;
    m.needRender = true;
    return { name, kind, ...info, switched, profile: this.profileInfo(), symCount: dbg.symbols.list.length, lstLines: dbg.symbols.lst.length, hasRom: m.hasRom };
  }
  afterSnapshot(opts) {
    const dbg = this.dbg, m = this.m;
    // без .sym/.lst метки и листинг прежней программы не переходят на новую: остаются только встроенные (системные) метки —
    // как в интерфейсе (applyLoaded); пользовательские метки принадлежали проекту прежней программы, новые придут с её проектом
    if (opts.sym) dbg.symbols.loadSym(opts.sym); else { dbg.symbols.list = dbg.symbols.list.filter(s => s.sys); dbg.symbols.reindex(); }
    if (opts.lst) dbg.symbols.loadLst(opts.lst, m.mem, m.ramPages); else { dbg.symbols.lst = []; dbg.symbols.lstFiles = []; dbg.symbols.haveLst = false; dbg.symbols.srcAt.clear(); }
    if (opts.pok && this.applyPok) this.applyPok(opts.pok);
    this.tapeTrackReset();                     // память другая — прежний список «что прочитано» больше ни к чему
  }

  // ---------- функции ----------
  // ссылки на адрес по последнему анализу: { calls, jmps } — цели call/jp/jr, в том числе из невыведенных банков
  // (память ссылок); их не видит график страниц Program. Индекс строится один раз на результат анализа
  xrefsTo(phys) {
    const A = this.lastAnalysis;
    if (!A || !A.xrTo) return null;
    if (this._xrFor !== A) {
      const m = this._xrIdx = new Map(), x = A.xrTo;
      for (let i = 0; i < x.length;) {
        const k = x[i], n = x[i + 1], e = { calls: 0, jmps: 0, from: [] };      // from — источники вызовов (до 12)
        for (let j = 0; j < n; j++) { const t = x[i + 3 + 2 * j]; if (t === 1) { e.calls++; if (e.from.length < 12) e.from.push(x[i + 2 + 2 * j]); } else if (t === 2 || t === 3) e.jmps++; }
        if (e.calls || e.jmps) m.set(k, e);
        i += 2 + n;
      }
      this._xrFor = A;
    }
    return this._xrIdx.get(phys) || null;
  }
  fnSummary(f, prog) {
    const dbg = this.dbg;
    const name = this.labelAt(f.entry) || null;
    const sym = name ? dbg.symbols.resolve(name) : null;
    const fi = this.ann.functions.get(f.entry);
    const xcalls = (this.xrefsTo(f.entry) || { calls: 0 }).calls;   // вызовы из других банков график страниц Program не видит — берём из анализа
    return { entry: f.entry, page: f.page, off: f.off, end: f.end, kind: f.kind === 'block' && xcalls > 0 ? 'sub' : f.kind, insns: f.insns.length, calls: f.calls.length, tailCalls: f.tailCalls.length,
      callers: Math.max(prog.callersOf(f.entry).length, xcalls), indirect: f.indirect, name, ai: fi ? { title: fi.title, summary: fi.summary, accepted: fi.accepted } : null,
      sys: !!(sym && sym.sys),                   // имя из встроенной таблицы (рутины редактора 128K в ОЗУ) — служебный код, не программа
      guess: name ? [] : prog.guess(f).slice(0, 3).map(g => ({ name: g.name, why: g.why, score: g.score })),
      hits: dbg.hits[f.entry] || 0, ts: Math.round(dbg.ts[f.entry] || 0) };
  }
  fnInfo(f, prog) {
    const m = this.m, dbg = this.dbg, base = f.page * PAGE, la0 = f.win * PAGE;
    const rd = a => m.mem[base | (a & PM)];
    const s = this.fnSummary(f, prog);
    const r = prog.regs(f);
    const lf = a => this.labelAt(prog.resolve(a, f.win, f.page));
    const asm = f.insns.map(({ off, d }) => { const phys = base | off; return { phys, len: d.len, text: fmtText(d, { label: lf }), bytes: Array.from(m.mem.subarray(phys, phys + d.len)), comment: this.ann.comments.get(phys) || null }; });
    const callees = new Map();
    for (const c of f.calls) { if (c.phys === null) continue; const e = callees.get(c.phys) || { phys: c.phys, n: 0, name: this.labelAt(c.phys), from: [] }; e.n++; if (e.from.length < 4) e.from.push(c.from); callees.set(c.phys, e); }
    const callers = prog.callersOf(f.entry).map(x => ({ ...x, name: this.labelAt(x.from) }));
    return { ...s, win: f.win, regs: r, features: describeFeatures(f, prog), asm, callees: [...callees.values()], callers, shares: f.shares, fallsTo: f.fallsTo, tailCalls: f.tailCalls,
      runtime: this.dbg.callArgs(f.entry, 8) };
  }
  listing(f, prog) { return this.fnInfo(f, prog).asm; }
  // базовые блоки функции для вида «Граф» — в карте окон дизасемблера (банки в окне могут отличаться от машинных):
  // свой Program по этой карте и анализ для неё; строится лениво, только страница с функцией
  fnGraph(phys, map, msg = {}) {
    const dbg = this.dbg, m = this.m;
    const A = this.lastAnalysis && this.lastAnalysis.map.join(',') === map.join(',') ? this.lastAnalysis : dbg.analysis(map, { forceCode: [...this.ann.code], forceData: [...this.ann.data] });
    const prog = new Program({ mem: m.mem, romBase: m.romBase, ramPages: m.ramPages, map: () => map, label: (page, off) => this.labelAt(page * PAGE + off),
      codeOf: page => { const w = map.indexOf(page); return w >= 0 ? A.code.subarray(w * 2048, (w + 1) * 2048) : null; }, ...this.progEnv() });
    for (let w = 0; w < 4; w++) prog.setCode(map[w], A.code.subarray(w * 2048, (w + 1) * 2048));
    const page0 = phys >> PAGE_SHIFT, off = phys & PM, win0 = map.indexOf(page0);
    const bm = win0 >= 0 ? A.code.subarray(win0 * 2048, (win0 + 1) * 2048) : this.pageCode(page0);   // страница вне окон дизасемблера — своя карта кода
    if (bm && win0 < 0) prog.setCode(page0, bm);
    const pg = prog.page(page0);
    const inBlocks = x => x.page === page0 && x.blocks.some(b => { const l = b.insns[b.insns.length - 1]; return phys >= x.entry - x.off + b.start && phys < x.entry - x.off + (l ? l.off + l.d.len : b.start); });
    const f = pg.owner.get(off) || pg.funcs.find(inBlocks) || null;
    // в ОЗУ адрес не код и без метки — это данные: показываем фрагмент (анализ ПЗУ неполный, там — обход потока)
    if (!f && page0 < m.romBase && !(bm && (bm[off >> 3] >> (off & 7) & 1)) && !this.labelAt(phys)) return { error: T('не код'), phys };
    if (!f || msg.local || (phys !== f.entry && this.labelAt(phys) && !f.blocks.some(b => f.page * PAGE + b.start === phys))) return this.fnGraphLocal(phys, prog);
    const base = f.page * PAGE;
    return { entry: f.entry, page: f.page, win: f.win, name: this.labelAt(f.entry) || null, kind: f.kind, indirect: f.indirect,
      blocks: f.blocks.map(b => { const last = b.insns[b.insns.length - 1]; return { start: base | b.start, end: base | (last.off + last.d.len), term: b.term, tgt: b.tgt === undefined ? null : b.tgt }; }) };
  }
  // анализ не выделил здесь функцию (ПЗУ, ещё не обойдённый код): граф строится обходом потока в пределах страницы.
  // Вход — самая дальняя метка не выше 0x300 байт назад, от которой линейное декодирование доходит до адреса курсора
  // без ret/jp/halt; иначе сам адрес. call не заходим, jp вперёд на именованную цель — выход (хвостовой вызов)
  fnGraphLocal(phys, prog) {
    const m = this.m, dbg = this.dbg, page = phys >> PAGE_SHIFT, off = phys & PM, base = phys & ~PM, win = prog.windowOf(page), la0 = win << PAGE_SHIFT;
    const rd = a => m.mem[base | (a & PM)], flow = a => decode(la0 | a, rd), isData = a => this.ann.data.has(base | a);
    const cands = new Set([off]), lo = Math.max(0, off - 0x300);
    for (const [p] of this.ann.labels) if ((p >> PAGE_SHIFT) === page && (p & PM) >= lo && (p & PM) < off) cands.add(p & PM);
    for (const s of dbg.symbols.list) if (!s.sys && s.pages && s.pages.includes(page) && (s.value & PM) >= lo && (s.value & PM) < off) cands.add(s.value & PM);
    const rom = dbg.symbols.rom.get(page);
    if (rom) for (const k in rom) if (+k >= lo && +k < off) cands.add(+k);
    let entry = off;
    for (const c of [...cands].sort((a, b) => b - a)) {
      let a = c;
      while (a < off && !isData(a)) { const d = flow(a); if (d.flow === 'jmp' || d.flow === 'ret' || d.flow === 'halt') break; a += d.len; }
      if (a === off) { entry = c; break; }
    }
    // 1) обход потока: собираем адреса инструкций и цели переходов; 2) блоки — от лидеров (вход, цели, после передач управления)
    const code = new Map(), targets = new Set([entry]), queue = [entry]; let count = 0, indirect = false;
    while (queue.length && count < 4000 && code.size < 4000) {
      let a = queue.pop();
      while (a >= 0 && a < PAGE && !code.has(a) && !isData(a)) {
        const d = flow(a); code.set(a, d); count++;
        const n = a + d.len, tp = d.target === null || d.indirect ? null : prog.resolve(d.target, win, page), t = tp !== null && (tp >> PAGE_SHIFT) === page ? tp & PM : -1;
        if (d.flow === 'jmp') {
          indirect = indirect || !!d.indirect;
          if (t >= 0 && !code.has(t) && !(t > n && t !== entry && this.labelAt(base | t))) { targets.add(t); queue.push(t); }   // вперёд на именованную цель — выход
          break;
        }
        if (d.flow === 'jcc') { if (t >= 0) { targets.add(t); queue.push(t); } }
        if (d.flow === 'retcc' || d.flow === 'jcc') { if (n < PAGE && !code.has(n)) queue.push(n); break; }   // после условной передачи код продолжается
        if (d.flow === 'ret' || d.flow === 'halt') break;
        a = n;
      }
    }
    const blocks = []; let cur = null, prevEnd = -1;
    for (const a of [...code.keys()].sort((x, y) => x - y)) {
      const d = code.get(a);
      if (!cur || a !== prevEnd || cur.term !== null || targets.has(a)) { cur = { start: a, insns: [], term: null, tgt: undefined }; blocks.push(cur); }
      cur.insns.push({ off: a, d });
      if (d.flow === 'jmp') { cur.term = d.indirect ? 'ijmp' : 'jmp'; cur.tgt = d.target; }
      else if (d.flow === 'jcc') { cur.term = 'jcc'; cur.tgt = d.target; }
      else if (d.flow === 'ret' || d.flow === 'retcc' || d.flow === 'halt') cur.term = d.flow;
      prevEnd = a + d.len;
    }
    const home = blocks.find(b => entry >= b.start && b.insns.length && entry < b.insns[b.insns.length - 1].off + b.insns[b.insns.length - 1].d.len);
    if (home && home.start !== entry) entry = home.start;
    return { entry: base | entry, page, win, name: this.labelAt(base | entry) || null, kind: 'local', indirect, local: true,
      blocks: blocks.map(b => { const last = b.insns[b.insns.length - 1]; return { start: base | b.start, end: base | (last.off + last.d.len), term: b.term, tgt: b.tgt === undefined ? null : b.tgt }; }) };
  }

  // ответ с типизированными массивами: переносятся КОПИИ (перенос отсоединяет буфер у отправителя — оригиналы нужны worker'у)
  postTyped(msg, obj, keys) {
    const out = { ...obj }, tr = [];
    for (const k of keys) { if (obj[k]) { const c = obj[k].slice(); out[k] = c; tr.push(c.buffer); } }
    this.post({ type: 'id', rid: msg.rid, result: out }, tr);
  }
  // полная обработка сообщения (вызывает worker): ответ + эффекты; возвращает эффект ('stopped'|'run'|'light'|null)
  async dispatch(msg) {
    try {
      const r = await this.handle(msg);
      if (r === SENT) return null;
      if (r === SENT_RUN) return 'run';
      let fx = null;
      if (r && r.__fx) { fx = r.__fx; delete r.__fx; }
      // результат с полем error — это отказ: UI получает rejected promise (единое правило для всех сообщений)
      if (msg.rid !== undefined) this.post(r && typeof r.error === 'string' ? { type: 'id', rid: msg.rid, ...r } : { type: 'id', rid: msg.rid, result: r || {} });
      if (fx === 'stopped') this.stoppedAll();
      else if (fx === 'light') this.postState(false);
      return fx;
    } catch (err) {
      this.dbg.log(T("ошибка: {0}", (err.message)), 'error');
      this.flushConsole();
      this.post({ type: 'werror', message: `${msg.type}: ${err.message}`, stack: err && err.stack || '' });
      if (msg.rid !== undefined) this.post({ type: 'id', rid: msg.rid, error: err.message });
      return null;
    }
  }

  // ---------- главный обработчик: возвращает SENT (ответ уже отправлен) или объект результата ----------
  handle(msg) {
    const m = this.m, dbg = this.dbg;
    switch (msg.type) {
      case 'lang': setLang(msg.lang); return { ok: true };                    // язык сообщений worker'а — словарь общий с интерфейсом
      case 'init': {
        if (msg.lang) setLang(msg.lang);
        this.autoModel = msg.autoModel !== false;             // сохранённый выбор модели в настройках — считаем выбором пользователя
        if (msg.roms) for (const id in msg.roms) if (msg.roms[id] && msg.roms[id].byteLength) { this.romImgs.set(id, u8of(msg.roms[id])); m.setRomImage(id, this.romImgs.get(id)); }
        this.romRev++;
        dbg.syncRomLabels();                             // метки ПЗУ зависят от того, чем реально заполнены слоты
        if (msg.profile && msg.profile !== m.prof.id) dbg.setMachine(msg.profile);
        m.reset(true); dbg.afterLoad(); dbg.stop('reset');
        this.romDirty = true; this.invalidate(); this.lastAnalysis = null;
        return { hasRom: m.hasRom, profile: this.profileInfo() };
      }
      case 'rom': { this.romImgs.set(msg.id, u8of(msg.data)); m.setRomImage(msg.id, this.romImgs.get(msg.id)); this.romRev++; dbg.syncRomLabels(); this.romDirty = true; this.invalidate(); this.lastAnalysis = null; return { profile: this.profileInfo() }; }
      case 'machine': {
        if (msg.model === 'list') return { models: PROFILE_ORDER.map(id => ({ id, ...PROFILES[id], needs: PROFILES[id].roms.map(r => r.id), ...this.romStatus(id) })) };
        if (msg.model === m.prof.id) return { profile: this.profileInfo() };
        dbg.setMachine(msg.model);                         // неизвестная модель бросит исключение — авто-выбор остаётся
        this.autoModel = false;                            // выбрал пользователь — снимки модель больше не меняют
        for (const [id, d] of this.romImgs) m.setRomImage(id, d);
        if (this.disk && m.fdc) m.fdc.attach(this.disk.img);   // у новой модели свой контроллер — диск вставляется в него
        dbg.syncRomLabels();
        this.romDirty = true; this.invalidate(); this.lastAnalysis = null;
        return { profile: this.profileInfo(), __fx: 'stopped' };
      }
      case 'load': {
        if (msg.name.endsWith('.sym') || this.kindOf(msg.name, u8of(msg.data)) === 'sym') { const n = dbg.symbols.loadSym(msg.text || new TextDecoder().decode(u8of(msg.data))); this.invalidate(); return { n, __fx: 'light' }; }
        if (msg.name.endsWith('.lst') || this.kindOf(msg.name, u8of(msg.data)) === 'lst') { const n = dbg.symbols.loadLst(msg.text || new TextDecoder().decode(u8of(msg.data)), m.mem, m.ramPages); this.invalidate(); return { n, files: dbg.symbols.lstFiles, __fx: 'light' }; }
        const kind = msg.kind || this.kindOf(msg.name, u8of(msg.data));
        if (kind === 'tap' || kind === 'tzx' || kind === 'pzx') { const r = this.insertTape(msg.name, u8of(msg.data), kind, msg.tapeLoad, msg.tapeLoaded); this.post({ type: 'id', rid: msg.rid, result: r }); this.postState(false); return r.auto ? SENT_RUN : SENT; }
        if (kind === 'trd' || kind === 'scl') {
          const d = this.insertDisk(msg.name, u8of(msg.data), kind);
          this.post({ type: 'id', rid: msg.rid, result: d });
          if (msg.boot && !d.disk.bootWhy) { this.bootDisk(); return SENT_RUN; }   // мастер: вставить и сразу загрузиться
          this.postState(false); return SENT;
        }
        const r = this.loadSnapshot(msg.name, u8of(msg.data), msg.model);
        this.afterSnapshot(msg);
        r.symCount = dbg.symbols.list.length; r.lstLines = dbg.symbols.lst.length;      // метки и листинг загружает afterSnapshot — считаем после него
        this.romDirty = true; this.romRev++;
        const tr = [];
        this.post({ type: 'id', rid: msg.rid, result: r }, tr);
        this.stoppedAll();
        return SENT;
      }
      case 'sym': { const n = dbg.symbols.loadSym(msg.text); this.invalidate(); return { n, __fx: 'light' }; }
      case 'lst': { const n = dbg.symbols.loadLst(msg.text, m.mem, m.ramPages); this.invalidate(); return { n, files: dbg.symbols.lstFiles, __fx: 'light' }; }
      // аннотации UI (физ. адреса): метки → символы, остальное — для листинга/анализа/экспорта
      case 'ann': {
        const A = this.ann;
        A.labels = new Map((msg.labels || []).map(l => [l.phys, l.name]));
        A.comments = new Map(msg.comments || []);
        A.code = new Set(msg.code || []); A.data = new Set(msg.data || []);
        A.functions = new Map((msg.functions || []).map(f => [f.phys, f]));
        A.vars = new Map((msg.vars || []).map(v => [v.phys, v]));
        dbg.symbols.setUser([...A.labels].map(([phys, name]) => ({ name, value: this.logicalOfPhys(phys), pages: [phys >> 14] })));
        this._prog = null;
        return { n: A.labels.size, __fx: 'light' };
      }
      case 'reset': { m.reset(true); this.tapeTrackReset(); dbg.afterLoad(); dbg.stop('reset'); this.stoppedAll(msg); return SENT; }
      case 'run': dbg.resume(); this.postState(false); return { __fx: 'run' };
      case 'pause': dbg.pause(); this.stoppedAll(msg); return SENT;
      case 'step': {
        const k = msg.kind || 'into';
        if (k === 'into') dbg.stepInto();
        else if (k === 'over') dbg.stepOver();
        else if (k === 'out') dbg.stepOut();
        else if (k === 'frame') dbg.stepFrame();
        else if (k === 'int') dbg.stepInt();
        else if (k === 'back') dbg.stepBack(msg.n || 1);
        else if (k === 'backover') dbg.stepBackOver();
        else if (k === 'backout') dbg.stepBackOut();
        else if (k === 'backrun') dbg.reverseRun();
        else if (k === 'goto') dbg.reverseTo(msg.seq);
        if (!dbg.running) { this.stoppedAll(msg, { lines: dbg.command('regs') }); return SENT; }
        this.postState(false); return { __fx: 'run' };
      }
      case 'runto': dbg.runTo(msg.page, msg.addr); this.postState(false); return { __fx: 'run' };
      case 'raster': dbg.stepRaster(msg.line, msg.off || 0); this.postState(false); return { __fx: 'run' };
      case 'tbreak': dbg.stepToT(msg.t); this.postState(false); return { __fx: 'run' };
      case 'runfor': dbg.runFrames(msg.frames); this.postState(false); return { __fx: 'run' };   // прогнать N кадров и остановиться (мастер открытия)
      case 'peek': return this.peek(msg.name, u8of(msg.data));
      case 'speed': dbg.speed = msg.v === 'max' || msg.v === 0 ? 0 : Math.max(1, +msg.v); return { speed: dbg.speed, __fx: 'light' };
      case 'state': { const { msg: sm, tr } = this.statePayload(!!msg.mem, !!msg.all); if (msg.rid !== undefined) { sm.type = 'id'; sm.rid = msg.rid; sm.result = { ...sm }; delete sm.result.type; delete sm.result.rid; } this.post(sm, tr); return SENT; }
      case 'mem': {                                       // страницы целиком (зеркало UI)
        const pages = (msg.pages || []).filter(p => p >= 0 && p < m.ramPages), bufs = [];
        for (const p of pages) { m.dirty[p] = 0; bufs.push(m.mem.slice(p * PAGE, (p + 1) * PAGE).buffer); }
        this.post({ type: 'id', rid: msg.rid, result: { pages, data: bufs } }, bufs); return SENT;
      }
      case 'journal': { const j = this.journal(msg.from, msg.count); this.post({ type: 'id', rid: msg.rid, result: j }, [j.buf]); return SENT; }
      case 'analyze': {
        const r = dbg.analysis(msg.map, { forceCode: [...this.ann.code], forceData: [...this.ann.data] });
        this.lastAnalysis = r; this._exec = null;
        this._code.clear(); this._cdata.clear();          // кэш страниц держит виды прежней карты кода — сбрасываем всегда
        if (this._prog) this.setCodeFrom(r);
        this.postTyped(msg, r, ['code', 'bytes', 'data', 'rw', 'xrTo', 'xrFrom', 'hits', 'heat']);   // копии: оригиналы остаются в worker (program/setCodeFrom)
        return SENT;
      }
      case 'bp': {
        if (msg.op === 'add') { dbg.checkCond(msg.cond); const b = dbg.setBp({ page: msg.page, addr: msg.addr, cond: msg.cond || null, log: msg.log || null, enabled: msg.enabled !== false, hits: 0, countMode: msg.countMode, countN: msg.countN, logOnly: !!msg.logOnly, ignore: msg.ignore || 0 }); return { bp: { ...b }, bps: dbg.state(false).bps, __fx: 'light' }; }
        if (msg.op === 'del') dbg.delBp(msg.id);
        if (msg.op === 'toggle') { for (const b of dbg.bps.values()) if (b.id === msg.id) b.enabled = b.enabled === false; dbg.rebuildMasks(); }
        if (msg.op === 'update') { if (msg.patch && msg.patch.cond !== undefined) dbg.checkCond(msg.patch.cond); dbg.updateBp(msg.id, msg.patch || {}); }
        if (msg.op === 'clear') dbg.clearBps();
        return { bps: dbg.state(false).bps, __fx: 'light' };
      }
      case 'portbp': {
        if (msg.op === 'add') { dbg.checkCond(msg.cond); const b = dbg.addPortBp({ port: msg.port, mask: msg.mask, rw: msg.rw, cond: msg.cond || null, log: msg.log || null, logOnly: !!msg.logOnly, enabled: msg.enabled !== false, ignore: msg.ignore || 0 }); return { bp: { ...b }, portBps: dbg.portBpList(), __fx: 'light' }; }
        if (msg.op === 'del') dbg.delPortBp(msg.id);
        if (msg.op === 'update') { if (msg.patch && msg.patch.cond !== undefined) dbg.checkCond(msg.patch.cond); for (const b of dbg.portBps) if (b.id === msg.id) Object.assign(b, msg.patch || {}); }
        if (msg.op === 'clear') dbg.clearPortBps();
        return { portBps: dbg.portBpList(), __fx: 'light' };
      }
      case 'wp': {
        if (msg.op === 'add') { dbg.checkCond(msg.cond); const id = dbg.addWp(msg.page, msg.addr, msg.len || 1, msg.rw || 'rw', msg.cond || null, msg.enabled !== false); return { id, wps: dbg.state(false).wps, __fx: 'light' }; }
        if (msg.op === 'del') dbg.delWp(msg.id);
        if (msg.op === 'update') { if (msg.patch && msg.patch.cond !== undefined) dbg.checkCond(msg.patch.cond); dbg.updateWp(msg.id, msg.patch || {}); }
        if (msg.op === 'clear') { dbg.wps.clear(); dbg.rebuildMasks(); }
        return { wps: dbg.state(false).wps, __fx: 'light' };
      }
      case 'watch': dbg.setWatches(msg.list || []); return { watches: dbg.watchValues, __fx: 'light' };
      case 'cmd': {
        dbg.log('❯ ' + msg.text, 'in');
        // «machine <id>» — выбор пользователя (снимки модель больше не меняют); «machine list» и опечатка — нет
        const pick = /^\s*machine(?:\s+(?!(?:list|models)\b)\S)/i.test(msg.text);
        const lines = dbg.command(msg.text);
        if (pick && !lines.some(l => String(l).startsWith(T('ошибка: ')))) this.autoModel = false;
        for (const l of lines) dbg.log(l, 'out');
        if (/^(poke|fill|a|asm)\b/i.test(msg.text.trim())) { this.invalidate(); this.romDirty = true; }   // консольная запись может попасть и в ПЗУ
        if (!dbg.running) { this.postState(true); this.postFrame(true); } else { this.postState(false); }
        return { lines, __fx: dbg.running ? 'run' : undefined };
      }
      case 'poke': {
        if (msg.page >= 0 && msg.page < m.ramPages) {
          const base = msg.page * PAGE;
          for (let i = 0; i < msg.bytes.length; i++) m.mem[base + ((msg.addr + i) & PM)] = msg.bytes[i] & 255;
          m.touchPage(msg.page);
          this.invalidate();
        }
        m.needRender = true;
        this.postState(true);
        return {};
      }
      case 'setreg': { const out = dbg.command(`set ${msg.name} = ${msg.value}`); return { lines: out, __fx: 'light' }; }
      case 'keys': m.keys.set(msg.matrix); return { __fx: 'light' };
      // .sna хранит 128K памяти: у Pentagon 512/1024 и Scorpion старшие банки в файл не попадают (интерфейс предупреждает заранее)
      case 'save': { const sna = m.saveSNA(); const lost = m.ramPages - 8; this.post({ type: 'id', rid: msg.rid, result: { data: sna.buffer, name: this.loadedName, ...(lost > 0 ? { warning: T(".sna хранит только банки 0–7: у машины их {0}, банки 8–{1} в файл не попали", (m.ramPages), (m.ramPages - 1)) } : {}) } }, [sna.buffer]); return SENT; }
      case 'nmi': { const r = m.nmi(); if (dbg.running) { this.postState(false); return { nmi: r }; } dbg.stop('nmi'); this.stoppedAll(msg, { nmi: r }); return SENT; }   // кнопка NMI / MAGIC
      case 'savez80': {
        const z = m.saveZ80({ full: !!msg.full });
        this.post({ type: 'id', rid: msg.rid, result: { data: z.buffer, name: this.loadedName } }, [z.buffer]); return SENT;
      }
      case 'settings': {
        if (msg.audio !== undefined) m.audio = !!msg.audio;
        if (msg.contention !== undefined) m.setContention(!!msg.contention);
        if (msg.history !== undefined) dbg.history = !!msg.history;
        if (msg.profile !== undefined) dbg.profile = !!msg.profile;
        if (msg.stopAtFrame !== undefined) dbg.stopAtFrame = !!msg.stopAtFrame;
        if (msg.ayAddOn !== undefined) m.setAyAddOn(!!msg.ayAddOn);
        if (msg.cdlog !== undefined) dbg.setCdLog(msg.cdlog === 'clear' ? dbg.cdOn : !!msg.cdlog);
        return { __fx: 'light' };
      }
      case 'cdlog': { if (msg.on === 'clear') { dbg.cd.fill(0); dbg.cdVersion++; } else dbg.setCdLog(msg.on === undefined ? true : !!msg.on); return { cdOn: dbg.cdOn, cdVersion: dbg.cdVersion }; }
      case 'trace': { dbg.setTrace(!!msg.on, msg.filter || null); return { trace: { on: dbg.trace.on, count: 0, first: 0 }, __fx: 'light' }; }
      case 'traceGet': {
        const t = dbg.trace, from = msg.from || 0, skipped = Math.max(0, from - t.first);
        const lines = t.lines.slice(skipped, skipped + (msg.max || 2000));
        return { lines, from: t.first + skipped, count: t.count, first: t.first, on: t.on };
      }
      case 'search': return dbg.search(msg.spec || msg);
      case 'mark': return { bytes: dbg.memMark() };
      case 'diff': return dbg.memDiff() || { ranges: [], total: 0, missing: true };
      case 'slots': {
        if (msg.op === 'save') { const r = dbg.slotSave(msg.i); if (dbg.slots[msg.i]) dbg.slots[msg.i].ctx = { loaded: this.loaded, entry: this.entry }; this.postState(false); return { ...r, slots: this.dbg.slots.map(s => s ? { seq: s.seq, frame: s.frame, pc: s.regs.pc } : null) }; }
        if (msg.op === 'load') {                                 // вместе с машиной возвращаются «что загружено» и точка старта на момент слота
          const ctx = dbg.slots[msg.i] && dbg.slots[msg.i].ctx, r = dbg.slotLoad(msg.i);
          if (r) { this.loaded = ctx ? ctx.loaded : this.loaded; if (ctx && ctx.entry) { this.entry = ctx.entry; this.landRev++; } this.stoppedAll(msg, r); }
          return r ? SENT : { error: T('слот пуст') };
        }
        return { slots: dbg.slots.map(s => s ? { seq: s.seq, frame: s.frame, pc: s.regs.pc } : null) };
      }
      case 'loaded': {                                         // бинарник записан в память с UI (порциями через poke): в памяти что-то есть, и точка старта — его начало
        this.markLoaded(msg.kind || 'bin', msg.name || 'binary');
        if (Number.isInteger(msg.page) && msg.page >= 0 && msg.page < m.ramPages && Number.isInteger(msg.addr)) this.setEntry(msg.page, msg.addr & 0xFFFF, 'bin');   // адрес — логический (как у PC и у входов USR)
        this.postState(false);
        return { loaded: this.loaded, entry: this.entry };
      }
      case 'session': {
        // сеанс между перезагрузками страницы: состояние машины целиком (capture — то же, что слот, но без истории), «что загружено», точка старта.
        // Носители UI вставляет следом обычными сообщениями load (байты и имена хранит оно)
        if (msg.op === 'save') {
          this.tapeSettle();
          return { v: 1, profile: m.prof.id, snap: dbg.capture(), loaded: this.loaded, entry: this.entry,
            tape: this.m.tape && this.tapeInfo ? { loaded: this.tapeInfo.loaded } : null,        // что уже прочитано с ленты — после восстановления список на месте
            disk: this.disk ? { data: this.disk.img.slice(0).buffer } : null };                  // образ как он есть теперь, вместе с записями программы
        }
        if (msg.op === 'new') return this.sessionNew(msg);
        if (msg.op === 'restore') return this.sessionRestore(msg);
        throw new Error(T('неизвестное сообщение ') + 'session ' + msg.op);
      }
      case 'callargs': return dbg.callArgs(msg.phys, msg.max || 12);
      case 'hot': return { hot: dbg.hot(msg.n || 40, msg.page) };
      case 'profile': return { top: dbg.hot(msg.n || 40), totalTs: dbg.totalTs };
      case 'funcs': {
        const prog = this.program();
        if (msg.op === 'list') {
          const want = msg.pages === 'mapped' ? [...new Set(m.map)] : (msg.pages || [...Array(m.ramPages).keys()]);
          const out = [];
          for (const p of want) { const pg = prog.page(p); for (const f of pg.funcs) out.push(this.fnSummary(f, prog)); }
          return { funcs: out };
        }
        const phys = msg.phys;
        if (msg.op === 'graph') return this.fnGraph(phys, msg.map || m.map, msg);
        let f = prog.functionAt(phys);
        if (!f && msg.page !== undefined) { const pg = prog.page(msg.page); f = pg.funcs.find(x => x.off === (phys & PM)) || null; }
        if (!f) return { error: T('функция не найдена'), phys };
        if (msg.op === 'asm') return { asm: this.fnInfo(f, prog).asm, entry: f.entry };
        if (msg.op === 'lift') { const t = liftText(f, prog, { name: this.labelAt(f.entry) || undefined, where: T("страница {0}:${1}", (f.page), (f.off.toString(16).padStart(4, '0'))) }); return { ...t, entry: f.entry }; }
        if (msg.op === 'liftLines') return { lines: lift(f, prog, { name: this.labelAt(f.entry) || undefined }), entry: f.entry };
        return { ...this.fnInfo(f, prog) };
      }
      case 'lift': {
        const prog = this.program();
        const f = prog.functionAt(msg.phys);
        if (!f) return { error: T('функция не найдена') };
        return { ...liftText(f, prog, { name: this.labelAt(f.entry) || undefined, where: T("страница {0}:${1}", (f.page), (f.off.toString(16).padStart(4, '0'))) }), entry: f.entry };
      }
      case 'context': return this.aiContext(msg.phys, msg);
      case 'aifacts': return this.aiFacts();
      case 'export': return this.doExport(msg);
      case 'basic': return this.basicInfo(msg);
      case 'tape': return this.tapeOp(msg);
      case 'disk': return this.diskOp(msg);
      default: throw new Error(T('неизвестное сообщение ') + msg.type);
    }
  }

  // листинг BASIC: программа и переменные снимка (PROG…VARS), блока ленты (по заголовку) или BASIC-файла диска
  basicInfo(msg) {
    if (msg.tape !== undefined) {
      const t = this.m.tape;
      if (!t) throw new Error(T('лента не вставлена'));
      const hd = t.blocks[+msg.tape];
      const b = hd && hd.typeCode >= 0 && hd.typeCode <= 2 && t.blocks.find(x => x.headerIndex === hd.index && x.type === 'data');
      if (!b) throw new Error(T('за этим заголовком нет блока с данными'));
      return { kind: 'tape', name: hd.name || '', typeCode: hd.typeCode, ...listBlock(b.data, hd.typeCode, hd.param1 & 255) };
    }
    if (msg.disk !== undefined) {
      if (!this.disk) throw new Error(T('диск не вставлен'));
      const f = this.disk.info.files[+msg.disk];
      if (!f || f.type !== 'B') throw new Error(T('это не BASIC-файл'));
      return { kind: 'disk', name: f.name, typeCode: 0, ...listBlock(f.data, 0) };
    }
    const rd = a => this.m.cpu.bus.rd(a), A = basicAreas(rd);
    return { kind: 'mem', prog: A.prog, varsAddr: A.vars, eLine: A.eLine, lines: listProgram(rd, A.prog, A.progTo), vars: listVars(rd, A.vars, A.varsTo) };   // vars — список; адрес области — varsAddr
  }

  // ---------- сеанс между перезагрузками страницы ----------
  // восстановить сеанс, сохранённый до перезагрузки: модель, память, регистры, «что загружено» и точка старта.
  // Машина стоит — как стояла; точка старта объявляется новой (landRev), дизасемблер один раз показывает её
  sessionRestore(msg) {
    const m = this.m, dbg = this.dbg, s = msg.snap;
    if (!s || !s.ram || !s.regs) throw new Error(T('сохранённый сеанс не читается'));
    if (PROFILES[msg.profile] && msg.profile !== m.prof.id) {       // как при смене модели из меню: образы ПЗУ — заново
      dbg.setMachine(msg.profile);
      this.autoModel = false;
      for (const [id, d] of this.romImgs) m.setRomImage(id, d);
      dbg.syncRomLabels();
      this.romDirty = true;
    }
    if (s.ram.length > m.ramPages * PAGE) throw new Error(T("сеанс от машины с большим ОЗУ ({0} банков, у текущей {1})", (s.ram.length / PAGE), (m.ramPages)));
    dbg.pause(); dbg.clearTempBp(); dbg.restore(s); dbg.afterLoad();
    this.loadedName = msg.snapName || '';
    this.loaded = msg.loaded || null;
    this.entry = msg.entry || null;
    this.entryTape = !!msg.entry;                       // точка старта уже найдена: запасной расчёт по ленте (tapeSettle) её не заменит на текущий PC
    this.landRev++;
    this.tapeTurbo = false; dbg.fast = false; this.tapeTrackStop();
    this.invalidate(); this.lastAnalysis = null;
    dbg.stop('session');
    this.stoppedAll(msg, { restored: true, profile: this.profileInfo(), loaded: this.loaded, entry: this.entry, pc: m.cpu.pc });
    return SENT;
  }
  // новый сеанс: чистая машина — ОЗУ нулями, без ленты и диска, ничего не загружено
  sessionNew(msg) {
    const m = this.m, dbg = this.dbg;
    dbg.pause();
    m.reset(true); dbg.clearRam();
    if (m.tape) m.tape.pause();
    this.tapeTrackStop(); m.tape = null; this.tapeInfo = null;
    if (m.fdc && m.fdc.eject) m.fdc.eject();
    this.disk = null; this.mediaRev++;
    this.tapeTurbo = false; dbg.fast = false;
    this.loadedName = ''; this.loaded = null; this.entry = null; this.landRev++;
    dbg.afterLoad();
    dbg.clearBps(); dbg.wps.clear(); dbg.clearPortBps(); dbg.rebuildMasks();      // чистая машина — и без точек останова
    dbg.stop('new');
    this.invalidate(); this.lastAnalysis = null;
    this.stoppedAll(msg, { cleared: true, profile: this.profileInfo(), loaded: null, entry: null, pc: m.cpu.pc });
    return SENT;
  }

  // ---------- лента ----------
  // вставить ленту. На свежей машине — ничего не загружено и не запускалось после сброса — сразу грузить её:
  // тот, кто открыл .tap, ждёт программу на экране, а не пустой экран с коротким сообщением
  insertTape(name, u8, kind, wantLoad = undefined, tapeLoaded = undefined) {
    const t = kind === 'tap' ? tapeFromTAP(u8) : kind === 'pzx' ? tapeFromPZX(u8) : tapeFromTZX(u8);
    this.m.tape = t; this.mediaRev++; this.tapeTurbo = false;
    this.tapeInfo = { name, kind, blocks: this.tapeBlocks(t), loaded: TAPE_LOADED() };
    this.tapeTrackStart();
    if (tapeLoaded) this.tapeInfo.loaded = tapeLoaded;              // восстановленный сеанс: список «что прочитано с ленты» — как был
    // грузить сразу? wantLoad — явное решение мастера открытия; без него — только на свежей машине
    if (wantLoad === undefined ? !this.loadedName && !this.dbg.running && this.m.cpu.frame === 0 : wantLoad) {
      if (!this.tapeLoadBlock()) { const r = this.tapeLoad(); delete r.__fx; return { ...r, auto: true }; }
    }
    return { kind, ...this.tapeState() };
  }
  tapeBlocks(t) {
    const texts = describeTapeBlocks(t);
    return t.blocks.map((b, i) => ({ index: b.index ?? i, type: b.type, typeCode: b.typeCode, name: b.name || '', flag: b.flag, length: b.length, param1: b.param1, param2: b.param2, start: b.start, parityOk: b.parityOk, ms: Math.round(b.ms), text: texts[i] || '' }));
  }
  // можно ли загрузиться с ленты: лента вставлена и есть ПЗУ BASIC — на нём набирается LOAD ""
  tapeLoadBlock() {
    if (!this.m.tape) return T('лента не вставлена');
    if (!this.m.romSrc.some(s => s && (s.role === 'b48' || s.role === 'b3' || s.role === 'ed'))) return T('нет ПЗУ BASIC: LOAD "" набирается на нём');
    return null;
  }
  // загрузиться с ленты: сброс, лента с начала на воспроизведение, LOAD "" клавиатурой и ход без ограничения темпа.
  // На 48K (и Pentagon, Scorpion): J → LOAD, SS+P → «"», SS+P → «"», Enter. У 128K/+2 в стартовом меню ПЗУ
  // уже выделен «Tape Loader» — хватает Enter. Клавишу держим несколько кадров: ПЗУ принимает её после двух
  // одинаковых опросов. Полустроки keys[]: 0 = CS Z X C V, 5 = P O I U Y, 6 = Enter L K J H, 7 = Space SS M N B.
  // from — номер блока, с которого играть (многочастная лента: следующая часть грузится с её заголовка), иначе с начала
  tapeLoad(from) {
    const why = this.tapeLoadBlock(), m = this.m, dbg = this.dbg, t = m.tape;
    if (why) throw new Error(why);
    const at = Number.isInteger(from) && from > 0 && from < t.blocks.length ? from : 0;
    dbg.pause(); m.reset(true); this.tapeTrackReset();
    const run = n => { for (let i = 0; i < n; i++) m.runFrame(); };
    const tap = (keys, hold = 4, gap = 8) => { for (const [r, b] of keys) m.keys[r] &= ~(1 << b) & 255; run(hold); for (const [r, b] of keys) m.keys[r] |= 1 << b; run(gap); };
    run(200);                                             // ПЗУ выходит на приглашение или меню 128K
    t.rewind(); if (at) t.seekBlock(at);
    if (!(m.romSrc[0] && m.romSrc[0].role === 'ed')) { tap([[6, 3]]); tap([[7, 1], [5, 0]]); tap([[7, 1], [5, 0]]); }
    t.play();
    tap([[6, 0]], 4, 12);
    dbg.afterLoad(); dbg.fast = true; this.invalidate(); this.lastAnalysis = null;
    this.entry = null; this.entryTape = false; this.armEntry('tape');   // точка старта — первая команда программы в ОЗУ (обычно вход USR)
    this.tapeTurbo = true; dbg.resume();
    m.needRender = true; this.postFrame(true); this.postState(true);
    return { ...this.tapeState(), __fx: 'run' };
  }
  // темп загрузки: пока лента играет — без ограничения (17 минут ленты — около двадцати секунд); закончилась,
  // остановлена или извлечена — как выбрал пользователь. Вызывает worker перед каждым квантом
  tapeFast() {
    if (!this.tapeTurbo) { this.dbg.fast = false; return false; }
    if (this.m.tape && this.m.tape.playing) { this.dbg.fast = true; return true; }   // без журнала: у ленты темп максимальный, журнал всё равно не влезет
    this.tapeTurbo = false; this.dbg.fast = false;
    this.dbg.log(this.m.tape && !this.m.tape.playing && this.m.tape.done ? T('лента дочитана до конца — темп прежний') : T('лента остановлена — темп прежний'));
    this.tapeSettle();
    return false;
  }
  // состояние ленты в сообщениях (frame, state, tape): с именем и полной длительностью — суммой блоков (с паузами)
  tapeNow() {
    const t = this.m.tape;
    if (!t) return null;
    if (t.totalMs === undefined) t.totalMs = Math.round(t.blocks.reduce((a, b) => a + (b.ms || 0), 0));
    return { name: this.tapeInfo && this.tapeInfo.name, totalMs: t.totalMs, fast: this.tapeTurbo, loadWhy: this.tapeLoadBlock(), ...t.state() };   // fast — грузится без ограничения темпа; loadWhy — почему нельзя загрузиться
  }
  tapeState() {
    return this.m.tape ? { tape: this.tapeNow(), tapeInfo: this.tapeInfo } : { tape: null, tapeInfo: null };
  }
  // ---------- учёт загрузки с ленты: что машина прочитала и куда записала ----------
  // Стандартное ПЗУ читает блок в LD-BYTES ($0556: IX — куда, DE — сколько, A — флаг: 0 — заголовок, $FF — данные; возвращается
  // с C, если контрольная сумма сошлась), на машинный код из BASIC переходит в $34BB (ret на адрес из BC). Обе точки ловятся
  // зондами отладчика — по адресу команды и без остановки машины; загрузчик в ОЗУ или ПЗУ TR-DOS в этот список не попадает
  tapeTrackStart() {
    this.tapeTrackStop();
    const done = { pc: -1, fn: c => this.tapeProbeDone(c) };
    this._tapeProbes = [{ pc: LD_BYTES, fn: c => this.tapeProbeLd(c) }, { pc: USR_JUMP, fn: c => this.tapeProbeUsr(c) }, done];
    this._tapeDone = done;
    this.dbg.probes.push(...this._tapeProbes);
    this.tapeTrackReset();
  }
  tapeTrackStop() {
    if (!this._tapeProbes) return;
    const ps = this.dbg.probes;
    for (const p of this._tapeProbes) { const i = ps.indexOf(p); if (i >= 0) ps.splice(i, 1); }
    this._tapeProbes = this._tapeDone = null;
    this.tapePend = null;
  }
  // память перезаписана (сброс, снимок, LOAD "" заново) — список читается заново
  tapeTrackReset() {
    this.tapePend = null;
    if (this._tapeDone) this._tapeDone.pc = -1;
    if (this.tapeInfo) { this.tapeInfo.loaded = TAPE_LOADED(); this.mediaRev++; }
  }
  // в $0000 сейчас ПЗУ BASIC с теми же руинами? (проверка по подписи, результат — до смены страницы или образа ПЗУ)
  basicRomAt0() {
    const m = this.m, pg = m.map[0], c = this._tapeRom;
    if (!c || c.page !== pg || m.romDirty) {
      const src = pg >= m.romBase ? (m.romSrc || [])[pg - m.romBase] : null;
      let ok = !!(src && (src.role === 'b48' || src.role === 'b3'));
      const base = pg * PAGE, mem = m.mem;
      if (ok) ok = LD_BYTES_SIG.every((v, i) => mem[base + LD_BYTES + i] === v) && USR_SIG.every((v, i) => mem[base + USR_CODE + i] === v);
      this._tapeRom = { page: pg, ok };
      return ok;
    }
    return c.ok;
  }
  tapeProbeLd(c) {                          // вход LD-BYTES: запомнить параметры и адрес возврата — по нему узнаём конец блока
    if (!this.basicRomAt0()) return;
    const m = this.m, sp = c.sp, base = (m.map[sp >> 14] << PAGE_SHIFT);
    this.tapePend = { start: c.ix, len: c.d << 8 | c.e, header: c.a === 0, page: m.map[c.ix >> 14] };
    this._tapeDone.pc = m.mem[base + (sp & PM)] | m.mem[base + ((sp + 1) & PM)] << 8;
  }
  tapeProbeDone(c) {
    const p = this.tapePend, t = this.m.tape, L = this.tapeInfo && this.tapeInfo.loaded;
    this.tapePend = null; this._tapeDone.pc = -1;
    if (!p || !L || !t) return;
    if (!(c.f & 0x01)) return;                               // C снят: контрольная сумма не сошлась — ПЗУ дальше показывает ошибку
    // номер блока по позиции ленты; имя и тип — из заголовка ленты (заголовок читает и редактор 128K — своей рутиной)
    const k = t.block >= 0 ? t.block : 'r' + Object.keys(L.data).length;
    if (p.header) { if (!L.headers.includes(k)) { L.headers.push(k); this.mediaRev++; } return; }
    const hb = this.tapeInfo.blocks[+k - 1], h = hb && hb.type === 'header' ? hb : null;
    if (h && !L.headers.includes(+k - 1)) L.headers.push(+k - 1);
    L.data[k] = { name: h ? h.name : '', typeCode: h ? h.typeCode : undefined, length: p.len, start: p.start, page: p.page, declared: h ? h.start : undefined };
    this.markLoaded('tape', this.tapeInfo.name);
    if (!this.entryTape) this.entry = null;                          // лента переписала память — прежняя точка старта устарела
    this.dbg.log(T('лента: «{0}» → {1}, {2} байт', (h ? h.name : '?'), (this.dbg.fmtPhys((p.page << PAGE_SHIFT) | (p.start & PM))), (p.len)));
    this.mediaRev++;
  }
  tapeProbeUsr(c) {
    const L = this.tapeInfo && this.tapeInfo.loaded, m = this.m;
    if (!L || !this.basicRomAt0()) return;
    const a = c.b << 8 | c.c, page = m.map[a >> 14];
    if (page >= m.romBase) return;          // USR на адрес в ПЗУ — не код программы
    this.entryTape = true; this.setEntry(page, a, 'usr');             // программа пошла: её вход и есть точка старта
    const last = L.entries[L.entries.length - 1];
    if (last && last.page === page && last.addr === a) last.n++;
    else {
      if (L.entries.length < 64) L.entries.push({ page, addr: a, n: 1 });
      this.dbg.log(T('USR → {0}', (this.dbg.fmtPhys((page << PAGE_SHIFT) | (a & PM)))));
    }
    this.mediaRev++;
  }
  tapeOp(msg) {
    const t = this.m.tape;
    if (msg.op === 'state') return this.tapeState();
    if (msg.op === 'pause' || msg.op === 'stop') this.tapeSettle();
    if (msg.op === 'eject') { if (t) t.pause(); this.tapeSettle(); this.tapeTrackStop(); this.m.tape = null; this.tapeInfo = null; this.mediaRev++; this.tapeTurbo = false; return { ...this.tapeState(), __fx: 'light' }; }
    if (msg.op === 'load') return this.tapeLoad(msg.i);
    if (!t) throw new Error(T('лента не вставлена'));
    if (msg.op === 'play') t.play();
    else if (msg.op === 'pause') t.pause();
    else if (msg.op === 'stop') t.stop();
    else if (msg.op === 'rewind') t.rewind();
    else if (msg.op === 'block') t.startBlock(msg.i);
    else if (msg.op === 'seek') t.seekBlock(msg.i);
    else if (msg.op === 'insert') return this.insertTape(msg.name, u8of(msg.data), msg.kind || this.kindOf(msg.name, u8of(msg.data)));
    // «играть» не запускает машину сама: отладчик остаётся на паузе, пока пользователь не нажмёт F5
    return { ...this.tapeState(), __fx: 'light' };
  }
  // ---------- диск (TR-DOS): разбор образа; файлы можно загрузить в память напрямую или загрузиться с дискеты ----------
  // контроллеру — образ как у дисковода: .trd как есть, .scl разворачивается в диск TR-DOS с каталогом
  insertDisk(name, u8, kind) {
    const d = kind === 'trd' ? parseTRD(u8) : parseSCL(u8);
    this.disk = { name, kind, u8, img: kind === 'trd' ? u8 : sclToTrd(u8, d), info: d }; this.mediaRev++;
    if (this.m.fdc) this.m.fdc.attach(this.disk.img);
    return { kind, name, ...this.diskState() };
  }
  // можно ли загрузиться с дискеты: контроллер у модели, ПЗУ TR-DOS и 48K BASIC (в него TR-DOS ходит из своего окна)
  bootBlock() {
    const m = this.m;
    if (!m.prof.trdos) return T('у модели «{0}» нет контроллера диска — выберите 48K, 128K, +2, Pentagon или Scorpion', (m.prof.name));
    if (m.trdosPage < 0) return T('нет ПЗУ TR-DOS: положите trdos.rom к остальным ПЗУ (в ZEsarUX он лежит в Resources) и перезагрузите страницу');
    if (!m.romSrc.some(s => s && s.role === 'b48')) return T('нет ПЗУ 48K BASIC: TR-DOS вызывает его процедуры');
    return null;
  }
  // загрузиться с дискеты: сброс с подключённым ПЗУ TR-DOS и ход — TR-DOS сам найдёт файл boot (или покажет каталог)
  bootDisk() {
    const why = this.bootBlock(), m = this.m, dbg = this.dbg;
    if (why) throw new Error(why);
    if (!this.disk) throw new Error(T('диск не вставлен'));
    if (m.fdc) m.fdc.attach(this.disk.img);
    m.bootDisk();
    dbg.afterLoad(); this.romDirty = true; this.invalidate(); this.lastAnalysis = null;
    this.markLoaded('disk', this.disk.name); this.entry = null; this.entryTape = false; this.armEntry('boot');   // TR-DOS загрузит и запустит boot — первая команда в ОЗУ
    const bf = this.disk.info.files[0];                      // boot — код-файл: он грузится по своему старту и с него начинается выполнение
    if (bf && bf.name === 'boot' && bf.type === 'C' && m.map[bf.start >> 14] < m.ramPages) this.setEntry(m.map[bf.start >> 14], bf.start, 'boot');
    dbg.resume();
    m.needRender = true; this.postFrame(true); this.postState(true);
    return { ...this.diskState(), __fx: 'run' };
  }
  diskState() {
    const d = this.disk;
    if (!d) return { disk: null };
    return { disk: { name: d.name, kind: d.kind, bootLine: d.info.bootLine || '', info: d.info.info || null, checksumOk: d.info.checksumOk, attached: !!(this.m.fdc && this.m.fdc.image), bootWhy: this.bootBlock(),   // bootWhy — почему нельзя загрузиться с дискеты (null — можно)
      files: d.info.files.map(f => ({ index: f.index, name: f.name, type: f.type, param1: f.param1, param2: f.param2, start: f.start, length: f.length, sectors: f.sectors, deleted: !!f.deleted })) } };
  }
  diskOp(msg) {
    if (msg.op === 'state') return this.diskState();
    if (msg.op === 'eject') { this.disk = null; this.mediaRev++; if (this.m.fdc && this.m.fdc.eject) this.m.fdc.eject(); return { ...this.diskState(), __fx: 'light' }; }
    const d = this.disk;
    if (!d) throw new Error(T('диск не вставлен'));
    if (msg.op === 'insert') return this.insertDisk(msg.name, u8of(msg.data), msg.kind || this.kindOf(msg.name, u8of(msg.data)));
    if (msg.op === 'boot') return this.bootDisk();
    const f = d.info.files[msg.i];
    if (!f) throw new Error(T('нет файла'));
    if (msg.op === 'load') {                               // код-файл → в память по его стартовому адресу
      if (f.type === 'B') throw new Error(T('BASIC-файл нельзя просто положить в память: загрузите через TR-DOS'));
      const m = this.m, data = f.data, start = f.start;
      let skipped = 0;                                      // байты, ушедшие под ПЗУ (старт < $4000), — как на машине: их не записать
      for (let i = 0; i < data.length; i++) { const a = (start + i) & 0xFFFF; const pg = m.map[a >> 14]; if (pg < m.ramPages) m.mem[(pg << 14) | (a & 0x3FFF)] = data[i]; else skipped++; }
      for (let w = start >> 14; w <= ((start + data.length - 1) >> 14) && w < 4; w++) if (m.map[w] < m.ramPages) m.touchPage(m.map[w]);
      this.markLoaded('disk', d.name);
      if (m.map[start >> 14] < m.ramPages) this.setEntry(m.map[start >> 14], start & PM, 'file');
      this.invalidate(); this.m.needRender = true;
      this.postState(true);
      return { name: f.name, start, length: data.length, skipped };
    }
    if (msg.op === 'read') return { name: f.name, start: f.start, length: f.length, type: f.type, data: f.data.buffer.slice(0) };
    return this.diskState();
  }

  // сведения о программе для запроса к ИИ: что загружено и куда, где вход
  aiFacts() {
    const L = this.tapeInfo && this.tapeInfo.loaded, p = this.profileInfo();
    const blocks = L ? Object.values(L.data).map(d => ({ name: d.name || '', type: d.typeCode, page: d.page, start: d.start, length: d.length })) : [];
    return { name: this.loadedName || (this.loaded && this.loaded.name) || '', kind: this.loaded ? this.loaded.kind : null, machine: p.name, hasAy: p.hasAy, blocks, entry: this.entry, ramPages: this.m.ramPages };
  }

  // контекст для ИИ: листинг + псевдокод + прототип + особенности + аргументы вызовов + сведения о callee
  aiContext(phys, msg = {}) {
    const prog = this.program(), m = this.m, dbg = this.dbg;
    const f = prog.functionAt(phys) || (phys !== undefined ? prog.page(phys >> 14).funcs.find(x => x.off === (phys & PM)) : null);
    if (!f) return { error: T('функция не найдена'), phys };
    const info = this.fnInfo(f, prog);
    // в листинге для модели — и предложенные (ещё не принятые) имена функций: иначе она видит sub_61ff вместо SET_BANK
    const F = this.ann.functions;
    const aiName = ph => { const r = F.get(ph); return r && r.source === 'ai' && r.name ? r.name : null; };
    const la = a => { const w = f.win; return (w << 14) | (a & PM); };
    // адреса в листинге — логические (окно функции), в том же виде, что требует схема ответа ИИ (0x8000)
    // цели переходов и входы в середину без имени — как в дизасемблере, автометкой loc_XXXX: иначе модель не видит,
    // какие адреса стоит назвать в labels
    // (цели переходов из других входов того же кода в графике этой функции не блоки — берём из ссылок анализа)
    const starts = new Set(f.blocks.map(b => b.start)), entryOff = f.off, inner = new Set();
    for (const l of info.asm) if ((l.phys & PM) !== entryOff && this.xrefsTo(l.phys)) inner.add(l.phys);
    const nameAt = ph => this.labelAt(ph) || aiName(ph) || ((starts.has(ph & PM) || inner.has(ph)) && (ph & PM) !== entryOff ? autoLabel(ph, (this.xrefsTo(ph) || { calls: 0 }).calls ? 'call' : 'jmp', this.m.romBase) : null);
    const listing = info.asm.map(l => {
      const d = decode(la(l.phys), a => m.mem[(f.page << 14) | (a & PM)]);
      const text = fmtText(d, { label: a => nameAt(prog.resolve(a, f.win, f.page)) });
      const own = inner.has(l.phys) || starts.has(l.phys & PM) || this.labelAt(l.phys) || aiName(l.phys) ? nameAt(l.phys) || null : null;   // имя строки (цель перехода, метка) — перед инструкцией; вход функции не повторяем: он назван выше
      return `  0x${la(l.phys).toString(16).padStart(4, '0')}: ${l.bytes.map(b => b.toString(16).padStart(2, '0')).join(' ').padEnd(11)}  ${(own && (l.phys & PM) !== entryOff) ? own + ': ' : ''}${text}${l.comment ? '   ; ' + l.comment : ''}`;
    });
    const callees = info.callees.map(c => { const cf = prog.functionAt(c.phys); const cr = cf ? prog.regs(cf) : null; const fi = this.ann.functions.get(c.phys);
      return { phys: c.phys, name: c.name || aiName(c.phys) || (cf ? prog.bestName(cf) : null) || `sub_${(c.phys & PM).toString(16)}`, n: c.n, proto: cr ? `IN ${cr.in.join(',') || '-'} → OUT ${cr.out.join(',') || '-'}; MOD ${cr.mod.join(',') || '-'}` : null, title: fi ? fi.title : null, summary: fi ? fi.summary : null }; });
    const vars = [...this.ann.vars.values()].filter(v => v.phys >= f.entry && v.phys <= f.end).map(v => ({ phys: v.phys, name: v.name, type: v.type, size: v.size, comment: v.comment }));
    // вызывающие из других банков график страниц не видит: берём из ссылок анализа — и код, в который входят по call, это подпрограмма
    const xr = this.xrefsTo(f.entry) || { calls: 0, from: [] }, other = new Map();
    for (const src of xr.from) { const pg = src >> PAGE_SHIFT; if (pg === f.page) continue; const k = `${pg}:$${(src & PM).toString(16).padStart(4, '0')}`; other.set(k, (other.get(k) || 0) + 1); }
    const callersOther = [...other].slice(0, 8).map(([w, n]) => n > 1 ? `${w} ×${n}` : w).join(', ') || null;
    return { entry: f.entry, page: f.page, off: f.off, win: f.win, end: f.end, kind: f.kind === 'block' && xr.calls ? 'sub' : f.kind, callersOther, where: T("страница {0} (банк), окно ${1} — смещение ${2}", (f.page), ((f.win * PAGE).toString(16)), (f.off.toString(16).padStart(4, '0'))),
      name: info.name || aiName(f.entry), title: msg.title || null, map: [...m.map], regs: { in: info.regs.in, out: info.regs.out, mod: info.regs.mod, keep: info.regs.keep },
      features: info.features, asm: listing.join('\n'), addrs: info.asm.map(l => la(l.phys)), leaders: [...new Set([...f.blocks.map(b => la(b.start)), ...[...inner].map(la)])], pseudo: liftText(f, prog, { name: info.name || undefined }).text,
      callees, callers: info.callers.slice(0, 8), vars, runtime: info.runtime, hits: info.hits, ts: info.ts, profile: this.profileInfo() };
  }

  // экспорт: собираемый исходник / .skool и .ctl (SkoolKit); аннотации приходят из UI
  doExport(msg) {
    const m = this.m, prog = this.program();
    if (msg.kind === 'codemap') {                                     // карта исполнения в формате rzxplay.py («$XXXX» на строке) — для sna2ctl.py --map
      const map = m.map, addrs = [];
      for (let w = 0; w < 4; w++) { if (map[w] >= m.romBase) continue; for (let off = 0; off < PAGE; off++) if (this.dbg.hits[map[w] * PAGE + off]) addrs.push((w << PAGE_SHIFT) | off); }   // окно с ПЗУ пропускаем
      this.post({ type: 'id', rid: msg.rid, result: { text: writeCodeMap(addrs), count: addrs.length } }, []);
      return SENT;
    }
    const L = this.ann.labels, C = this.ann.comments, F = this.ann.functions, V = this.ann.vars;
    const pageCode = new Map(), pageData = new Map();
    const pages = msg.pages || [...Array(m.ramPages).keys()];
    for (const p of pages) {
      const bm = this.pageCode(p);
      if (bm) { pageCode.set(p, bm); prog.setCode(p, bm); }              // страницы вне окон дизасемблера — со своей картой кода
      const dm = this.pageData(p);
      if (dm) pageData.set(p, dm);
    }
    const ctx = { name: msg.name || this.loadedName || 'snapshot', mem: m.mem, romBase: m.romBase, ramPages: m.ramPages, pageCode, pageData,
      label: (page, off) => this.labelAt((page << 14) | off), romLabel: addr => this.labelAt(((this.lastAnalysis ? this.lastAnalysis.map : m.map)[0] << 14) | addr), comment: phys => C.get(phys) || null, fnInfo: phys => F.get(phys) || null,
      vars: V, userData: this.ann.data, stats: msg.stats || null,
      userLabelsIn: p => [...L].filter(([ph]) => (ph >> 14) === p).map(([ph]) => ph & PM), fnEntriesIn: p => [...F.keys()].filter(ph => (ph >> 14) === p).map(ph => ph & PM) };
    if (msg.kind === 'skool' || msg.kind === 'ctl' || msg.kind === 'html') {
      const blocks = buildBlocks(ctx, prog, { pages });
      if (msg.kind === 'html') {                                     // один автономный HTML со всеми записями
        const r = exportHtml(blocks, { name: msg.name || this.loadedName || 'snapshot', mem: m.mem, romPage: (this.lastAnalysis ? this.lastAnalysis.map : m.map)[0], version: VERSION });
        this.post({ type: 'id', rid: msg.rid, result: { text: r.html, stats: r.stats } }, []);
        return SENT;
      }
      const text = msg.kind === 'skool' ? writeSkool(blocks, msg.opts || {}) : writeCtl(blocks, msg.opts || {});
      this.post({ type: 'id', rid: msg.rid, result: { text, stats: { blocks: blocks.length, code: blocks.filter(b => b.type === 'c').length, lines: blocks.reduce((n, b) => n + b.lines.length, 0) } } }, []);
      return SENT;
    }
    const r = exportAsm(ctx, { ...(msg.opts || {}), pages });
    this.post({ type: 'id', rid: msg.rid, result: { text: r.text, bins: r.bins, stats: r.stats } });
    return SENT;
  }
}
export { SENT };
