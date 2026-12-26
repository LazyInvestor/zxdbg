import { T, getLang } from '../i18n.js';
// core.js v2 — состояние приложения, связь с worker, аннотации проекта, общие помощники UI.
import { Symbols } from '../symbols.js';
import { atomPairs, romFxHint } from '../romfx.js';
export { atomPairs, romFxHint };
import { Annotations } from '../annotations.js';
import { PAGE, PAGE_SHIFT, W, H, SR } from '../consts.js';
import { decode, format, text as disText, hx } from '../disasm.js';
import { evaluate, splitAddr, latinKeys } from '../expr.js';
import { detectFormat } from '../formats.js';
import { fileGroup, wizardWanted, pickWizardItem, romIdFor } from '../openplan.js';
export { romIdFor, fileGroup };
import { icon } from './icons.js';
export { icon };

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// h('div.tag#id', {attrs}, ...children)
export function h(spec, attrs, ...kids) {
  const [head, ...extra] = spec.split(/\s+/);
  const m = /^([a-z0-9]+)((?:[.#][\w-]+)*)$/i.exec(head);
  if (!m) throw new Error(T('h(): неверный селектор ') + spec);
  const e = document.createElement(m[1]);
  for (const t of (m[2] || '').match(/[.#][\w-]+/g) || []) t[0] === '.' ? e.classList.add(t.slice(1)) : e.id = t.slice(1);
  if (extra.length) e.classList.add(...extra);
  if (attrs) for (const k in attrs) {
    const v = attrs[k];
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className += ' ' + v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'style') Object.assign(e.style, v);
    else if (k === 'on') for (const ev in v) e.addEventListener(ev, v[ev]);
    else if (/^on[a-z]+$/.test(k) && typeof v === 'function') e.addEventListener(k.slice(2), v);      // onchange: fn, oninput: fn, oncontextmenu: fn…
    else if (k === 'value' || k === 'checked' || k === 'disabled') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
export const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const hex = (v, n = 4) => '$' + (v & (n === 2 ? 255 : n === 8 ? 0xFFFFFFFF : 65535)).toString(16).padStart(n, '0');
export const hxs = (v, n = 4) => hx(v & (n === 2 ? 255 : 65535), settings.hexStyle);
// число, дополненное неразрывными пробелами до n знаков: в сводках, обновляемых каждый кадр, соседний текст не ездит
export const padN = (v, n) => String(v).padStart(n, '\u00a0');
export const physOf = (page, addr) => (page << PAGE_SHIFT) | (addr & (PAGE - 1));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- состояние ----------
export const S = {
  pages: new Map(),                                    // страница (физ.) → Uint8Array(16K): ОЗУ и ПЗУ
  romBase: 8, ramPages: 8, profile: null, models: [],
  map: [8, 5, 2, 0], port7ffd: 0, port1ffd: 0, border: 0, ulaLast: 0, trdosOn: false,
  regs: null, t: 0, frame: 0, frames: 0, frameT: 69888, lines: 312, screenLine: 64, mt: 0,
  running: false, reason: 'load', detail: '', seq: 0, jcount: 0, jfirst: 0, canBack: false, speed: 100,
  bps: [], portBps: [], wps: [], watches: [], ay: new Uint8Array(16), aySel: 0, keys: new Uint8Array(8), pcPhys: 0, page: 2, pc: 0x8000,
  wr: null, portLog: [], totalTs: 0, journal: null, cdVersion: 0, cdOn: false, trace: { on: false, count: 0, first: 0 },
  tape: null, tapeInfo: null, disk: null, slots: [],
  symbols: new Symbols(),
  romFx: new Map(),                                    // эффекты рутин ПЗУ (js/romfx.js): страница → { адрес: { in, out, keep } }
  analysis: null, anaMap: '', autoLabels: new Map(), pageCode: {}, pageData: {},
  snapName: '', snapPath: null, version: 0, frameImg: null, beamRow: H, loaded: false, lastStopPc: -1,
  // что записано в память машины и с чего программа начинается — знает ядро (state): loaded = { kind: snap|tape|disk|bin, name } | null;
  // entry = { page, addr, why }; landRev выросло — точка старта новая, дизасемблер показывает её один раз
  loadedInfo: null, entry: null, landRev: 0,
  srcSym: null, srcLst: null, mediaSrc: {},          // чем загружались: тексты .sym/.lst снимка и байты ленты/диска — для восстановления сеанса
};
S.memPage = page => S.pages.get(page) || (S.pages.set(page, new Uint8Array(PAGE)), S.pages.get(page));
S.memAt = (page, off) => { const p = S.pages.get(page); return p ? p[off & (PAGE - 1)] : 0; };
S.physAt = phys => S.memAt(phys >> PAGE_SHIFT, phys & (PAGE - 1));
S.hasPage = page => S.pages.has(page);
// плоская физическая память (ОЗУ) — для функций, которым нужен непрерывный массив
S.memFlat = () => { const out = new Uint8Array(S.ramPages * PAGE); for (const [p, d] of S.pages) if (p < S.ramPages) out.set(d.subarray(0, PAGE), p * PAGE); return out; };

export const settings = Object.assign({
  sound: false, volume: 0.5, contention: true, history: true, profile: true, stopAtFrame: false, ayAddOn: false,
  showBytes: true, showXrefs: true, showProfile: true, showSrcLine: true, showAuto: true, showLabels: true, hexStyle: '$', fontSize: 12.5, followPc: true, beam: true,
  theme: 'zx', opacity: 1, uiScale: 1, lang: 'ru',
  ai: { provider: 'ollama', model: '', baseUrl: '', key: '', think: false },     // think — разрешить модели с размышлением думать перед ответом
  openWizard: true, openWizardSkip: {},                  // мастер открытия: показывать; по каким группам «больше не спрашивать»
  resume: true,                                         // возвращать сеанс (память машины, носители, брейкпоинты) после перезагрузки страницы
}, (() => {
  try { return JSON.parse(localStorage.getItem('zxdbg.settings') || '{}'); } catch { return {}; }   // повреждены — настройки по умолчанию
})());
export function saveSettings() { localStorage.setItem('zxdbg.settings', JSON.stringify(settings)); applySettings(); emit('settings'); }
function applySettings() {
  const r = document.documentElement;
  r.dataset.theme = settings.theme;
  r.style.setProperty('--row', Math.round(settings.fontSize * 1.68) + 'px');
  r.style.setProperty('--font-list', settings.fontSize + 'px');
  r.style.setProperty('--op', settings.opacity);
  send('settings', { audio: settings.sound, contention: settings.contention, history: settings.history, profile: settings.profile, stopAtFrame: settings.stopAtFrame, ayAddOn: settings.ayAddOn }).catch(() => {});
}

// ---------- события ----------
const listeners = new Map();
export function on(evt, fn) { if (!listeners.has(evt)) listeners.set(evt, new Set()); listeners.get(evt).add(fn); return () => listeners.get(evt).delete(fn); }
export function emit(evt, data) { const l = listeners.get(evt); if (l) for (const fn of [...l]) { try { fn(data); } catch (e) { console.error(e); } } }

// ---------- worker ----------
let worker;
let nextId = 1;
const pending = new Map();
export function send(type, payload = {}, raw = false) {
  return new Promise((resolve, reject) => {
    if (!worker) return reject(new Error(T('worker не запущен')));
    const rid = nextId++;
    pending.set(rid, { resolve, reject, raw, type });
    worker.postMessage({ type, rid, ...payload });
  });
}
function handleMsg(msg) {
  if (msg.type === 'id') {
    const p = pending.get(msg.rid);
    if (!p) return;
    pending.delete(msg.rid);
    if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.result !== undefined ? msg.result : msg);
    return;
  }
  switch (msg.type) {
    case 'state': applyState(msg); break;
    case 'frame': applyFrame(msg); break;
    case 'console': emit('console', msg.lines); break;
    case 'audio': ensureAudio(); pushAudio(msg.samples); break;
    case 'werror': (window.__err || (t => console.error(t)))(msg.message + '\n' + (msg.stack || '')); break;
  }
}
// срез журнала из worker: буферы приходят как ArrayBuffer → типизированные представления
const normJournal = j => j && j.buf && !(j.buf instanceof Uint32Array) ? { from: j.from, count: j.count, buf: new Uint32Array(j.buf), banks: new Uint8Array(j.banks || new ArrayBuffer(j.count || 0)) } : j;
// встроенные метки ПЗУ и дополнительные системные переменные — worker присылает их при смене модели или образов ПЗУ
function applyRomLabels(r) {
  S.symbols.setRomPages(new Map(Object.entries(r.pages || {}).map(([p, l]) => [+p, l])));
  S.symbols.setExtraSysvars(r.sysExtra || []);
  S.romFx = new Map(Object.entries(r.fx || {}).map(([p, t]) => [+p, t]));   // страница ПЗУ → { адрес: { in, out, keep } }
}
function applyState(msg) {
  if (msg.romLabels) applyRomLabels(msg.romLabels);
  if (msg.mem) {
    const u8 = new Uint8Array(msg.mem);
    msg.memPages.forEach((p, i) => S.pages.set(p, u8.slice(i * PAGE, (i + 1) * PAGE)));
  }
  if (msg.romPages) msg.romPages.forEach((p, i) => S.pages.set(p, new Uint8Array(msg.romData[i])));
  if (msg.profile) {
    const old = S.profile;
    S.profile = msg.profile; S.romBase = msg.profile.romBase; S.ramPages = msg.profile.ramPages;
    S.frameT = msg.profile.frameT; S.lines = msg.profile.lines; S.screenLine = msg.profile.screenLine;
    if (!old || old.id !== msg.profile.id) {
      for (const k of [...S.pages.keys()]) if (k >= S.ramPages && !(msg.romPages || []).includes(k)) S.pages.delete(k);
    }
  }
  Object.assign(S, { map: msg.map, port7ffd: msg.port7ffd, port1ffd: msg.port1ffd, border: msg.border, ulaLast: msg.ulaLast, trdosOn: msg.profile ? msg.profile.trdosOn : false,
    regs: msg.regs, t: msg.t, frame: msg.frame, frames: msg.frames, mt: msg.mt,
    running: msg.running, reason: msg.reason, detail: msg.detail, seq: msg.seq, jcount: msg.jcount, jfirst: msg.jfirst, canBack: msg.canBack, speed: msg.speed,
    bps: msg.bps || [], portBps: msg.portBps || [], wps: msg.wps || [], watches: msg.watches || [], ay: msg.ay ? Uint8Array.from(msg.ay) : S.ay, aySel: msg.aySel,
    keys: msg.keys ? Uint8Array.from(msg.keys) : S.keys, pcPhys: msg.pcPhys, page: msg.page,
    wr: msg.wr ? Uint8Array.from(msg.wr) : S.wr, portLog: msg.portLog || [], totalTs: msg.totalTs, journal: normJournal(msg.journal) || S.journal,
    cdVersion: msg.cdVersion || 0, cdOn: !!msg.cdOn, trace: msg.trace || S.trace, tape: msg.tape === undefined ? S.tape : msg.tape,
    slots: msg.slots || S.slots });
  if (S.regs) S.pc = S.regs.pc;
  S.loadedInfo = msg.loaded || null; S.loaded = !!S.loadedInfo; S.entry = msg.entry || null; S.landRev = msg.landRev || 0;
  S.version++;
  if (msg.tapeInfo !== undefined) S.tapeInfo = msg.tapeInfo;
  if (msg.disk !== undefined) S.disk = msg.disk;
  if (msg.console && msg.console.length) emit('console', msg.console);
  if (!S.running) scheduleAnalysis();
  emit('state', msg);
}
function applyFrame(msg) {
  S.frameImg = new ImageData(new Uint8ClampedArray(msg.img), msg.w, msg.h);
  S.beamRow = msg.beamRow;
  S.regs = msg.regs; S.t = msg.t; S.frame = msg.frame; S.pc = msg.pc; S.pcPhys = msg.pcPhys; S.page = msg.pc >> PAGE_SHIFT ? msg.map[msg.pc >> PAGE_SHIFT] : msg.map[0];
  if (msg.map) S.map = msg.map;
  S.port7ffd = msg.port7ffd; S.port1ffd = msg.port1ffd; S.border = msg.border; S.ulaLast = msg.ulaLast; S.ay = Uint8Array.from(msg.ay); S.aySel = msg.aySel;
  S.seq = msg.seq; S.mt = msg.mt; S.running = msg.running; S.reason = msg.reason; S.detail = msg.detail; S.speed = msg.speed;
  if (msg.frameT) { S.frameT = msg.frameT; S.lines = msg.lines; S.screenLine = msg.screenLine; }
  if (msg.watches) S.watches = msg.watches;
  if (msg.journal) S.journal = normJournal(msg.journal);
  if (msg.tape) S.tape = msg.tape;
  emit('frame', msg);
}

// ---------- анализ кода/данных ----------
let anaTimer = null, anaBusy = false, anaAgain = null;
export function scheduleAnalysis(map = S.map) {
  if (anaTimer) return;
  anaTimer = setTimeout(() => { anaTimer = null; requestAnalysis(map).catch(e => console.error(e)); }, 50);
}
export async function requestAnalysis(map = S.map) {
  if (anaBusy) { anaAgain = map; return S.analysis; }
  anaBusy = true;
  try {
    const r = await send('analyze', { map });
    const res = { map, code: r.code, bytes: r.bytes, data: r.data, rw: r.rw, funcs: r.funcs, xrTo: r.xrTo, xrFrom: r.xrFrom, hits: r.hits, heat: r.heat, cd: r.cd || null, cdVersion: r.cdVersion, totalTs: r.totalTs, version: S.version, key: map.join(',') };
    res.xrToMap = buildXrMap(res.xrTo);
    res.xrFromMap = buildXrMap(res.xrFrom);
    res.autoLabels = buildAutoLabels(res);
    for (let w = 0; w < 4; w++) { S.pageCode[map[w]] = r.code.slice(w * 2048, (w + 1) * 2048); S.pageData[map[w]] = r.data.slice(w * 2048, (w + 1) * 2048); }
    if (map.join() === S.map.join()) { S.analysis = res; S.autoLabels = res.autoLabels; }
    emit('analysis', res);
    return res;
  } finally { anaBusy = false; if (anaAgain) { const m = anaAgain; anaAgain = null; requestAnalysis(m).catch(() => {}); } }
}
export function buildXrMap(arr) {
  const m = new Map();
  for (let i = 0; i < arr.length;) { const k = arr[i], n = arr[i + 1]; m.set(k, arr.slice(i + 2, i + 2 + n)); i += 2 + n; }
  return m;
}
// автометки — целям call/jp/jr без имени. «Уже есть имя» — только данное не автоматически: метка пользователя, имя функции,
// символ; автометка прежнего анализа именем не считается — иначе при каждом следующем анализе все метки отбрасывались
// («уже есть»), а через анализ появлялись снова
export function buildAutoLabels(res) {
  const m = new Map();
  for (const [tp, list] of res.xrToMap) {
    if (namedPhys(tp)) continue;
    let kind = 0;
    for (let i = 1; i < list.length; i += 2) { if (list[i] === 1) { kind = 1; break; } if (list[i] === 2 || list[i] === 3) kind = 3; }
    if (kind) m.set(tp, `${kind === 1 ? 'sub' : 'loc'}_${(tp & (PAGE - 1)).toString(16).padStart(4, '0')}${(tp >> PAGE_SHIFT) < S.romBase ? '_' + (tp >> PAGE_SHIFT) : ''}`);
  }
  return m;
}

// ---------- адреса и метки ----------
export const pageName = p => { if (p >= S.romBase) { const t = S.profile && S.profile.hasTrdos ? S.romBase + (S.profile.romCount || 2) : -1; return t === p ? 'TR-DOS' : 'ROM' + (p - S.romBase); } return 'bank ' + p; };
export const pageShort = p => p >= S.romBase ? (S.profile && S.profile.hasTrdos && p === S.romBase + (S.profile.romCount || 2) ? 'T' : 'R' + (p - S.romBase)) : String(p);
export const physName = p => pageShort(p >> PAGE_SHIFT) + ':' + hex(p & (PAGE - 1));
// «типовое» окно страницы: где она обычно отображена (ROM→$0000, банк 5→$4000, банк 2→$8000, остальные→$C000)
export function logicalAddr(page, off, map = null) {
  let w = map ? map.indexOf(page) : -1;
  if (w < 0) w = page >= S.romBase ? 0 : page === 5 ? 1 : page === 2 ? 2 : 3;
  return (w << PAGE_SHIFT) | (off & (PAGE - 1));
}
// имя, данное адресу не автоматически: метка пользователя → функция ИИ → символы (sjasmplus/ПЗУ/sysvars); null — такого нет
export function namedPhys(phys) {
  const u = P.ann.labels.get(phys);
  if (u) return u;
  const fn = P.ann.fnName(phys);
  if (fn) return fn;
  return S.symbols.label(phys >> PAGE_SHIFT, logicalAddr(phys >> PAGE_SHIFT, phys & (PAGE - 1))) || null;
}
// цепочка меток: пользовательская → функция ИИ → символы (sjasmplus/ПЗУ/sysvars) → авто
export function labelPhys(phys) { return namedPhys(phys) || S.autoLabels.get(phys) || null; }
export function label(page, addr, map = null) {
  const phys = physOf(page, addr);
  const u = P.ann.labels.get(phys);
  if (u) return u;
  const fn = P.ann.fnName(phys);
  if (fn) return fn;
  const s = S.symbols.label(page, map ? logicalAddr(page, addr, map) : addr);
  if (s) return s;
  return S.autoLabels.get(phys) || null;
}
export const labelFor = map => addr => label(map[addr >> PAGE_SHIFT], addr, map);
export function decodeAt(addr, map = S.map) {
  const page = map[addr >> PAGE_SHIFT];
  return decode(addr, a => S.memAt(page, a));
}
export function textAt(addr, map = S.map) { return disText(decodeAt(addr, map), { label: labelFor(map), hexStyle: settings.hexStyle }); }
export function fmtTokens(d, map = S.map) { return format(d, { label: labelFor(map), hexStyle: settings.hexStyle }); }
// страница по префиксу адреса: «2» → страница 2, «R»/«R0»/«ROM» → слот ПЗУ, «T»/«TR-DOS» → ПЗУ TR-DOS (нет его — ПЗУ 0)
export const pageFromPrefix = p => {
  if (/^r/i.test(p)) return S.romBase + (+p.replace(/\D/g, '') || 0);
  if (/^t/i.test(p)) return S.profile && S.profile.hasTrdos ? S.romBase + (S.profile.romCount || 2) : S.romBase;
  return +p;
};
// метка/адрес из выражения: «$8000», «2:$8000», «R0:$0d6b», «T:3d2f», имя метки проекта, символа или процедуры ПЗУ (CLS)
export function resolveAddr(q, map = S.map) {
  const r = resolveAddrOf(q, map);
  if (r) return r;
  const en = latinKeys(q);                                                    // набрано в русской раскладке («К0:3Ф42») — ищем как в английской
  return en ? resolveAddrOf(en, map) : null;
}
function resolveAddrOf(q, map) {
  const { prefix, rest } = splitAddr(q);
  if (!rest) return null;
  let page = prefix === null ? null : pageFromPrefix(prefix);
  let addr = null;
  const s = S.symbols.resolve(rest);
  if (s) { addr = s.value; page = page ?? (s.pages && s.pages.length === 1 ? s.pages[0] : s.value < 0x4000 ? map[0] : s.value < 0x8000 ? 5 : map[s.value >> PAGE_SHIFT]); }
  for (const [phys, name] of P.ann.labels) if (name.toLowerCase() === rest.toLowerCase()) { addr = logicalAddr(phys >> PAGE_SHIFT, phys & (PAGE - 1)); page = phys >> PAGE_SHIFT; break; }
  const rom = addr === null ? S.symbols.romFind(rest) : null;   // имя процедуры ПЗУ: CLS, KEY-SCAN, PRINT-A…
  if (rom) { addr = rom.addr; page = rom.page; }
  if (addr === null && /^\$?[0-9a-f]{1,4}$/i.test(rest)) addr = parseInt(rest.replace(/^\$/, ''), 16);
  if (addr === null) { try { addr = evaluate(rest, { pc: 0, get: n => { const r = resolveAddr(n, map); if (r) return r.addr; throw new Error(T('неизвестно: ') + n); } }); } catch { addr = null; } }
  if (addr === null) return null;
  addr &= 0xFFFF;
  if (page === null) page = addr < 0x4000 ? map[0] : map[addr >> PAGE_SHIFT];
  return { page, addr };
}

// ---------- аннотации проекта ----------
export const P = {
  ann: new Annotations(),
  path: null,                 // путь файла проекта на сервере (относительно корня) или null
  name: '',                   // имя проекта в хранилище браузера, когда файла на сервере нет: имя снимка или «вид:имя» ленты, диска, бинарника
  local: true,                // нет файла на сервере → храним в localStorage
  state: 'saved',             // saved | saving | dirty | error
  exists: null,               // файл проекта на сервере существует (null — неизвестно / локальное хранение)
  _timer: null,
  edits: 0,                   // счётчик правок: ответ загрузки, пришедший после правки, устарел
  loading: null,              // идущее чтение проекта — тот, кто решает по аннотациям (план разбора ИИ), ждёт его
  adopted: false,             // взяли «общую кучу» — запись, куда до v1.17 складывались все программы без снимка
  key() { return 'zxdbg.project.' + (this.path || this.name); },
  // открыть проект программы: файл на сервере (рядом со снимком, лентой или диском) либо запись в хранилище браузера по имени
  open(snapPath, snapName) {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; this.save(); }     // отложенное сохранение прежнего проекта — донести, а не бросить
    this.path = snapPath ? snapPath + '.zxdbg.json' : null;
    this.name = snapName || '';
    this.local = !this.path;
    this.ann = new Annotations();
    this.state = 'saved'; this.exists = null; this.adopted = false;
    this.loading = null;
    emit('ann', 0);
  },
  async loadRemote() {
    const path = this.path, edits0 = this.edits;
    // за время запроса мог смениться проект — такой ответ не применяем; правку, сделанную за время чтения, не теряем:
    // загруженный проект подмешивается к правкам, а не отбрасывает их (и не отбрасывается сам)
    const gone = () => this.path !== path;
    if (!path) return this.loadLocal();
    try {
      const r = await fetch(fpath(path), { cache: 'no-store' });
      if (gone()) return false;
      if (r.ok) {
        const a = Annotations.parse(await r.text()), edited = this.edits !== edits0;
        this.local = false; this.exists = true;
        if (edited) this.ann.merge(a, { overwrite: false }); else this.ann = a;
        this.push(); emit('ann', this.ann.rev); emit('ann-loaded'); emit('ann-state');
        if (edited) this.markDirty();
        return true;
      }
      if (r.status === 404) {                 // проекта на сервере ещё нет: новый проект, храним на сервере
        this.local = false; this.exists = false; emit('ann-state');
        const fromLocal = this.loadLocal();   // могла остаться копия в браузере с запуска без сервера
        if (fromLocal) this.markDirty();      // → переносим на сервер
        return fromLocal;
      }
    } catch { /* сервер недоступен (открыто с диска) — храним в браузере */ }
    this.local = true;
    return this.loadLocal();
  },
  loadLocal() {
    try {
      let t = localStorage.getItem(this.key());
      // до v1.17 всё загруженное без снимка (лента, диск, бинарник) складывалось в одну запись и после перезагрузки не возвращалось:
      // отдаём её первой программе, получившей свой проект
      if (t === null && this.name && !this.path && this.name !== S.snapName) { t = localStorage.getItem('zxdbg.project.'); if (t) this.adopted = true; }
      if (t) { this.ann = Annotations.parse(t); this.push(); emit('ann', this.ann.rev); if (this.adopted) this.markDirty(); return true; }
    } catch { /* повреждено — начинаем с чистого листа */ }
    return false;
  },
  markDirty() {
    this.edits++;
    this.state = 'dirty';
    emit('ann-state');
    if (this._timer) return;
    this._timer = setTimeout(() => { this._timer = null; this.save(); }, 700);
  },
  async save() {
    const text = this.ann.toJSON(), key = this.key(), path = this.path;      // проект могли сменить, пока шло сохранение
    if (this.local) return this.store(key, text);
    this.state = 'saving'; emit('ann-state');
    try {
      const r = await fetch('/api/annotations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, text }), keepalive: true });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
      if (this.path === path) { this.state = 'saved'; this.exists = true; emit('ann-state'); }
      return true;
    } catch (e) {
      if (this.path === path) { this.state = 'error'; emit('ann-state'); toast(T('проект не сохранён: ') + e.message + T(' (храню локально)'), 'err'); }
      try { localStorage.setItem(key, text); } catch { /* квота */ }
      return false;
    }
  },
  // в хранилище браузера; квота (крупные проекты с результатами ИИ) — не молча: сказать, как получить место
  store(key, text) {
    try { localStorage.setItem(key, text); }
    catch (e) {
      this.state = 'error'; emit('ann-state');
      toast(T('проект не сохранён: хранилище браузера переполнено. Откройте файл программы из окна «Файлы и носители» — проект будет храниться рядом с ним, на сервере'), 'err');
      return false;
    }
    if (this.adopted) { this.adopted = false; try { localStorage.removeItem('zxdbg.project.'); } catch { /* пусть остаётся */ } }   // «общая куча» переехала в свой проект
    this.state = 'saved'; emit('ann-state'); return true;
  },
// отправить аннотации в worker (метки → символы; остальное — для листинга/экспорта/анализа)
  push() {
    const A = this.ann;
    send('ann', { labels: [...A.labels].map(([phys, name]) => ({ phys, name })), comments: [...A.comments], code: [...A.code], data: [...A.data],
      functions: [...A.functions].map(([phys, f]) => ({ phys, ...f })), vars: [...A.vars].map(([phys, v]) => ({ phys, ...v })) }).catch(() => {});
  },
};
export function annChanged() { P.push(); P.markDirty(); scheduleAnalysis(); }
// импорт меток (EQU/sym/SLD/skool) в аннотации
export function importLabels(list, romBase = S.romBase) {
  let n = 0;
  for (const l of list) {
    if (!(l.value >= 0) || l.value > 0xFFFF) continue;                 // имена без значения (EQU от другого имени) — пропускаем
    const off = l.value & (PAGE - 1);
    const pages = l.pages && l.pages.length ? l.pages : l.value < 0x4000 ? [romBase] : l.value < 0x8000 ? [5] : [S.map[l.value >> PAGE_SHIFT]];
    for (const p of pages) { try { P.ann.setLabel((p << PAGE_SHIFT) | off, l.name); n++; } catch { /* негодное имя */ } }
  }
  annChanged();
  return n;
}

// ---------- всплывающие элементы ----------
let tipTimer = null, menuEl = null;
export function showTip(html, x, y) {
  const t = $('#tooltip');
  t.innerHTML = html;
  t.classList.remove('hidden');
  const r = t.getBoundingClientRect();
  let px = x + 14, py = y + 18;
  if (px + r.width > innerWidth - 8) px = x - r.width - 10;
  if (py + r.height > innerHeight - 8) py = y - r.height - 10;
  t.style.left = Math.max(4, px) + 'px'; t.style.top = Math.max(4, py) + 'px';
}
export function hideTip() { $('#tooltip').classList.add('hidden'); }
export function tipLater(fn, delay = 220) { clearTimeout(tipTimer); tipTimer = setTimeout(() => { tipTimer = null; fn(); }, delay); }
export function cancelTip() { clearTimeout(tipTimer); tipTimer = null; hideTip(); }

export function showMenu(items, x, y, opts = {}) {
  hideMenu();
  const m = h('div.menu');
  for (const it of items) {
    if (!it) continue;
    if (it.sep) { m.append(h('div.sep')); continue; }
    if (it.hd) { m.append(h('div.hd', { text: it.hd })); continue; }
    if (it.sugg) { m.append(h('div.sugg', { on: { mousedown: ev => { ev.preventDefault(); it.on && it.on(); } } }, h('span', { text: it.sugg }), h('span', { text: it.sub || '' }))); continue; }
    const d = h('div.it' + (it.danger ? ' danger' : '') + (it.sel ? ' sel' : ''), { on: { click: ev => { hideMenu(); it.on && it.on(ev); } } },
      it.check !== undefined ? h('input', { type: 'checkbox', checked: it.check, disabled: true }) : null,
      it.sw ? h('span.sw', { style: { background: it.sw } }) : null,
      it.icon ? h('span.mi', { html: icon(it.icon, 14) }) : null,
      h('span', { text: it.label }), it.key ? h('span.k', { text: it.key }) : null);
    m.append(d);
  }
  document.body.append(m);
  m.addEventListener('contextmenu', ev => ev.preventDefault());       // правый клик по открытому меню — без системного
  menuEl = m;
  m.style.left = '0px'; m.style.top = '0px';
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 8)) + 'px';
  m.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 8)) + 'px';
  return m;
}
export function hideMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
document.addEventListener('pointerdown', e => { if (menuEl && !menuEl.contains(e.target)) hideMenu(); }, true);
document.addEventListener('pointermove', () => hideTip(), { passive: true });
addEventListener('blur', hideMenu);

// вставленная лента: на свежей машине она уже грузится (LOAD "" набран); иначе — как запустить, кнопкой в окне носителей,
// или почему нельзя (нет ПЗУ BASIC)
export function tapeToast(r, name) {
  if (r.tapeInfo) S.tapeInfo = r.tapeInfo;
  toast(T("лента: {0}, блоков {1}", (name), (r.tapeInfo ? r.tapeInfo.blocks.length : '?')) + ' · ' + (r.auto ? T('LOAD "" — грузится на максимальной скорости') : (r.tape && r.tape.loadWhy) || T('запуск — кнопка «LOAD ""»')));
}
// вставленный диск: файлы посчитаны; как его запустить — кнопкой в окне диска, или почему нельзя (нет контроллера/ПЗУ)
export function diskToast(r, name) {
  const d = r.disk;
  toast(T("диск: {0}, файлов {1}", (name), (d.files.length)) + ' · ' + (d.bootWhy || T('запуск — кнопка «Загрузиться с дискеты»')));
}

export function toast(text, kind = '', ms = 0) {
  const t = h('div.toast' + (kind ? ' ' + kind : ''), { text });
  $('#toasts').append(t);
  setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, ms || (kind === 'err' ? 6000 : 3200));   // ms — для тостов с кнопкой
  return t;
}
export function modal(title, build, wide = false) {
  const box = $('#modal-box');
  box.innerHTML = '';
  box.classList.toggle('wide', !!wide);
  box.append(h('h3', { text: title }));
  let onClose = null;
  delete box.dataset.lock;
  const api = {
    close: () => { delete box.dataset.lock; $('#modal').classList.add('hidden'); if (onClose) onClose(); },
    onClose: fn => { onClose = fn; },
    lock: on => { if (on) box.dataset.lock = '1'; else delete box.dataset.lock; },   // пока идёт работа Esc и щелчок по фону окно не закрывают (закрывает сам владелец)
  };
  build(box, api);
  $('#modal').classList.remove('hidden');
  $('#modal').onclick = e => { if (e.target.id === 'modal' && box.dataset.lock !== '1') api.close(); };
  return api;
}
export function closeModal() { if ($('#modal-box').dataset.lock === '1') return; $('#modal').classList.add('hidden'); }
export function prompt2(title, initial, onOk, placeholder = '') {
  return modal(title, (box, api) => {
    const inp = h('input', { type: 'text', value: initial || '', placeholder, style: { width: '100%' }, spellcheck: 'false' });
    box.append(inp);
    box.append(h('div.btns', {}, h('button', { text: T('Отмена'), on: { click: () => api.close() } }), h('button.pri', { text: 'OK', on: { click: () => { api.close(); onOk(inp.value); } } })));
    inp.onkeydown = e => { if (e.key === 'Enter') { api.close(); onOk(inp.value); } if (e.key === 'Escape') api.close(); };
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
  });
}

// ---------- загрузка ----------
export const fpath = p => '/files/' + p.split('/').map(encodeURIComponent).join('/');
async function fetchBin(url) { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.arrayBuffer(); }
async function fetchText(url) { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.text(); }
export let config = {};
export async function loadConfig() { try { config = await (await fetch('/api/config')).json(); } catch { config = { roms: {} }; } return config; }

export async function loadRomSet(cfg) {
  const roms = {};
  await Promise.all(Object.entries((cfg && cfg.roms) || {}).map(async ([id, url]) => { try { roms[id] = await fetchBin(url); } catch { /* нет файла */ } }));
  return roms;
}
// загрузить снапшот: data (ArrayBuffer) или path (относительно корня сервера); sym/lst — текст или путь
export async function loadSnapshot({ name, data = null, path = null, sym = null, lst = null, symPath = null, lstPath = null, model = null }) {
  const [s, l] = await Promise.all([
    sym !== null ? sym : symPath ? fetchText(fpath(symPath)).catch(() => null) : null,
    lst !== null ? lst : lstPath ? fetchText(fpath(lstPath)).catch(() => null) : null,
  ]);
  const d = data || await fetchBin(fpath(path));
  const r = await send('load', { name, data: d, sym: s, lst: l, model }, true);                 // model — выбор мастера: 'auto' или id
  // память и регистры приходят следующим сообщением (state) — ждём его: листинг сопоставляется с памятью
  await Promise.race([new Promise(res => { const off = on('state', () => { off(); res(); }); }), sleep(2000)]);
  await afterLoad(name, path, r, s, l);
  return r;
}
async function afterLoad(name, path, r, s, l) {
  return applyLoaded(name, path, r, s, l);
}
// состояние UI после загрузки снимка: память и регистры уже в S (сообщение state пришло раньше) — символы, проект, событие load.
// То же — при восстановлении сеанса после перезагрузки страницы (тогда снимок не грузится, quiet — без тоста «загружен»)
export async function applyLoaded(name, path, r, s, l, opts = {}) {
  S.snapName = name; S.snapPath = path; S.srcSym = s || null; S.srcLst = l || null; S.autoLabels = new Map(); S.analysis = null; S.lastStopPc = -1;
  S.journal = null;
  if (s) S.symbols.loadSym(s); else { S.symbols.list = S.symbols.list.filter(x => x.sys); S.symbols.reindex(); }
  if (l) { try { S.symbols.loadLst(l, S.memFlat(), S.ramPages); } catch (e) { console.warn(e); } } else { S.symbols.lst = []; S.symbols.haveLst = false; }
  if (r.switched && r.profile) toast(T("модель машины: {0}", (r.profile.name)));
  P.open(path, name);
  // проект — до всего остального и обязательно дожидаясь: по нему листинг рисует метки, а разбор ИИ решает, что уже разобрано.
  // Без ожидания мастер начинал шаг ИИ на пустом проекте и заново разбирал сохранённое, а правка за время запроса
  // отбрасывала загруженный проект целиком
  P.loading = P.loadRemote();
  await P.loading;
  P.push();
  $('#drop-file')?.classList.add('hidden');
  emit('load', { name, path, ...r });
  if (!opts.quiet) toast(T("загружен {0}: PC={1}{2}{3}", (name), (hex(r.pc)), (r.symCount > 69 ? T(", меток: {0}", (r.symCount - 69)) : ''), (r.lstLines ? T(", строк листинга: {0}", (r.lstLines)) : '')));
  return r;
}
// автоматические «соседи»: demo.sna → demo.sym / demo.lst; для имя_часть.sna — общие имя.sym / имя.lst
export function siblingCandidates(path) {
  if (!path) return [];
  const base = path.replace(/\.[^.]+$/, ''), dir = base.slice(0, base.lastIndexOf('/') + 1), stem = base.slice(dir.length);
  const out = [];
  const add = b => { out.push({ symPath: b + '.sym', lstPath: b + '.lst' }); };
  add(base);
  if (stem.includes('_')) add(dir + stem.slice(0, stem.indexOf('_')));
  return out;
}
// ---------- открытие файлов ----------
// элемент выбора: { name, kind, buf | text, url, path }. Путь один для перетаскивания, «Открыть…» и дерева файлов:
// для снимка, носителя, ПЗУ и бинарника сначала спрашивает мастер (js/ui/wizard.js), остальное открывает сразу
export const itemText = async it => it.text !== undefined ? it.text : it.buf ? new TextDecoder().decode(it.buf) : fetchText(it.url);
export const itemBuf = async it => it.buf || fetchBin(it.url);
const kindOfItem = (name, buf) => { try { return detectFormat(name, new Uint8Array(buf)) || 'unknown'; } catch { return 'unknown'; } };

// шаги открытия — их же по порядку исполняет мастер; quiet — без тостов и без открытия окон носителей (мастер показывает ход сам)
export async function insertTapeFile(it, o = {}) {
  const data = await itemBuf(it);
  S.mediaSrc.tape = { name: it.name, data, path: it.path || null };              // для восстановления сеанса: лента вставится той же; path — куда класть проект
  const r = await send('load', { name: it.name, data, tapeLoad: o.load, tapeLoaded: o.tapeLoaded }, true);
  if (r.tape) { S.tape = r.tape; S.tapeInfo = r.tapeInfo; }
  if (!o.quiet) { tapeToast(r, it.name); emit('media-inserted', { tab: 'tape' }); }
  return r;
}
export async function insertDiskFile(it, o = {}) {
  S.mediaSrc.disk = { name: it.name, path: it.path || null };
  const r = await send('load', { name: it.name, data: await itemBuf(it), boot: o.boot === true, kind: o.kind }, true);
  if (r.disk) S.disk = r.disk;
  if (!o.quiet) { diskToast(r, it.name); emit('media-inserted', { tab: 'disk' }); }
  return r;
}
export async function loadRomFile(it, o = {}) {
  const u8 = new Uint8Array(await itemBuf(it)), slot = o.slot || romIdFor(it.name, u8);
  await send('rom', { id: slot, data: u8 });
  S.models = (await send('machine', { model: 'list' })).models || S.models;       // доступность ПЗУ по моделям изменилась
  if (o.reset) await send('reset');
  if (!o.quiet) toast(T("ПЗУ: {0} → {1}", (it.name), (slot)));
  return slot;
}
// дождаться состояния, где cond() истинно (сообщения state приходят при остановке и раз в 250 мс на ходу)
export function waitState(cond, timeoutMs = 15000) {
  return new Promise(res => {
    if (cond()) return res(true);
    const t0 = performance.now(), off = on('state', check);
    function check() {
      if (cond() || performance.now() - t0 > timeoutMs) { off(); clearInterval(iv); res(cond()); }
    }
    const iv = setInterval(check, 100);
  });
}

// сырой бинарник в память по адресу/банку («$8000», «2:$c000», метка); code — отметить байты как код в проекте.
// Пишем порциями по 4 КБ, при переходе границы банка — в следующий банк
export async function loadBinAt(name, u8, v, { code = false, quiet = false } = {}) {
  const r = resolveAddr(v);
  if (!r) { toast(T('не понял адрес'), 'err'); return null; }
  const page = r.page !== null && r.page < S.ramPages ? r.page : S.map[3];
  let off = r.addr & (PAGE - 1), pos = 0, pg = page;
  const jobs = [], marks = [];
  while (pos < u8.length) {
    const n = Math.min(4096, u8.length - pos, PAGE - off);
    jobs.push(send('poke', { page: pg, addr: off, bytes: Array.from(u8.subarray(pos, pos + n)) }));
    for (let j = 0; code && j < n; j++) marks.push((pg << PAGE_SHIFT) | ((off + j) & (PAGE - 1)));
    pos += n; off = 0; pg = pg + 1 < S.ramPages ? pg + 1 : pg;
  }
  await Promise.all(jobs);
  await send('loaded', { kind: 'bin', name, page, addr: r.addr });       // ядро узнаёт, что в памяти что-то есть, и точку старта
  followProject(); if (P.loading) await P.loading;                       // проект — свой у бинарника (см. followProject): пометки кода идут уже в него
  if (marks.length) { for (const phys of marks) { P.ann.data.delete(phys); P.ann.code.add(phys); } annChanged(); }
  await refreshState();
  if (!quiet) toast(T("{0}: {1} байт → {2}:${3}", (name), (u8.length), (pageShort(page)), ((r.addr & (PAGE - 1)).toString(16).padStart(4, '0'))));
  return { page, addr: r.addr };
}
// проект — у программы. Снимок открывает свой сам (applyLoaded); лента (LOAD "" перезапускает машину), загрузка с дискеты
// и бинарник на пустой машине — новая программа в памяти, у неё свой проект: файл рядом с носителем на сервере или запись
// в хранилище браузера. Файл с дискеты и бинарник поверх уже загруженной программы её проект не меняют.
let projOwner = null, prevLoaded = null, seenLand = -1;      // чей проект открыт; что было в памяти на предыдущем состоянии (null — ничего); landRev в момент последнего решения
export function followProject() {
  const L = S.loadedInfo, cur = L && L.name ? L.kind + ':' + L.name : null;
  const fresh = prevLoaded === null;
  prevLoaded = cur;
  if (!cur) { if (projOwner !== null) { P.open(null, ''); projOwner = null; } return; }   // новый сеанс: память пуста — проект прежней программы закрыт
  // тот же образ, но загрузка с дискеты дошла до кода, а открыт проект другой программы (после возврата сеанса, где файл с этого образа
  // лёг поверх снимка) — теперь в памяти программа дискеты: её проект
  const reboot = cur === projOwner && P.name !== cur && L.kind === 'disk' && !!S.entry && S.entry.why === 'boot' && S.landRev !== seenLand;
  seenLand = S.landRev;
  if (cur === projOwner && !reboot) return;
  const over = (L.kind === 'disk' && S.entry && S.entry.why === 'file') || L.kind === 'bin';     // ложится в память поверх программы
  if (L.kind !== 'snap' && !(over && !fresh)) {
    const m = L.kind === 'tape' ? S.mediaSrc.tape : L.kind === 'disk' ? S.mediaSrc.disk : null;
    P.open(m && m.path ? m.path : null, L.kind + ':' + L.name);
    P.loading = P.loadRemote();
  }
  projOwner = cur;
}
// восстановление сеанса: проект уже открыт тот, что был, — очередное состояние не должно переключать его само
export function ownProject() { prevLoaded = projOwner = S.loadedInfo && S.loadedInfo.name ? S.loadedInfo.kind + ':' + S.loadedInfo.name : null; seenLand = S.landRev; }
export function loadBinToMem(name, u8) {
  prompt2(T("Загрузить «{0}» ({1} байт) в память по адресу", (name), (u8.length)), '$' + S.pc.toString(16), v => loadBinAt(name, u8, v), T('$8000, 2:$c000, имя метки'));
}

// один файл без мастера — как открывали всегда
export async function applyFile(it, opts = {}) {
  const k = it.kind;
  if (k === 'tap' || k === 'tzx' || k === 'pzx') return insertTapeFile(it);
  if (k === 'trd' || k === 'scl') return insertDiskFile(it);
  if (k === 'rom') return loadRomFile(it);
  if (k === 'sym' || k === 'lst') {
    const t = await itemText(it);
    if (k === 'sym') { await send('sym', { text: t }); S.symbols.loadSym(t); toast(T('метки загружены')); }
    else { await send('lst', { text: t }); S.symbols.loadLst(t, S.memFlat(), S.ramPages); toast(T('листинг загружен')); }
    emit('symbols'); scheduleAnalysis();
    return;
  }
  if (k === 'map' || k === 'zxdbg' || k === 'skool' || k === 'ctl' || k === 'ref' || k === 'sld') return emit('ann-file', { name: it.name, kind: k, ...(it.text !== undefined ? { text: it.text } : { buf: await itemBuf(it) }) });
  if (k === 'pok') return emit('pok-file', { name: it.name, buf: await itemBuf(it) });
  if ((k === 'bin' || k === 'unknown') && opts.loadBin !== false) return loadBinToMem(it.name, new Uint8Array(await itemBuf(it)));
  toast(T('не знаю, что делать с {0}', (it.name)));
}
export async function openItems(items, opts = {}) {
  try {
    if (!items.length) return;
    const main = pickWizardItem(items), rest = items.filter(x => x !== main);
    if (main && wizardWanted(main.kind, settings, opts.wizard)) {
      const { openWizard } = await import('./wizard.js');
      const plan = await openWizard(main, { companions: rest });
      if (!plan) return;                                    // отменили — ничего не тронуто
      await plan.run();
      for (const x of rest) if (!plan.used.has(x)) await applyFile(x, opts);
    } else if (main && main.kind !== 'rom' && main.kind !== 'bin' && main.kind !== 'unknown') {
      // снимок, лента или диск без мастера: снимок — с попутными .sym/.lst, остальное — как раньше
      if (fileGroup(main.kind) === 'snapshot') {
        const symF = rest.find(x => x.kind === 'sym'), lstF = rest.find(x => x.kind === 'lst');
        await loadSnapshot({ name: main.name, data: await itemBuf(main), path: main.path, sym: symF ? await itemText(symF).catch(() => null) : null, lst: lstF ? await itemText(lstF).catch(() => null) : null });
        for (const x of rest) if (x !== symF && x !== lstF) await applyFile(x, opts);
      } else {
        for (const x of items) await applyFile(x, opts);
      }
    } else {
      for (const x of items) await applyFile(x, opts);
    }
    S.version++; scheduleAnalysis();
  } catch (e) { toast(T('ошибка загрузки: ') + e.message, 'err'); console.error(e); }
}
// любые файлы (перетаскивание, «Открыть…»): читаются целиком, тип — по содержимому и расширению
export async function loadFiles(files, opts = {}) {
  const rd = f => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error(T('не читается ') + f.name)); fr.readAsArrayBuffer(f); });
  try {
    const items = [];
    for (const f of files) { const buf = await rd(f); items.push({ name: f.name, buf, kind: kindOfItem(f.name, buf) }); }
    return await openItems(items, opts);
  } catch (e) { toast(T('ошибка загрузки: ') + e.message, 'err'); console.error(e); }
}
// ---------- сохранение ----------
export function download(name, data, type = 'application/octet-stream') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
}
// .sna хранит 128K памяти: у машин с большим ОЗУ (Pentagon 512/1024, Scorpion) старшие банки в файл не попадут — предлагаем .z80
export async function saveSna() {
  const pages = S.profile ? S.profile.ramPages : 8;
  if (pages > 8) {
    const what = await new Promise(res => modal(T('.sna хранит только 128K памяти'), (box, api) => {
      box.append(h('p', { text: T('У машины {0} {1} ОЗУ ({2}K). В .sna попадут только банки 0–7, остальные будут потеряны.', (pages), (pages % 10 >= 2 && pages % 10 <= 4 && (pages % 100 < 12 || pages % 100 > 14) ? T('банка') : T('банков')), (S.profile.ramKb)) }));
      box.append(h('div.btns', {},
        h('button.pri', { text: T('Сохранить .z80 (все банки)'), on: { click: () => { api.close(); res('z80'); } } }),
        h('button', { text: T('Всё равно .sna'), on: { click: () => { api.close(); res('sna'); } } }),
        h('button', { text: T('Отмена'), on: { click: () => { api.close(); res(null); } } })));
    }));
    if (!what) return;
    if (what === 'z80') return saveZ80(true);
  }
  const r = await send('save', {}, true);
  download((S.snapName || 'snapshot').replace(/\.(sna|z80|szx)$/i, '') + '.dbg.sna', r.data);
  toast(T('SNA сохранён'));
}
export async function saveZ80(full = false) {
  const r = await send('savez80', { full }, true);
  download((S.snapName || 'snapshot').replace(/\.(sna|z80|szx)$/i, '') + '.dbg.z80', r.data);
  toast(T('.z80 сохранён') + (full ? T(' (все банки)') : ''));
}

// ---------- аудио ----------
let audioCtx = null, audioGain = null, audioQueue = [], audioScheduled = 0;
export function ensureAudio() {
  if (!settings.sound) return;
  if (!audioCtx) { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); audioGain = audioCtx.createGain(); audioGain.gain.value = settings.volume * 0.5; audioGain.connect(audioCtx.destination); }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}
export function setVolume(v) { settings.volume = v; if (audioGain) audioGain.gain.value = v * 0.5; }
export function pushAudio(buf) {
  if (!settings.sound || !audioCtx) return;
  audioQueue.push(new Float32Array(buf));
  if (audioQueue.length > 8) audioQueue.splice(0, audioQueue.length - 8);
  while (audioQueue.length) {
    const src = audioCtx.createBufferSource();
    const b = audioCtx.createBuffer(1, audioQueue[0].length, SR);
    b.copyToChannel(audioQueue.shift(), 0);
    src.buffer = b; src.connect(audioGain);
    const now = audioCtx.currentTime;
    if (audioScheduled < now) audioScheduled = now + 0.03;
    src.start(audioScheduled);
    audioScheduled += b.duration;
    if (audioScheduled - now > 0.25) break;
  }
}

// ---------- запуск ----------
// состояние по требованию: сами страницы ПЗУ и их метки, регистры, ОЗУ. После init ядро само его не присылает —
// состояние приходит с загрузкой снимка, запуском, остановом; без снимка в дизасемблере оставались нули вместо ПЗУ
export async function refreshState() { applyState(await send('state', { all: true })); }
export async function boot() {
  worker = new Worker(new URL('../worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = e => handleMsg(e.data);
  worker.onerror = e => {
    console.error(e); toast(T('ошибка worker: ') + e.message, 'err');
    // все ожидающие ответы запросы — с ошибкой, иначе интерфейс висит на обещаниях, которые никогда не исполнятся
    for (const p of pending.values()) p.reject(new Error(T('worker остановлен: ') + e.message));
    pending.clear();
  };
  applySettings();
  const cfg = await loadConfig();
  const roms = await loadRomSet(cfg);
  const r = await send('init', { roms, profile: settings.profileId || 's128', autoModel: !settings.profileId, lang: getLang() });   // без сохранённой модели её выбирает снимок
  if (r.profile) { S.profile = r.profile; S.romBase = r.profile.romBase; S.ramPages = r.profile.ramPages; S.frameT = r.profile.frameT; S.lines = r.profile.lines; S.screenLine = r.profile.screenLine; }
  S.models = (await send('machine', { model: 'list' }).catch(() => ({ models: [] }))).models;
  return { cfg, roms };
}
export { decode, format, disText, PAGE, PAGE_SHIFT, W, H };
window.zxdbg = S; window.zxdbgP = P;
window.zxdbgSend = send;
