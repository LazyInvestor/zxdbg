// Сеанс между перезагрузками страницы. Настройки и раскладка окон живут в localStorage, а машина — в worker — с каждой
// перезагрузкой начиналась заново: открытая программа пропадала, и было не понять, загружено ли что-нибудь.
// Теперь после каждой остановки (и каждые полторы секунды на ходу) состояние машины — память, регистры, «что загружено»,
// точка старта — складывается в IndexedDB вместе с брейкпоинтами, символами снимка и байтами ленты/диска; при следующем
// открытии страницы сеанс возвращается, и дизасемблер встаёт на точку старта. Хранилище недоступно (приватный режим,
// квота) — просто ничего не запоминается. Отключается настройкой «Восстанавливать сеанс»; «Новый сеанс» чистит память.
import { T } from '../i18n.js';
import { S, P, send, toast, settings, applyLoaded, insertTapeFile, insertDiskFile, refreshState, emit, annChanged, pageShort, hex, PAGE, PAGE_SHIFT, followProject, ownProject } from './core.js';

const DB_NAME = 'zxdbg', STORE = 'session', KEY = 'last';
let dbp = null;
function db() {
  if (dbp === null) {
    dbp = new Promise(res => {
      try {
        if (!settings.resume || typeof indexedDB === 'undefined') return res(null);
        const rq = indexedDB.open(DB_NAME, 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore(STORE);
        rq.onsuccess = () => res(rq.result);
        rq.onerror = rq.onblocked = () => res(null);
      } catch { res(null); }
    });
  }
  return dbp;
}
async function idb(op, ...args) {
  const d = await db();
  if (!d) return null;
  try {
    return await new Promise((res, rej) => {
      const tx = d.transaction(STORE, op === 'get' ? 'readonly' : 'readwrite');
      const rq = tx.objectStore(STORE)[op](...args);
      tx.oncomplete = () => res(op === 'get' ? rq.result : true);
      tx.onerror = tx.onabort = () => rej(tx.error);
    });
  } catch { return null; }
}

// запись сеанса: состояние машины — от ядра (то же, что слот, без истории), остальное — что помнит UI.
// null — восстанавливать нечего: в памяти ничего не загружено
export async function buildSession() {
  const w = await send('session', { op: 'save' });
  if (!w || !w.loaded) return null;
  return { v: 1, time: Date.now(), profile: w.profile, snap: w.snap, loaded: w.loaded, entry: w.entry,
    project: (P.path || P.name) ? { path: P.path ? P.path.replace(/\.zxdbg\.json$/, '') : null, name: P.name } : null,   // какой проект был открыт (path — файла программы, без суффикса проекта): снимка, а может — ленты, загруженной после него, или файла с дискеты поверх него
    file: S.snapName ? { name: S.snapName, path: S.snapPath, sym: S.srcSym, lst: S.srcLst } : null,            // снимок, с которого всё началось: символы и проект
    tape: S.tape && S.mediaSrc.tape ? { name: S.mediaSrc.tape.name, data: S.mediaSrc.tape.data, loaded: w.tape && w.tape.loaded, path: S.mediaSrc.tape.path || null } : null,
    disk: w.disk ? { name: (S.disk && S.disk.name) || 'disk.trd', data: w.disk.data, path: (S.mediaSrc.disk && S.mediaSrc.disk.path) || null } : null,                   // образ как он теперь — вместе с записями программы
    bps: S.bps.filter(b => !b.temp).map(b => ({ page: b.page, addr: b.addr, cond: b.cond || null, log: b.log || null, enabled: b.enabled !== false, countMode: b.countMode, countN: b.countN, logOnly: !!b.logOnly, ignore: b.ignore || 0 })),
    wps: S.wps.map(w => ({ page: w.page, addr: w.addr, len: w.len, rw: w.rw, cond: w.cond || null })),                    // вотчпоинты и портовые брейкпоинты — все:
    portBps: S.portBps.map(b => ({ port: b.port, mask: b.mask, rw: b.rw, cond: b.cond || null, log: b.log || null, logOnly: !!b.logOnly, enabled: b.enabled !== false, ignore: b.ignore || 0 })) };   // временных среди них нет
}

let timer = null, busy = false, again = false;
export function scheduleSessionSave() {
  if (!settings.resume) return;
  clearTimeout(timer);
  timer = setTimeout(saveSession, 500);
}
export async function saveSession() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    const rec = await buildSession();
    if (rec) await idb('put', rec, KEY); else await idb('delete', KEY);
  } catch (e) { console.warn(T('сеанс не сохранён: ') + e.message); }
  finally { busy = false; if (again) { again = false; scheduleSessionSave(); } }
}
export async function forgetSession() { clearTimeout(timer); await idb('delete', KEY); }

// вернуть сеанс при открытии страницы: машина, носители, брейкпоинты, символы снимка и проект; затем событие load —
// окна перечитывают память, дизасемблер показывает точку старта. false — сохранённого сеанса нет или он не читается
export async function resumeSession() {
  const rec = await idb('get', KEY);
  if (!rec || !rec.snap) return false;
  try {
    const r = await send('session', { op: 'restore', snap: rec.snap, profile: rec.profile, loaded: rec.loaded, entry: rec.entry, snapName: rec.file && rec.file.name });
    if (rec.tape && rec.tape.data) await insertTapeFile({ name: rec.tape.name, buf: rec.tape.data, path: rec.tape.path || null }, { quiet: true, load: false, tapeLoaded: rec.tape.loaded }).catch(() => {});
    if (rec.disk && rec.disk.data) await insertDiskFile({ name: rec.disk.name, buf: rec.disk.data, path: rec.disk.path || null }, { quiet: true, kind: 'trd' }).catch(() => {});
    for (const b of rec.bps || []) await send('bp', { op: 'add', ...b }).catch(() => {});
    for (const w of rec.wps || []) await send('wp', { op: 'add', ...w }).catch(() => {});
    for (const b of rec.portBps || []) await send('portbp', { op: 'add', ...b }).catch(() => {});
    await refreshState();
    // снимок применяем (символы, проект), когда в памяти он сам или его проект остался открытым — файл с дискеты лёг поверх;
    // иначе в памяти другая программа (лента, загрузка с дискеты, бинарник) — открываем её проект, записанный в сеансе
    const L = rec.loaded, pj = rec.project, f = rec.file && (!L || L.kind === 'snap' || (pj && pj.name === rec.file.name)) ? rec.file : null;
    if (f) await applyLoaded(f.name, f.path, { switched: false, profile: r.profile, symCount: 0, lstLines: 0, restored: true }, f.sym, f.lst, { quiet: true });
    else if (pj && (pj.path || pj.name)) { P.open(pj.path, pj.name); P.loading = P.loadRemote(); await P.loading; }
    else { followProject(); if (P.loading) await P.loading; }      // запись старого сеанса без проекта: открываем по «что загружено»
    ownProject();
    if (!f) { markEntryCode(rec); emit('load', { name: (L && L.name) || '', path: null, restored: true, ...r }); }   // точка старта отмечается кодом уже в открытом проекте
    const e = rec.entry;
    toast(T("сеанс восстановлен: {0}{1}", (rec.loaded.name), (e ? T(' · точка старта {0}', (entryText(e))) : '')), 'ok');
    return true;
  } catch (e) { console.warn(T('сеанс не восстановлен: ') + e.message); return false; }
}
export const entryText = e => pageShort(e.page) + ':' + hex(e.addr).slice(1);
// пометки кода для точки старта восстановленного сеанса: блоки ленты, куда входил USR, — как в мастере; если таких нет (своя
// загрузка, код-файл) — сама команда точки старта. Иначе после перезагрузки страницы вход показан db-строками
function markEntryCode(rec) {
  let marked = 0;
  const T = rec.tape && rec.tape.loaded, entries = (T && T.entries) || [];
  for (const it of Object.values((T && T.data) || {})) {
    if (!entries.some(e => e.page === it.page && e.addr >= it.start && e.addr < Math.min(it.start + it.length, 0x10000))) continue;
    const base = (it.page << PAGE_SHIFT) | (it.start & (PAGE - 1)), count = Math.min(it.length, 0x10000 - it.start, PAGE - (it.start & (PAGE - 1)));
    for (let i = 0; i < count; i++) { const phys = base + i; if (!P.ann.code.has(phys)) marked++; P.ann.data.delete(phys); P.ann.code.add(phys); }
  }
  const e = rec.entry;
  if (!marked && e && e.page >= 0 && e.page < S.romBase) { P.ann.markCode((e.page << PAGE_SHIFT) | (e.addr & (PAGE - 1))); marked = 1; }
  if (marked) annChanged();
}
