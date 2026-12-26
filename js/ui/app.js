import { T, LANGS, getLang, setLang, translateDom } from '../i18n.js';
// app.js — точка входа UI v2: оболочка (панель инструментов, строка состояния), хоткеи, палитра команд,
// перетаскивание файлов, связывание событий между окнами. Отладчик — в worker (session.js), окна — wm.js.
import { S, P, settings, saveSettings, $, h, on, emit, send, hex, clamp, toast, modal, prompt2, download, loadFiles, loadSnapshot, config, importLabels, annChanged,
  physName, logicalAddr, pageShort, pageName, saveSna, saveZ80, boot, PAGE, PAGE_SHIFT, hideMenu, showMenu, closeModal, scheduleAnalysis, fpath, siblingCandidates,
  resolveAddr, loadBinToMem, setVolume, padN, icon, esc, hideTip, refreshState, followProject } from './core.js';
import { makeGoto } from './goto.js';
import { scheduleSessionSave, resumeSession, forgetSession, entryText } from './resume.js';
import { WM, PRESETS } from './wm.js';
import { VIEWS } from './views/index.js';
import { AI, aiAnalyzeAll, aiAccept, aiAcceptAll, aiReject, aiStatus } from './ai.js';
import { parseLabels } from '../export.js';
import { detectFormat } from '../formats.js';
import { parseSkool, parseCtl, skoolAnnotations, skoolLost, refToPok } from '../skool.js';
import { parseCodeMap, codeMapPhys, CODE_MAP_DIALECTS } from '../codemap.js';
import { Annotations } from '../annotations.js';
import { groupGen } from '../openplan.js';
import { VERSION } from '../version.js';

const go = (type, payload = {}) => send(type, payload).catch(e => toast(e.message, 'err'));
const ui = {};
const activeDisasm = () => {
  const a = WM.active();
  if (a && a.type === 'disasm' && a.d) return a;
  const all = WM.ofType('disasm');
  return all.find(v => v.visible) || all[0] || null;
};
const cursorPhys = () => { const d = activeDisasm(); return d && d.d && d.d.sel ? d.d.sel.phys : S.pcPhys; };
const baseName = () => (S.snapName || 'snapshot').replace(/\.(sna|z80|szx)$/i, '');
// строка состояния: что записано в память машины (знает ядро) и с чего программа начинается; щелчок — показать точку старта
const LOADED_KIND = { snap: 'снимок', tape: 'лента: блоки в памяти', disk: 'диск', bin: 'бинарник' };
function gotoEntry() {
  const e = S.entry;
  if (!e) return;
  const d = activeDisasm() || WM.open('disasm');
  if (d && d.gotoAddr) d.gotoAddr(e.page, e.addr, { show: true });
}

// ==========================================================================================
// панель инструментов
// ==========================================================================================
function buildToolbar() {
  const tb = $('#toolbar');
  tb.innerHTML = '';
  const btn = (text, title, fn, cls = '', ic = null) => h('button' + (cls ? '.' + cls : ''), { type: 'button', title, on: { click: fn }, ...(ic ? { html: icon(ic, 14) + (text ? `<span class="lbl">${esc(text)}</span>` : '') } : { text }) });
  ui.machine = h('select', { title: T('Модель машины (48K / 128K / +2 / +3 / Pentagon / Scorpion)'), style: { maxWidth: '150px' }, onchange: () => switchMachine(ui.machine.value) });
  ui.bRun = h('button.run', { type: 'button', on: { click: toggleRun } });
  ui.bInto = btn(T('Шаг'), T('Шаг внутрь — F11 (или F7)'), () => go('step', { kind: 'into' }), 'step', 'arrow-down-right');
  ui.bOver = btn(T('Через'), T('Шаг через (не заходя внутрь call) — F10 (или F8)'), () => go('step', { kind: 'over' }), 'step', 'chevrons-right');
  ui.bOut = btn(T('Выход'), T('Выйти из подпрограммы — Shift+F11'), () => go('step', { kind: 'out' }), 'step', 'arrow-up-right');
  ui.bFrame = btn(T('Кадр'), T('До конца кадра — Ctrl+F11'), () => go('step', { kind: 'frame' }), 'step', 'skip-forward');
  ui.bInt = btn('INT', T('До следующего прерывания — Ctrl+F10'), () => go('step', { kind: 'int' }), 'step', 'zap');
  ui.bBack = btn('', T('Шаг назад (обратная отладка) — Ctrl+B'), () => go('step', { kind: 'back' }), 'rev icon', 'undo-2');
  ui.bBOver = btn('', T('Шаг назад через — Ctrl+Shift+B'), () => go('step', { kind: 'backover' }), 'rev icon', 'chevrons-left');
  ui.bBRun = btn('', T('Назад к предыдущей остановке — Ctrl+R'), () => go('step', { kind: 'backrun' }), 'rev icon', 'skip-back');
  ui.speed = h('input', { type: 'range', min: 10, max: 110, step: 5, value: 100, title: T('Скорость эмуляции (правый край — без ограничения)'), style: { width: '84px' }, 'data-tb': 'speed',
    on: { input: () => setSpeed(+ui.speed.value), change: () => { settings.speed = +ui.speed.value; saveSettings(); } } });
  ui.speedVal = h('span.dim', { 'data-tb': 'speed', style: { fontSize: '11px', minWidth: '30px', textAlign: 'center' } });
  // строка «перейти»: адрес без префикса открывается в том окне дизасемблера, где он показан сейчас
  ui.gotoBox = makeGoto({ attrs: { id: 'goto', placeholder: T('перейти: адрес / метка / 2:$9500'), title: T('Переход в дизасемблере — Ctrl+G') },
    map: () => { const d = activeDisasm(); return d && d.d ? d.d.map : S.map; },
    go: it => {
      const d = activeDisasm() || WM.open('disasm');
      if (!d || !d.gotoAddr) return;
      if (it.text === undefined) { ui.gotoBox.input.value = it.name; setTimeout(() => d.gotoAddr(it.page, it.addr), d.inited ? 0 : 120); }   // подсказка: список уже выбран
      else d.gotoQuery(it.text);
      hideMenu();
    } });
  ui.goto = ui.gotoBox.input;
  ui.op = h('input', { type: 'range', min: 30, max: 100, step: 5, value: 100, title: T('Прозрачность всех окон'), style: { width: '130px' },
    on: { input: () => { settings.opacity = +ui.op.value / 100; WM.globalOpacity(settings.opacity); }, change: () => saveSettings() } });
  const opPop = ev => {                                 // маленькая всплавшка под кнопкой ◐
    hideMenu();
    const r = ev.currentTarget.getBoundingClientRect();
    const pop = h('div.op-pop', { style: { position: 'fixed', left: Math.min(r.left, innerWidth - 220) + 'px', top: r.bottom + 4 + 'px', zIndex: 220 } }, h('span', { text: T('прозрачность окон') }), ui.op);
    document.body.append(pop);
    setTimeout(() => addEventListener('pointerdown', function cl(e) { if (!pop.contains(e.target)) { pop.remove(); removeEventListener('pointerdown', cl, true); saveSettings(); } }, true), 0);
  };
  tb.append(
    h('div.logo', {}, h('i'), 'zxdbg', h('span.ver', { text: 'v' + VERSION, title: T('zxdbg {0} — дизасемблер и отладчик ZX Spectrum в браузере', VERSION) })),
    ui.machine, h('span.sep'),
    ui.bRun, ui.bInto, ui.bOver, ui.bOut, ui.bFrame, ui.bInt, ui.bBack, ui.bBOver, ui.bBRun, h('span.sep'),
    ui.speed, ui.speedVal, h('span.sep', { 'data-tb': 'speed' }),
    h('span', { style: { position: 'relative', display: 'inline-flex', flex: '1 1 120px', minWidth: '90px' } }, ui.goto), h('span.grow'),
    btn('', T('Прозрачность всех окон'), opPop, 'icon op', 'contrast'),
    btn(T('Файл'), T('Файлы, снимки, экспорт, настройки'), ev => menuAt(ev, fileMenu()), 'tbl', 'folder-open'),
    btn(T('Раскладка'), T('Готовые наборы окон'), ev => menuAt(ev, layoutMenu()), 'tbl', 'layout-template'),
    btn(T('Окно'), T('Открыть окно (Alt+щелчок — плавающим). Вкладки перетаскиваются, окно отрывается за заголовок.'), ev => menuAt(ev, windowMenu()), 'tbl', 'panels-top-left'),
    ui.bAi = btn(T('ИИ'), T('ИИ-ассистент: разбор функций'), ev => menuAt(ev, aiMenu()), 'tbl', 'sparkles'),
    btn(getLang() === 'ru' ? 'RU' : 'EN', getLang() === 'ru' ? T('Язык интерфейса: русский · щелчок — переключить на английский') : T('Язык интерфейса: английский · щелчок — переключить на русский'), () => setUiLang(getLang() === 'ru' ? 'en' : 'ru'), 'tbl lang', 'languages'),
    btn(T('Тема'), T('Цветовая схема'), ev => menuAt(ev, themeMenu()), 'tbl', 'palette'),
    btn('', T('Палитра команд — Ctrl+K'), palette, 'icon', 'command'),
    btn('', T('Настройки'), settingsModal, 'icon', 'settings'),
  );
  fitToolbar();
}
function menuAt(ev, items) {
  const r = ev && ev.currentTarget ? ev.currentTarget.getBoundingClientRect() : null;
  showMenu(items, r ? r.left : 0, r ? r.bottom + 4 : 0);
}

function toggleRun() { if (S.running) go('pause'); else go('run'); }
function setSpeed(v) {
  ui.speedVal.textContent = v > 100 ? 'MAX' : v + '%';
  go('speed', { v: v > 100 ? 0 : v });                        // speed: 100 = 50 кадров/с (реальный темп), 0 — без ограничения
}
function switchMachine(id) {
  if (!id || (S.profile && S.profile.id === id)) return;
  settings.profileId = id; saveSettings();
  go('machine', { model: id });
}
function resetMachine() { go('reset'); }
// новый сеанс: чистая машина без ленты и диска, ничего не загружено; сохранённый сеанс забывается
function newSession() {
  modal(T('Новый сеанс'), (box, api) => {
    box.append(h('p', { text: T('Память машины очищается, лента и диск извлекаются, загруженная программа будет потеряна. Брейкпоинты и вотчпоинты снимаются; метки и комментарии остаются в проекте.') }));
    box.append(h('div.btns', {}, h('button', { type: 'button', text: T('Отмена'), on: { click: () => api.close() } }),
      h('button.pri', { type: 'button', text: T('Очистить память'), on: { click: async () => {
        api.close();
        await forgetSession();
        try {
          await send('session', { op: 'new' });
          S.snapName = ''; S.snapPath = null; S.srcSym = S.srcLst = null; S.mediaSrc = {}; S.tape = null; S.tapeInfo = null; S.disk = null;
          emit('load', { name: '', path: null, cleared: true });
          toast(T('память очищена — ничего не загружено'));
        } catch (e) { toast(e.message, 'err'); }
      } } })));
  }, true);
}
function runToCursor() {
  const d = activeDisasm();
  if (d && d.d && d.d.sel) go('runto', { page: d.d.sel.page, addr: d.d.sel.addr & 0xFFFF });
  else toast(T('нет строки курсора в дизасемблере'));
}
function toggleBpCursor() {
  const d = activeDisasm();
  const phys = d && d.d && d.d.sel ? d.d.sel.phys : S.pcPhys;
  const b = S.bps.find(x => !x.temp && ((x.page << PAGE_SHIFT) | x.addr) === phys);
  if (b) go('bp', { op: 'del', id: b.id }); else go('bp', { op: 'add', page: phys >> PAGE_SHIFT, addr: phys & (PAGE - 1) });
}
function focusGoto() { ui.goto.focus(); ui.goto.select(); }

// панель инструментов: если не помещается по ширине окна — по очереди прячем наименее важное (скорость эмуляции,
// подписи кнопок шагов, подписи меню, версию); в совсем узком окне панель прокручивается сама.
// Регресс: колонка сетки страницы растягивалась по содержимому панели, и на экранах уже ~1700 px рабочая область
// вылезала за окно, а кнопки «ИИ», языка, темы и настроек были обрезаны.
const TB_DROP = ['[data-tb="speed"]', 'button.step .lbl', 'button.tbl:not(.lang) .lbl', '.logo .ver', 'button.icon.op'];
function fitToolbar() {
  const tb = $('#toolbar');
  if (!tb) return;
  const groups = TB_DROP.map(sel => [...tb.querySelectorAll(sel)]);
  for (const g of groups) for (const el of g) el.classList.remove('tb-hide');
  tb.classList.remove('tb-scroll');
  for (const g of groups) {
    if (tb.scrollWidth <= tb.clientWidth + 1) return;
    for (const el of g) el.classList.add('tb-hide');
  }
  if (tb.scrollWidth > tb.clientWidth + 1) tb.classList.add('tb-scroll');
}
// ==========================================================================================
// строка состояния
// ==========================================================================================
const REASONS = { bp: ['bp', 'брейкпоинт'], wp: ['bp', 'вотчпоинт'], port: ['bp', 'порт'], runto: ['bp', 'запуск до адреса'], step: ['step', 'шаг'], frame: ['step', 'кадр'],
  until: ['bp', 'запуск до адреса'], int: ['step', 'INT'], raster: ['time', 'строка развёртки'], tbreak: ['time', 'такты'], time: ['time', 'время'], back: ['step', 'шаг назад'], backover: ['step', 'шаг назад через'],
  backrun: ['step', 'назад к остановке'], pause: ['paused', 'пауза'], user: ['paused', 'пауза'],
  load: ['paused', 'останов'], reset: ['paused', 'сброс'], nmi: ['bp', 'NMI'], machine: ['paused', 'смена модели'], slot: ['paused', 'слот'], halt: ['step', 'HALT'],
  session: ['paused', 'сеанс восстановлен'], new: ['paused', 'новый сеанс'] };
function buildStatus() {
  const sb = $('#statusbar');
  sb.innerHTML = '';
  ui.pill = h('span.pill.paused', { text: T('ПАУЗА') });
  ui.sbLoaded = h('button.pill.empty', { type: 'button', on: { click: () => { if (S.loadedInfo) gotoEntry(); else emit('pick-files'); } } });
  ui.sbPc = h('span'); ui.sbT = h('span'); ui.sbMap = h('span'); ui.sbMedia = h('span'); ui.sbProj = h('span'); ui.sbHint = h('span.dim', { title: T('Полный список клавиш — меню «Файл → Клавиши» или консольная команда help'),
    text: T('F5 запуск · F10 через · F11 внутрь · ⇧F10 до курсора · F9 брейкпоинт · Ctrl+B назад · Ctrl+K команды') });
  sb.append(ui.pill, ui.sbAi = h('button.pill.ai.hidden', { type: 'button', on: { click: () => emit('open-ai') } }), ui.sbLoaded, ui.sbPc, ui.sbT, ui.sbMap, h('span.grow'), ui.sbMedia, ui.sbProj, ui.sbHint);
}
let lastStatus = 0, statusTimer = null;
// перерисовка не чаще ~15 раз/с при потоке кадров; последнее состояние всегда будет показано (отложенный вызов)
function updateStatus(force) {
  if (statusTimer) return;
  const wait = force ? 0 : 70 - (performance.now() - lastStatus);
  if (wait > 0) { statusTimer = setTimeout(() => { statusTimer = null; updateStatus(true); }, wait); return; }
  lastStatus = performance.now();
  if (S.running) { ui.pill.className = 'pill running'; ui.pill.textContent = T('ЗАПУЩЕНО'); }
  else {
    const [cls, txtRu] = REASONS[S.reason] || ['paused', S.reason || T('останов')], txt = T(txtRu);
    ui.pill.className = 'pill ' + cls;
    const showDetail = S.detail && !/^back/.test(S.reason);
    ui.pill.textContent = (txt + (showDetail ? ' · ' + S.detail : '')).toUpperCase();
    ui.pill.title = T('Причина остановки: ') + txt + (S.detail ? ' — ' + S.detail : '');
  }
  ui.sbPc.innerHTML = S.regs ? `PC <b>${hex(S.pc)}</b> <span class="dim">${pageName(S.page)} · ${physName(S.pcPhys)}</span>` : T('программа не загружена');
  const L = S.loadedInfo, en = S.entry;                        // «память пуста» видно сразу — и на свежей машине после перезагрузки страницы
  if (L) {
    ui.sbLoaded.className = 'pill load'; ui.sbLoaded.textContent = T('загружено: {0}', (L.name));
    ui.sbLoaded.title = T('{0} · {1}{2}', (T(LOADED_KIND[L.kind] || L.kind)), (en ? T('точка старта {0}', (entryText(en))) : T('точка старта пока неизвестна')), (en ? T(' · щелчок — показать её') : ''));
  } else {
    ui.sbLoaded.className = 'pill empty'; ui.sbLoaded.textContent = T('НИЧЕГО НЕ ЗАГРУЖЕНО');
    ui.sbLoaded.title = T('Память машины пуста: файл ещё не открывали. Открыть: Ctrl+O, перетащите файл в окно или выберите его в окне «Файлы»');
  }
  ui.sbT.innerHTML = T("T <b>{0}</b> · кадр <b>{1}</b>{2}", (padN(S.t, 5)), (padN(S.frame, 7)), (S.speed && !(S.tape && S.tape.fast) ? '' : ' · MAX'));   // MAX — и пока грузится лента
  ui.sbMap.innerHTML = `7FFD <b>${hex(S.port7ffd, 2)}</b>${S.profile && (S.profile.paging === 'plus3' || S.profile.paging === 'scorpion') ? ` · 1FFD <b>${hex(S.port1ffd, 2)}</b>` : ''}`;
  let media = '';
  if (S.tape) media += T("лента <b>{0}</b>{1} {2}/{3} · ", (escH((S.tapeInfo && S.tapeInfo.name) || S.tape.name || '')), (S.tape.playing ? (S.tape.fast ? ' ⏩' : ' ▶') : ''), ((S.tape.block ?? 0) + 1), (S.tape.blocks ?? '?'));
  if (S.disk) media += T("диск <b>{0}</b> {1} ф. · ", (escH(S.disk.name)), (S.disk.files.length));
  const used = (S.slots || []).filter(Boolean).length;
  if (used) media += T("слоты <b>{0}</b> · ", (used));
  ui.sbMedia.innerHTML = media;
  // проект — у снимка, ленты, диска или бинарника; имя записи в браузере — с видом носителя («tape:rainbow.tap»), показываем без него
  ui.sbProj.innerHTML = (S.snapName || P.name) ? T("проект <b>{0}</b> <span class=\"ps {1}\"{2}>{3}</span>", (escH(P.path ? P.path.split('/').pop() : P.name.replace(/^[a-z]+:/, '') + T(' (локально)'))), (P.state), (P.state === 'saved' && P.exists === false ? (S.snapName ? T(' title="Файла проекта на сервере ещё нет: он появится рядом со снапшотом после первой правки"') : T(' title="Файла проекта на сервере ещё нет: он появится рядом с лентой или диском после первой правки"')) : ''), ({ saved: P.exists === false ? T('нет правок') : T('сохранено'), saving: T('сохраняю…'), dirty: '●', error: T('не сохранено!') }[P.state] || P.state)) + (S.profile && S.profile.missingRoms && S.profile.missingRoms.length ? T(" <span class=\"ps error\" title=\"Нет образов ПЗУ: их можно загрузить в окне «Файлы и носители»\">нет ПЗУ: {0}</span>", (S.profile.missingRoms.join(', '))) : S.profile && S.profile.standInRoms && S.profile.standInRoms.length ? T(" <span class=\"ps\" title=\"Образы ПЗУ этой модели не найдены — используются заменители (окно «Файлы и носители» → ПЗУ)\">ПЗУ-заменители: {0}</span>", (S.profile.standInRoms.join(', '))) : '') : '';
  const ws = $('#workspace');                       // подсказка над пустым рабочим полем — только пока поле пустое: ни носителей (снимок, лента, диск, бинарник), ни окон
  ws.dataset.hint = T('Перетащите сюда файл снапшота — или откройте окно через меню «Окно»');
  ws.classList.toggle('empty-msg', !S.loaded && WM.views.size === 0);
}
const escH = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
function updateToolbar() {
  if (!ui.bRun) return;
  ui.bRun.innerHTML = icon(S.running ? 'pause' : 'play', 14) + `<span>${S.running ? T('Пауза') : T('Запуск')}</span>`;
  ui.bRun.classList.toggle('on', S.running);
  const v = S.speed || 110;
  if (document.activeElement !== ui.speed) ui.speed.value = String(clamp(v, 10, 110));
  ui.speedVal.textContent = S.speed ? S.speed + '%' : 'MAX';
  if (S.profile && ui.machine.value !== S.profile.id && [...ui.machine.options].some(o => o.value === S.profile.id)) ui.machine.value = S.profile.id;
  for (const b of [ui.bBack, ui.bBOver, ui.bBRun]) b.disabled = !S.canBack;
  // подсказка пересваивается всегда: «Нет ПЗУ» с раннего состояния (до загрузки образов) оставалась навсегда
  if (S.profile) ui.machine.title = S.profile.missingRoms && S.profile.missingRoms.length ? T('Модель машины. Нет ПЗУ: ') + S.profile.missingRoms.join(', ') : T('Модель машины (48K / 128K / +2 / +3 / Pentagon / Scorpion)');
  if (ui.fitRun !== S.running) { ui.fitRun = S.running; fitToolbar(); }      // «Запуск» ↔ «Пауза»: ширина кнопки меняется
  updateAiIndicators();
}
// разбор ИИ виден отовсюду, а не только в окне «ИИ»: кнопка «ИИ» на панели заполняется по доле сделанного и показывает
// «ИИ 12/87», в строке состояния — табличка с тем же и с тем, что разбирается сейчас; щелчок по ней открывает окно «ИИ»
let aiBusyPrev = false;
function updateAiIndicators() {
  const st = aiStatus(), b = ui.bAi;
  if (b) {
    b.classList.toggle('busy', !!st);
    const lbl = b.querySelector('.lbl');
    if (lbl) lbl.textContent = st ? T('ИИ') + ' ' + st.done + '/' + st.total : T('ИИ');
    if (st) b.style.setProperty('--p', st.pct + '%'); else b.style.removeProperty('--p');
    b.title = st ? T('ИИ-ассистент: идёт разбор — ') + aiStatusLine(st) : T('ИИ-ассистент: разбор функций');
  }
  if (ui.sbAi) {
    ui.sbAi.classList.toggle('hidden', !st);
    if (st) { ui.sbAi.innerHTML = T('ИИ <b>{0}</b>/<b>{1}</b> · {2}{3}', (st.done), (st.total), (escH(st.what)), (st.live ? ' · ' + escH(st.live) : '')); ui.sbAi.title = aiStatusLine(st); ui.sbAi.style.setProperty('--p', st.pct + '%'); }
  }
  if (!!st !== aiBusyPrev) { aiBusyPrev = !!st; fitToolbar(); }               // «ИИ» ↔ «ИИ 12/87»: ширина кнопки меняется — подгоняем один раз
}
function aiStatusLine(st) {                                                   // пояснение к кнопке и табличке — одной строкой
  return T('ИИ разбирает: {0} из {1} · сейчас {2}{3}{4}{5}', (st.done), (st.total), (st.what), (st.phase === 'part' ? T(' · часть {0}', (st.part)) : ''), (st.live ? ' · ' + st.live : ''), (st.eta ? ' · ' + st.eta : ''));
}
function fillMachines() {
  if (!ui.machine || !S.models || !S.models.length) return;
  ui.machine.innerHTML = '';
  for (const m of S.models) ui.machine.append(h('option', { value: m.id, text: `${m.short} · ${m.name}` }));
  ui.machine.value = S.profile ? S.profile.id : 's128';
}

// ==========================================================================================
// команды (единый список для палитры, меню и хоткеев)
// ==========================================================================================
function commands() {
  return [
    { label: T('Запуск / пауза'), key: 'F5', on: toggleRun },
    { label: T('Шаг внутрь'), key: 'F11', on: () => go('step', { kind: 'into' }) },
    { label: T('Шаг через'), key: 'F10', on: () => go('step', { kind: 'over' }) },
    { label: T('Выход из подпрограммы'), key: '⇧F11', on: () => go('step', { kind: 'out' }) },
    { label: T('До конца кадра'), key: 'Ctrl+F11', on: () => go('step', { kind: 'frame' }) },
    { label: T('До прерывания INT'), key: 'Ctrl+F10', on: () => go('step', { kind: 'int' }) },
    { label: T('Шаг назад'), key: 'Ctrl+B', on: () => go('step', { kind: 'back' }) },
    { label: T('Шаг назад через'), key: 'Ctrl+⇧B', on: () => go('step', { kind: 'backover' }) },
    { label: T('Назад к предыдущей остановке'), key: 'Ctrl+R', on: () => go('step', { kind: 'backrun' }) },
    { label: T('Запуск до строки курсора'), key: '⇧F10', on: runToCursor },
    { label: T('Брейкпоинт на строке курсора'), key: 'F9', on: toggleBpCursor },
    { label: T('Сброс машины'), key: 'Ctrl+⇧R', on: resetMachine },
    { label: T('NMI (кнопка MAGIC)'), key: 'Ctrl+⇧M', on: () => go('nmi') },
    { label: T('Открыть файлы…'), icon: 'folder-open', key: 'Ctrl+O', on: () => pickFiles() },
    { label: T('Открыть с параметрами…'), icon: 'wand-sparkles', on: openWithWizard },
    { label: T('Сохранить снимок .sna'), key: 'Ctrl+S', on: () => saveSna().catch(e => toast(e.message, 'err')) },
    { label: T('Сохранить .z80 (все банки)'), key: 'Ctrl+⇧S', on: () => saveZ80(true).catch(e => toast(e.message, 'err')) },
    { label: T('Перейти к адресу…'), key: 'Ctrl+G', on: focusGoto },
    { label: T('Дизасемблер: граф блоков / листинг'), key: '⇧G', icon: 'waypoints', on: () => { const d = activeDisasm(); if (!d || !d.setMode) { toast(T('нет окна дизасемблера')); return; } d.setMode(d.mode === 'graph' ? 'disasm' : 'graph'); WM.focus(d); } },
    { label: T('ИИ: разобрать функцию под курсором'), key: 'Ctrl+I', on: () => emit('ai-analyze', cursorPhys()) },
    { label: T('ИИ: разобрать банк PC'), on: () => aiAnalyzeAll({ pages: [S.page] }) },
    { label: T('ИИ: разобрать всю программу'), on: () => aiAnalyzeAll({}) },
    { label: T('ИИ: принять все предложения'), on: () => aiAcceptAll() },
    { label: T('ИИ: окно ассистента'), on: () => WM.open('ai') },
    { label: T('Раскладка: отладка'), on: () => setLayout('debug') },
    { label: T('Раскладка: дизасемблер'), on: () => setLayout('disasm') },
    { label: T('Раскладка: аудит'), on: () => setLayout('audit') },
    { label: T('Тема: ZX (современная)'), on: () => setTheme('zx') },
    { label: T('Тема: ZX классика'), on: () => setTheme('zx-classic') },
    { label: T('Тема: бумага'), on: () => setTheme('paper') },
    { label: T('Тема: ночь'), on: () => setTheme('night') },
    { label: T('Экспорт: ассемблер (.asm)'), on: () => exportAsm(null) },
    { label: T('Экспорт: skool (SkoolKit)'), on: () => exportSkool() },
    { label: T('Экспорт: ctl (SkoolKit, текущее окно 64K)'), on: () => exportCtl() },
    { label: T('Экспорт: HTML (дизасемблирование)'), on: () => exportHtmlFile() },
    { label: T('Экспорт: карта исполнения (.map)'), on: () => exportCodeMap() },
    { label: T('Экспорт: метки (.sym)'), on: exportSymFile },
    { label: T('Экспорт: проект аннотаций (.zxdbg.json)'), on: exportProject },
    { label: T('Импорт: метки / аннотации…'), on: () => pickFiles('.sym,.lst,.sld,.skool,.ctl,.ref,.zxdbg.json,.json') },
    { label: T('Загрузить образ ПЗУ…'), icon: 'memory-stick', on: () => pickFiles('.rom') },
    { label: T('Настройки…'), icon: 'settings', on: settingsModal },
    { label: T('Клавиши и помощь'), icon: 'info', on: helpModal },
    ...VIEWS.map(V => ({ label: T('Окно: ') + V.TITLE, on: () => WM.open(V.TYPE) })),
    ...VIEWS.map(V => ({ label: T('Плавающее окно: ') + V.TITLE, on: () => WM.open(V.TYPE, {}, { float: true }) })),
    { label: T('Активное окно → плавающее'), on: () => { const a = WM.active(); if (a) WM.floatify(a); else toast(T('нет активного окна')); } },
    { label: T('Плавающее активное → вернуть в док'), on: () => { const a = WM.active(); if (a && a.fwin) { WM.unfloat(a, true); WM.focus(a); WM.saveSoon(); } else toast(T('активное окно не плавающее')); } },
  ];
}
function palette() {
  const cmds = commands();
  modal(T('Команды'), (box, api) => {
    const inp = h('input', { type: 'text', placeholder: T('начните вводить: шаг, окно, тема, экспорт…'), style: { width: '100%' }, spellcheck: 'false' });
    const list = h('div.menu', { style: { position: 'static', maxHeight: '52vh', boxShadow: 'none', marginTop: '8px' } });
    let items = [], sel = 0;
    const render = () => {
      const q = inp.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      items = cmds.filter(c => q.every(w => c.label.toLowerCase().includes(w) || (c.hint || '').toLowerCase().includes(w)));
      list.innerHTML = '';
      items.slice(0, 200).forEach((c, i) => list.append(h('div.it' + (i === sel ? ' sel' : ''), { on: { mousedown: ev => { ev.preventDefault(); api.close(); c.on(); } } }, h('span', { text: c.label }), c.key ? h('span.k', { text: c.key }) : null)));
      if (!items.length) list.append(h('div.dim', { style: { padding: '6px 10px' }, text: T('ничего не найдено') }));
    };
    inp.addEventListener('input', () => { sel = 0; render(); });
    inp.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
      else if (e.key === 'Enter') { e.preventDefault(); const c = items[sel]; if (c) { api.close(); c.on(); } }
      else if (e.key === 'Escape') { e.preventDefault(); api.close(); }      // поле палитры останавливает всплытие: без этого Esc её не закрывал
    });
    box.append(inp, list);
    render();
    setTimeout(() => inp.focus(), 0);
  }, true);
}

// ==========================================================================================
// меню панели инструментов
// ==========================================================================================
function fileMenu() {
  return [
    { label: T('Открыть файлы…'), icon: 'folder-open', key: 'Ctrl+O', on: () => pickFiles() },
    { label: T('Открыть с параметрами…'), icon: 'wand-sparkles', on: openWithWizard },
    { label: T('Загрузить образ ПЗУ…'), icon: 'memory-stick', on: () => pickFiles('.rom') },
    { label: T('Импорт меток / аннотаций…'), icon: 'tag', on: () => pickFiles('.sym,.lst,.sld,.skool,.ctl,.ref,.zxdbg.json,.json') },
    { label: T('Новый сеанс (очистить память)…'), icon: 'eraser', on: newSession },
    { sep: true },
    { label: T('Снимок .sna'), icon: 'camera', key: 'Ctrl+S', on: () => saveSna().catch(e => toast(e.message, 'err')) },
    { label: T('Снимок .z80 (все банки)'), icon: 'camera', key: 'Ctrl+⇧S', on: () => saveZ80(true).catch(e => toast(e.message, 'err')) },
    { sep: true },
    { label: T('Экспорт ассемблера (.asm)…'), icon: 'file-code', on: () => exportAsm(null) },
    { label: T('Экспорт skool (SkoolKit)…'), icon: 'file-text', on: () => exportSkool() },
    { label: T('Экспорт ctl (SkoolKit)…'), icon: 'file-text', on: () => exportCtl() },
    { label: T('Экспорт HTML (дизасемблирование)…'), icon: 'file-text', on: () => exportHtmlFile() },
    { label: T('Экспорт карты исполнения (.map)…'), icon: 'route', on: () => exportCodeMap() },
    { label: T('Экспорт меток (.sym)'), icon: 'tag', on: exportSymFile },
    { label: T('Экспорт проекта аннотаций (.zxdbg.json)'), icon: 'file-pen', on: exportProject },
    { sep: true },
    { label: T('Окно «Файлы и носители»'), icon: 'folder', on: () => WM.open('files') },
    { label: T('Окно «BASIC»: листинг программы и переменные'), icon: 'list', on: () => WM.open('basic') },
    { label: T('Настройки…'), icon: 'settings', on: settingsModal },
    { label: T('Клавиши и помощь'), icon: 'info', on: helpModal },
    { label: T('Сохранить проект сейчас'), icon: 'save', on: () => P.save() },
  ];
}
function layoutMenu() {
  return [
    { hd: T('Готовые раскладки') },
    ...Object.entries(PRESETS).map(([k, p]) => ({ label: T(p.name), icon: 'layout-template', check: settings.layout === k, on: () => setLayout(k) })),
    { sep: true },
    { label: T('Забыть сохранённую раскладку'), danger: true, on: () => { localStorage.removeItem('zxdbg.layout'); toast(T('раскладка сброшена')); } },
  ];
}
function windowMenu() {
  return [{ hd: T('Щелчок — открыть в док; Alt+щелчок — плавающим окном') },
    ...VIEWS.map(V => { const n = WM.ofType(V.TYPE).length; return { label: V.TITLE, icon: V.ICON, key: n ? (V.SINGLE ? T('открыто') : '×' + n) : '', sel: !!n, on: e => WM.open(V.TYPE, {}, { float: !!(e && e.altKey) || !!V.FLOAT }) }; })];
}
function aiMenu() {
  return [
    { label: T('Разобрать функцию под курсором'), icon: 'sparkles', key: 'Ctrl+I', on: () => emit('ai-analyze', cursorPhys()) },
    { label: T('Разобрать банк PC'), icon: 'sparkles', on: () => aiAnalyzeAll({ pages: [S.page] }) },
    { label: T('Разобрать всю программу'), icon: 'sparkles', on: () => aiAnalyzeAll({}) },
    { sep: true },
    { label: T("Принять все предложения ({0})", (P.ann.aiPending())), icon: 'check', on: () => aiAcceptAll() },
    { label: T('Окно «ИИ-ассистент»'), icon: 'bot', on: () => WM.open('ai') },
    { sep: true },
    { hd: T('Провайдер') },
    ...[['ollama', T('Ollama (локально)')], ['lmstudio', T('LM Studio (локально)')], ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['openrouter', 'OpenRouter'], ['zai', 'Z.AI']].map(([id, t]) => ({ label: t, check: settings.ai.provider === id, on: () => { settings.ai.provider = id; saveSettings(); emit('ai-provider'); WM.tickTitles(); } })),
  ];
}
const THEMES = [['zx', 'ZX', 'современная палитра ZX', '#35e0e6', '#4a9eff'], ['zx-classic', 'ZX классика', 'яркие цвета 1982 года', '#ffd93d', '#ff5c5c'], ['paper', 'Бумага', 'светлая, для чтения листингов', '#f4ecd8', '#b8860b'], ['night', 'Ночь', 'тёмно-синяя, приглушённая', '#1b2440', '#8ab4ff']];
function themeMenu() {
  return THEMES.map(([id, t, d, c1, c2]) => ({ label: T(t) + ' — ' + T(d), sel: settings.theme === id, sw: `linear-gradient(90deg, ${c1}, ${c2})`, on: () => setTheme(id) }));
}
function setTheme(id) { settings.theme = id; saveSettings(); toast(T('тема: ') + T((THEMES.find(t => t[0] === id) || [id])[1])); }
function setLayout(name) {
  if (!PRESETS[name]) return;
  settings.layout = name; saveSettings();
  WM.preset(name);
  toast(T('раскладка: ') + T(PRESETS[name].name) + T(' · перетаскивайте вкладки и разделяйте панели'));
}
function pickFiles(accept, opts = {}) {
  const inp = $('#file-input');
  if (accept) inp.accept = accept; else inp.removeAttribute('accept');
  inp.onchange = () => { const fs = [...inp.files]; inp.value = ''; if (fs.length) loadFiles(fs, { loadBin: true, ...opts }); };   // список копируем: после очистки поля живой FileList пустеет; wizard: true — мастер даже для «больше не спрашивать»
  inp.click();
}
const openWithWizard = () => pickFiles(undefined, { wizard: true });

// ==========================================================================================
// экспорт / импорт
// ==========================================================================================
async function exportAsm(pages) {
  try {
    const r = await send('export', { kind: 'asm', pages, name: baseName() });
    download(baseName() + (pages && pages.length === 1 ? '.bank' + pages[0] : '') + '.asm', r.text, 'text/plain');
    toast(T("экспортировано: {0}.asm{1}", (baseName()), (r.stats ? T(" · {0} строк", (r.stats.lines || '')) : '')), 'ok');
  } catch (e) { toast(T('экспорт: ') + e.message, 'err'); }
}
async function exportSkool() {
  try {
    const r = await send('export', { kind: 'skool', name: baseName() });
    download(baseName() + '.skool', r.text, 'text/plain');
    toast(T("экспортировано: {0}.skool · записей {1} (код {2}), строк {3}", (baseName()), (r.stats.blocks), (r.stats.code), (r.stats.lines)), 'ok');
  } catch (e) { toast(T('экспорт: ') + e.message, 'err'); }
}
// файл управления SkoolKit для текущего окна 64K (sna2skool применяет ctl к одной странице)
async function exportCtl() {
  try {
    const r = await send('export', { kind: 'ctl', name: baseName(), bank: S.map[3] });
    download(baseName() + '.ctl', r.text, 'text/plain');
    toast(T("экспортировано: {0}.ctl · блоков {1}", (baseName()), (r.stats.blocks)), 'ok');
  } catch (e) { toast(T('экспорт: ') + e.message, 'err'); }
}
// один автономный HTML со всеми записями банков (оглавление, ссылки, фильтр) — аналог skool2html
async function exportHtmlFile() {
  try {
    const r = await send('export', { kind: 'html', name: baseName() });
    download(baseName() + '.html', r.text, 'text/html');
    toast(T("экспортировано: {0}.html · страниц {1}, записей {2}, строк {3}", (baseName()), (r.stats.pages), (r.stats.blocks), (r.stats.lines)), 'ok');
  } catch (e) { toast(T('экспорт: ') + e.message, 'err'); }
}
// .skool / .ctl → аннотации: метки, комментарии, пометки код/данные, описания процедур (с регистрами)
function importSkool(doc, name) {
  const A = skoolAnnotations(doc, { map: S.map, rd: la => S.memAt(S.map[la >> PAGE_SHIFT], la & (PAGE - 1)) });
  let n = 0, nc = 0, nf = 0;
  for (const [phys, nm] of A.labels) { try { P.ann.setLabel(phys, nm); n++; } catch { /* негодное имя */ } }
  for (const [phys, tx] of A.comments) { try { P.ann.setComment(phys, tx); nc++; } catch { /* пустой */ } }
  for (const ph of A.code) P.ann.code.add(ph);
  for (const ph of A.data) { P.ann.data.add(ph); P.ann.code.delete(ph); }
  for (const f of A.functions) {
    const prev = P.ann.fnInfo(f.phys);
    if (prev && prev.source !== 'skool' && prev.source !== 'heur') {            // описание ИИ или пользователя не затираем — дополняем пустое
      for (const k of ['title', 'summary']) if (!prev[k] && f[k]) prev[k] = f[k];
      for (const k of ['inputs', 'outputs']) if (!prev[k] || !Object.keys(prev[k]).length) prev[k] = f[k];
    } else P.ann.setFunction(f.phys, f);
    nf++;
  }
  P.ann.touch();
  annChanged(); emit('ann', P.ann.rev);
  const lost = skoolLost(doc);
  toast(T("{0}: записей {1} (код {2}, данные {3}), меток {4}, комментариев {5}, описаний процедур {6}{7}", (name), (A.stats.entries), (A.stats.code), (A.stats.data), (n), (nc), (nf),
    (lost ? T("; директив SkoolKit без соответствия: {0}", (lost)) : '')), 'ok');
}
// карта исполнения (.map): логические адреса → физические по текущей карте памяти → точки кода в аннотациях проекта
function importCodeMap(buf, name = '') {
  let r;
  try { r = parseCodeMap(buf instanceof Uint8Array ? buf : new Uint8Array(buf || 0)); }
  catch (e) { return toast(T('не удалось разобрать карту исполнения: ') + e.message, 'err'); }
  const { phys, rom } = codeMapPhys(r.addrs, S.map, S.romBase);
  let n = 0;
  for (const p of phys) { P.ann.data.delete(p); if (!P.ann.code.has(p)) { P.ann.code.add(p); n++; } }
  P.ann.touch(); annChanged();
  toast(T("{0}: карта исполнения, {1} — адресов {2}, новых точек кода {3}{4}{5}", (name), ((CODE_MAP_DIALECTS[r.dialect] || (() => r.dialect))()), (r.addrs.length), (n),
    (rom ? T(", в ПЗУ {0} (пропущены)", (rom)) : ''), (r.skipped ? T(", строк не разобрано {0}", (r.skipped)) : '')), 'ok');
}
async function exportCodeMap() {
  try {
    const r = await send('export', { kind: 'codemap' });
    if (!r.count) return toast(T('профайлер пуст: запустите программу, затем экспортируйте карту исполнения'), 'warn');
    download(baseName() + '.map', r.text, 'text/plain');
    toast(T("экспортировано: {0}.map · адресов {1} (формат rzxplay.py, для sna2ctl.py --map)", (baseName()), (r.count)), 'ok');
  } catch (e) { toast(T('экспорт: ') + e.message, 'err'); }
}
function exportSymFile() {
  const L = [];
  for (const [phys, n] of [...P.ann.labels].sort((a, b) => a[1].localeCompare(b[1]))) L.push(`${n.padEnd(28)} EQU 0x${logicalAddr(phys >> PAGE_SHIFT, phys & (PAGE - 1)).toString(16)}`);
  download(baseName() + '.sym', T('; zxdbg: метки проекта (логические адреса; 2:$c000 = банк)\n') + L.join('\n') + '\n', 'text/plain');
  toast(T("меток в .sym: {0}", (L.length)), 'ok');
}
function exportProject() {
  download(baseName() + '.zxdbg.json', P.ann.toJSON(), 'application/json');
  toast(T('проект экспортирован'), 'ok');
}
function importAnnotations(text, name = '', kind = '') {
  const t = String(text).trim();
  if (!t) return toast(T('файл пуст'), 'err');
  if (t.startsWith('{')) {
    try {
      const other = Annotations.parse(text);
      P.ann.merge(other);
      P.push(); P.markDirty(); scheduleAnalysis();
      emit('ann', P.ann.rev);
      toast(T("проект объединён: меток {0}, комментариев {1}, функций {2}", (other.labels.size), (other.comments.size), (other.functions.size)), 'ok');
    } catch (e) { toast(T('не удалось разобрать проект: ') + e.message, 'err'); }
    return;
  }
  // SkoolKit: skool и ctl — модель записей; ref (настройки skool2html) — только поки
  if (!kind || kind === 'unknown') kind = detectFormat('', new TextEncoder().encode(t)) || '';
  if (kind === 'skool' || kind === 'ctl') return importSkool(kind === 'skool' ? parseSkool(t) : parseCtl(t, { rd: la => S.memAt(S.map[la >> PAGE_SHIFT], la & (PAGE - 1)) }), name);
  if (kind === 'ref') {
    const pok = refToPok(t);
    if (!pok) return toast(T("{0}: в .ref нет поков (это настройки skool2html)", (name)), 'warn');
    emit('pok-file', { name, buf: new TextEncoder().encode(pok) });
    return;
  }
  const r = parseLabels(t);
  const n = importLabels(r.labels);
  let nc = 0;
  for (const c of r.comments) {
    if (!(c.value >= 0)) continue;
    const pg = c.value < 0x4000 ? S.map[0] : c.value < 0x8000 ? 5 : S.map[c.value >> PAGE_SHIFT];
    if (pg === undefined || pg === null) continue;
    try { P.ann.setComment((pg << PAGE_SHIFT) | (c.value & (PAGE - 1)), c.text); nc++; } catch { /* пустой комментарий */ }
  }
  if (nc) annChanged();
  toast(T("{0}меток {1}, комментариев {2}", (name ? name + ': ' : ''), (n), (nc)), 'ok');
}
function editBp(phys) {
  const page = phys >> PAGE_SHIFT, addr = phys & (PAGE - 1);
  const ex = S.bps.find(b => !b.temp && ((b.page << PAGE_SHIFT) | b.addr) === phys);
  modal(T('Брейкпоинт ') + physName(phys), (box, api) => {
    const cond = h('input', { type: 'text', value: ex ? ex.cond || '' : '', placeholder: T('условие (пусто — всегда): a == 3 && (hl >> 8) == 0x5c'), style: { width: '100%' }, spellcheck: 'false' });
    const log = h('input', { type: 'text', value: ex ? ex.log || '' : '', placeholder: T('текст в журнал вместо остановки; {a} {bc} {de} {hl} {ix} {iy} {sp} {pc} подставятся'), style: { width: '100%' }, spellcheck: 'false' });
    const ign = h('input', { type: 'number', value: ex ? ex.ignore || 0 : 0, min: 0, style: { width: '90px' } });
    const row = (label, ctrl, note) => box.append(h('div.row2', {}, h('label', { text: label }), ctrl, note ? h('span.dim', { text: note }) : null));
    row(T('Условие'), cond, T('останавливаться только когда истинно'));
    row(T('Журнал'), log, T('не останавливать, а писать текст'));
    row(T('Пропустить'), ign, T('первые N срабатываний'));
    box.append(h('div.btns', {}, h('button', { type: 'button', text: T('Отмена'), on: { click: () => api.close() } }),
      h('button.pri', { type: 'button', text: ex ? T('Изменить') : T('Поставить'), on: { click: () => {
        api.close();
        go('bp', { op: ex ? 'update' : 'add', id: ex && ex.id, page, addr, cond: cond.value.trim() || null, log: log.value.trim() || null, ignore: +ign.value || 0 });
      } } })));
    setTimeout(() => cond.focus(), 0);
  });
}

// ==========================================================================================
// модальные окна: настройки, помощь
// ==========================================================================================
function settingsModal() {
  modal(T('Настройки'), (box, api) => {
    const row = (label, ctrl, note) => box.append(h('div.row2', {}, h('label', { text: label }), ctrl, note ? h('span.dim', { text: note }) : null));
    const chk = (key, label, note) => { const c = h('input', { type: 'checkbox', checked: !!settings[key], onchange: () => { settings[key] = c.checked; saveSettings(); } }); row(label, c, note); };
    const lg = h('select', { onchange: () => setUiLang(lg.value) }, ...Object.entries(LANGS).map(([id, name]) => h('option', { value: id, text: name })));
    lg.value = getLang();
    row(T('Язык интерфейса'), lg, T('окна пересоздаются на новом языке; машина и отладка не прерываются'));
    chk('sound', T('Звук (AY и бипер)'), T('нужен жест пользователя для запуска аудио — включите и запустите программу'));
    row(T('Громкость'), h('input', { type: 'range', min: 0, max: 100, value: Math.round(settings.volume * 100), on: { input: e => { settings.volume = +e.target.value / 100; setVolume(settings.volume); }, change: () => saveSettings() } }));
    chk('contention', T('Тактовая модель памяти (contention)'), T('замедление при обращении к видеопамяти и банкам 5/7 — как на настоящем ZX'));
    chk('history', T('Журнал инструкций (обратная отладка)'), T('занимает память: сотни тысяч последних инструкций'));
    chk('profile', T('Профилирование (счётчики попаданий и времени)'), T('тепло строк, горячие точки, статистика вызовов'));
    chk('stopAtFrame', T('Останавливаться в конце каждого кадра при пошаговой отладке'), '');
    chk('ayAddOn', T('AY-3-8910 на 48K (как у большинства эмуляторов)'), T('профиль 48K без AY — снимите'));
    const fs = h('select', { onchange: () => { settings.fontSize = +fs.value; saveSettings(); } }, ...[11, 11.5, 12, 12.5, 13, 13.5, 14, 15, 16].map(v => h('option', { value: v, text: v + ' px' })));
    fs.value = String(settings.fontSize);
    row(T('Размер шрифта'), fs, T('высота строки пересчитывается автоматически'));
    const hx = h('select', { onchange: () => { settings.hexStyle = hx.value; saveSettings(); } }, h('option', { value: '$', text: '$8000' }), h('option', { value: '#', text: '#8000' }), h('option', { value: '0x', text: '0x8000' }), h('option', { value: 'H', text: '8000h' })); hx.value = settings.hexStyle;
    row(T('Формат чисел'), hx, T('во всех окнах и при экспорте'));
    chk('showAuto', T('Автоматические метки sub_XXXX / loc_XXXX'), T('для целей call/jp без имени'));
    chk('beam', T('Луч развёртки на экране'), '');
    chk('openWizard', T('Мастер при открытии файла'), T('снимок, лента, диск, ПЗУ, бинарник: машина, параметры, подготовка к работе; «Открыть с параметрами…» спрашивает всегда'));
    const rc = h('input', { type: 'checkbox', checked: !!settings.resume, onchange: () => { settings.resume = rc.checked; saveSettings(); if (!rc.checked) forgetSession(); } });   // выключили — сохранённый сеанс удаляется: иначе вернётся при повторном включении
    row(T('Восстанавливать сеанс после перезагрузки страницы'), rc, T('память машины, лента, диск и брейкпоинты — как были; дизасемблер встаёт на точку старта. «Файл → Новый сеанс» очищает память'));
    const skipped = () => Object.keys(settings.openWizardSkip || {}).filter(g => settings.openWizardSkip[g]);
    if (skipped().length) row(T('«Больше не спрашивать»'), h('button', { type: 'button', text: T('Сбросить ({0})', (skipped().length)), on: { click: e => { settings.openWizardSkip = {}; saveSettings(); e.target.closest('.row2').querySelector('.dim').textContent = T('сброшено — мастер снова спрашивает для всех файлов'); e.target.disabled = true; } } }),
      T('запомнено для: {0}', (skipped().map(groupGen).join(', '))));
    box.append(h('div.btns', {}, h('button', { type: 'button', text: T('Готово'), on: { click: () => api.close() } })));
  }, true);
}
function helpModal() {
  modal(T('Клавиши и помощь'), (box) => {
    const keys = [
      [T('Отладка'), null], ['F5', T('запуск / пауза')], [T('F11 или F7'), T('шаг внутрь')], [T('F10 или F8'), T('шаг через')], ['⇧F11 / ⇧F8', T('выход из подпрограммы')], ['Ctrl+F11', T('до конца кадра')], ['Ctrl+F10', T('до прерывания INT')],
      ['Ctrl+B', T('шаг назад')], ['Ctrl+⇧B', T('шаг назад через')], ['Ctrl+R', T('назад к предыдущей остановке')], ['⇧F10', T('запуск до строки курсора')], ['F9', T('брейкпоинт на строке')], ['Ctrl+⇧R', T('Сброс машины')], ['Ctrl+⇧M', T('NMI (кнопка MAGIC)')],
      [T('Дизасемблер (курсор в окне)'), null], [T('G или Ctrl+G'), T('перейти к адресу / метке')], ['Enter', T('следовать за переходом')], ['Alt+← / Alt+→', T('история навигации')], [T('; (Ж)'), T('комментарий к строке')],
      [T(': (Ж)'), T('метка для строки')], ['Ctrl+E', T('правка байтов')], ['A', T('ассемблировать на месте')], ['C / D / U', T('считать кодом / данными / сбросить')], ['Ctrl+I', T('ИИ: что делает эта функция')],
      ['Ctrl+P', T('псевдокод функции')], ['Space', T('шаг внутрь')],
      [T('Вид кода блоками (граф базовых блоков)'), null], ['⇧G', T('граф / листинг')], [T('двойной щелчок по цели перехода'), T('перейти; в другую функцию — показать её граф')], [T('двойной щелчок по шапке блока'), T('открыть блок в листинге')],
      ['↑ ↓ PgUp PgDn Home End', T('курсор по строкам графа')], [T('Ctrl+колесо, − / +, кнопка с процентами'), T('масштаб (кнопка с процентами — 100 %)')], [T('«вписать»'), T('показать весь граф')], [T('перетаскивание фона, средняя кнопка'), T('прокрутка')], [T('обзор справа внизу'), T('щелчок или перетаскивание — перемещение по графу')],
      [T('зелёное ребро'), T('условие выполнено (по текущим флагам)')], [T('красное ребро'), T('условие не выполнено')], [T('синее ребро'), T('безусловный переход')], [T('бирка под блоком'), T('переход вне функции — двойной щелчок переходит к цели')],
      [T('Окна'), null], [T('перетаскивание вкладки'), T('между панелями; за пределы панелей — плавающее окно; к краю — половина экрана')],
      [T('заголовок плавающего окна'), T('перетаскивание; двойной щелчок — развернуть; кнопки в заголовке: прозрачность, поверх всех, развернуть, в док, закрыть')],
      ['Ctrl+K', T('палитра команд (все действия с поиском)')], ['Ctrl+S / Ctrl+⇧S', T('снимок .sna / .z80')], ['Ctrl+O', T('открыть файлы (.sna .z80 .szx .tap .tzx .pzx .trd .scl .sym .lst .rom .pok)')],
      [T('Проект'), null], [T('метки, комментарии, имена функций'), T('сохраняются рядом со снапшотом: <имя>.zxdbg.json — автоматически')],
    ];
    const dl = h('dl.kv');
    for (const [k, v] of keys) {
      if (v === null) { dl.append(h('dt', { text: k, class: 'hd' })); continue; }
      dl.append(h('dt', { text: k }), h('dd', { text: v }));
    }
    box.append(dl, h('div.note', { text: T('Отладчик работает целиком в браузере: ядро Z80 и машина — в Web Worker, окно не подтормаживает. ИИ — через локальный сервер (Ollama / LM Studio — данные не покидают компьютер; облачные провайдеры — по вашему ключу).') }),
      h('div.about', { html: `<b>zxdbg</b> v${esc(VERSION)} · <a href="https://github.com/LazyInvestor/zxdbg" target="_blank" rel="noopener">GitHub</a> · MIT` }));
  }, true);
}

// ==========================================================================================
// хоткеи
// ==========================================================================================
function isTyping(e) {
  const t = e.target;
  return !!t && ((t.tagName === 'INPUT' && !/^(checkbox|radio|range|file|button)$/.test(t.type)) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}
function wireHotkeys() {
  document.addEventListener('keydown', e => {
    const c = e.ctrlKey || e.metaKey, code = e.code;
    if (code === 'Escape') { closeModal(); hideMenu(); return; }     // до проверки «идёт ввод»: Esc закрывает окно и из поля настроек/перехода
    if (isTyping(e)) return;
    if (code === 'F5') { e.preventDefault(); toggleRun(); }
    else if (code === 'F11' || code === 'F7') { e.preventDefault(); if (e.shiftKey) go('step', { kind: 'out' }); else if (c) go('step', { kind: 'frame' }); else go('step', { kind: 'into' }); }
    else if (code === 'F10' || code === 'F8') { e.preventDefault(); if (e.shiftKey) runToCursor(); else if (c) go('step', { kind: 'int' }); else go('step', { kind: 'over' }); }
    else if (code === 'F6') { e.preventDefault(); go('step', { kind: 'frame' }); }
    else if (code === 'F9') { e.preventDefault(); toggleBpCursor(); }
    else if (c && code === 'KeyB') { e.preventDefault(); go('step', { kind: e.shiftKey ? 'backover' : 'back' }); }
    else if (c && code === 'KeyR') { e.preventDefault(); if (e.shiftKey) resetMachine(); else go('step', { kind: 'backrun' }); }
    else if (c && code === 'KeyM' && e.shiftKey) { e.preventDefault(); go('nmi'); }
    else if (c && code === 'KeyS') { e.preventDefault(); if (e.shiftKey) saveZ80(true).catch(er => toast(er.message, 'err')); else saveSna().catch(er => toast(er.message, 'err')); }
    else if (c && code === 'KeyO') { e.preventDefault(); pickFiles(); }
    else if (c && code === 'KeyG') { e.preventDefault(); focusGoto(); }
    else if (c && code === 'KeyK' || c && code === 'KeyP' && e.shiftKey) { e.preventDefault(); palette(); }
    else if (c && code === 'KeyI') { e.preventDefault(); emit('ai-analyze', cursorPhys()); }
    else return;
  });
}
// ==========================================================================================
// перетаскивание файлов
// ==========================================================================================
let dragDepth = 0;
function wireDnd() {
  const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  addEventListener('dragenter', e => { if (hasFiles(e)) { dragDepth++; $('#drop-file').classList.remove('hidden'); } });
  addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop-file').classList.add('hidden'); } });
  const inp2 = $('#file-input2');
  if (inp2) inp2.addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) loadFiles(fs, { loadBin: true }); });
  addEventListener('drop', e => {
    e.preventDefault(); dragDepth = 0; $('#drop-file').classList.add('hidden');
    const fs = [...((e.dataTransfer && e.dataTransfer.files) || [])];   // копия: сам список живой и живёт только на время события
    if (fs && fs.length) loadFiles(fs, { loadBin: true });
  });
}

// ==========================================================================================
// связывание событий
// ==========================================================================================
function runAi(phys) {
  if (phys === undefined || phys === null || !(phys >= 0)) { toast(T('поставьте курсор на инструкцию внутри функции'), 'err'); return; }
  const v = WM.ofType('ai')[0] || WM.open('ai');
  if (v && v.run) v.run(phys);
}
function wireEvents() {
  // отладчик → окна
  on('state', () => { followProject(); WM.broadcast('state'); updateStatus(); updateToolbar(); WM.tickTitles(); scheduleSessionSave(); });
  on('frame', () => { WM.broadcast('frame'); updateStatus(); });
  on('analysis', res => WM.broadcast('analysis', res));
  on('load', r => { WM.broadcast('load', r); updateStatus(true); updateToolbar(); fillMachines(); if (P.path) localStorage.setItem('zxdbg.lastProject', P.path); if (S.snapPath) localStorage.setItem('zxdbg.lastSnap', S.snapPath); if (!r.restored) scheduleSessionSave(); });
  on('settings', () => { WM.broadcast('settings'); updateToolbar(); });
  on('ann', rev => WM.broadcast('ann', rev));
  on('ann-loaded', () => WM.broadcast('ann-loaded'));
  on('ann-state', () => updateStatus(true));
  on('ai-progress', () => { updateStatus(); updateAiIndicators(); WM.broadcast('ai-progress'); });
  on('ai-stream', () => updateAiIndicators());
  on('layout-restored', () => { WM.globalOpacity(settings.opacity); updateToolbar(); });
  // окна → действия (работают и при закрытых окнах-источниках)
  on('ai-analyze', phys => runAi(phys));
  on('ai-bank', page => aiAnalyzeAll({ pages: page === undefined || page === null ? undefined : [page] }));
  on('ai-bank-pc', () => aiAnalyzeAll({ pages: [S.page] }));
  on('ai-all', () => aiAnalyzeAll({}));
  on('ai-accept', phys => { aiAccept(phys); toast(T('предложение ИИ принято — имя стало меткой')); });
  on('ai-reject', phys => { aiReject(phys); toast(T('предложение ИИ отклонено')); });
  on('open-ai', () => WM.open('ai'));
  on('open-journal', () => { const v = WM.ofType('functions')[0] || WM.open('functions'); if (v && v.showJournal) v.showJournal(); WM.focus(v); });    // итоговый тост: «Журнал»
  on('ann-import', ({ text, buf, kind, name }) => importAnnotations(text !== undefined ? text : new TextDecoder().decode(buf), name, kind));
  on('ann-file', ({ buf, text, name, kind }) => { if (kind === 'map') return importCodeMap(buf, name); importAnnotations(text !== undefined ? text : new TextDecoder().decode(buf), name, kind); });
  on('pok-file', ({ buf }) => { if (WM.ofType('files').length) return; const v = WM.open('files'); if (v) v.loadPok(buf); });   // окно «Файлы» уже открыто — оно само слушает событие
  on('export-asm', ({ pages }) => exportAsm(pages));
  on('export-sym', exportSymFile);
  on('export-codemap', exportCodeMap);
  on('export-project', exportProject);
  on('bp-edit', editBp);
  on('raster-bp', () => prompt2(T('Остановиться на строке развертки (0…') + (S.lines - 1) + ')', String(Math.round(S.beamRow || 0)), v => { const n = parseInt(v, 10); if (n >= 0 && n < S.lines) go('raster', { line: n, off: 0 }); else toast(T('строка от 0 до ') + (S.lines - 1), 'err'); }, T('номер строки')));
  on('functions-show', phys => { const v = WM.open('functions', { phys }); if (v && v.select) v.select(phys); });
  on('focus-goto', focusGoto);
  on('pick-files', () => pickFiles());
  on('media-inserted', ({ tab }) => WM.open('files', { tab }));     // вставленная лента/диск показаны, а не только объявлены тостом
  on('pick-rom', () => pickFiles('.rom'));
  on('bin-file', ({ name, buf }) => loadBinToMem(name, new Uint8Array(buf)));
  on('file-menu', ({ path, name, x, y }) => showMenu([
    { label: T('Открыть'), on: () => { const v = WM.ofType('files')[0] || WM.open('files'); if (v) v.openPath(path, name, false); } },
    { label: T('Открыть с параметрами…'), on: () => { const v = WM.ofType('files')[0] || WM.open('files'); if (v) v.openPath(path, name, false, { wizard: true }); } },
    { label: T('Загрузить как снимок (.sna/.z80/.szx)'), on: () => loadSnapshot({ name, path }).catch(er => toast(er.message, 'err')) },
    { label: T('Импортировать метки / аннотации'), on: () => fetch(fpath(path), { cache: 'no-store' }).then(r => r.text()).then(t => importAnnotations(t, name)).catch(er => toast(er.message, 'err')) },
    { sep: true },
    { label: T('Скопировать путь'), on: () => navigator.clipboard.writeText(path) },
  ], x, y));
  const paneMenu = g => {
    const add = g && g.el ? g.el.querySelector('.tabs .add') : null;
    const r = add ? add.getBoundingClientRect() : { left: innerWidth / 2, top: 60, width: 0, height: 0 };
    showMenu([...windowMenu(), { sep: true }, ...Object.entries(PRESETS).map(([k, p]) => ({ label: T('Раскладка: ') + T(p.name), on: () => setLayout(k) }))], r.left + r.width / 2, r.top + r.height + 4);
  };
  on('pane-add', paneMenu);
  on('open-menu', paneMenu);
}
// системное меню браузера (Назад, Перезагрузить, Перевести…) в отладчике лишнее: у каждой области своё меню, и при
// наложении оно закрывало наше. Оставляем его там, где оно полезно: в полях ввода, при выделенном тексте
// (чтобы работало «Копировать») и с зажатым Alt
function wireNativeMenu() {
  const editable = t => !!t && (t.isContentEditable || !!(t.closest && t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')));
  addEventListener('contextmenu', e => {
    if (e.defaultPrevented || e.altKey || editable(e.target)) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed) { const n = sel.anchorNode, el = n && (n.nodeType === 1 ? n : n.parentElement); if (!editable(el)) return; }
    e.preventDefault();
  });
}
addEventListener('beforeunload', () => { if (P.state === 'dirty') P.save(); });

// ==========================================================================================
// запуск
// ==========================================================================================
async function autoLoad() {
  // адрес строки запроса (?sna=…&sym=…&lst=… от run.sh) важнее конфигурации сервера
  const q = new URLSearchParams(location.search);
  const rel = q.get('sna') || config.sna;
  if (!rel) return false;               // явного файла нет — страницу открывает сохранённый сеанс (resumeSession)
  const cands = [{ rel, sym: q.get('sym') || config.sym || null, lst: q.get('lst') || config.lst || null }];
  // run.sh считает путь относительно корня своего сервера; если порт уже занят сервером с другим корнем,
  // файла там нет — тогда открываем последний проект (и поправляем адрес, чтобы перезагрузка находила его же)
  // lastSnap — путь снимка на сервере (lastProject — файл аннотаций, его может ещё не быть)
  const last = localStorage.getItem('zxdbg.lastSnap') || (localStorage.getItem('zxdbg.lastProject') || '').replace(/\.zxdbg\.json$/, '');
  if (last && last !== rel) cands.push({ rel: last, sym: null, lst: null, fallback: true });
  for (const c of cands) {
    try { const h = await fetch(fpath(c.rel), { method: 'HEAD', cache: 'no-store' }); if (!h.ok) throw new Error('HTTP ' + h.status); }
    catch (e) { if (!c.fallback) toast(T("{0} не найден на сервере ({1}){2}", (c.rel), (e.message), (last ? T(' — открываю последний проект') : '')), 'err'); continue; }
    const name = c.rel.split('/').pop();
    let symPath = c.sym, lstPath = c.lst;
    if (!symPath && !lstPath) {
      for (const s of siblingCandidates(c.rel)) {
        for (const k of ['symPath', 'lstPath']) {
          try { const r = await fetch(fpath(s[k]), { method: 'HEAD' }); if (r.ok) { if (k === 'symPath') symPath = s.symPath; else lstPath = s.lstPath; } } catch { /* нет файла */ }
        }
        if (symPath || lstPath) break;
      }
    }
    try {
      await loadSnapshot({ name, path: c.rel, symPath, lstPath });
      if (c.fallback) { const u = new URL(location.href); for (const k of ['sym', 'lst']) u.searchParams.delete(k); u.searchParams.set('sna', c.rel); history.replaceState(null, '', u); }
      return true;
    } catch (e) { toast(T('не загрузил ') + name + ': ' + e.message, 'err'); }
  }
  return false;
}
// язык интерфейса: словарь общий с worker'ом; окна пересоздаются (их панели собраны в конструкторах), статический HTML переводится на месте
function setUiLang(lang) {
  if (!setLang(lang)) return;
  settings.lang = lang; localStorage.setItem('zxdbg.settings', JSON.stringify(settings));   // без события settings: его обработчики перерисовывают старое
  send('lang', { lang }).catch(() => {});
  hideMenu(); hideTip(); closeModal();
  document.title = T('zxdbg — дизасемблер и отладчик ZX Spectrum в браузере');
  translateDom(document.body);
  buildToolbar(); fillMachines();                     // панель пересоздана: список моделей и слайдер прозрачности — заново
  ui.op.value = String(Math.round(settings.opacity * 100));
  updateToolbar(); updateStatus(true);
  WM.restore(WM.spec());
}
async function main() {
  document.title = T('zxdbg — дизасемблер и отладчик ZX Spectrum в браузере');
  translateDom(document.body);                     // статический текст index.html
  buildToolbar(); buildStatus();
  let fitTmr = null;
  addEventListener('resize', () => { clearTimeout(fitTmr); fitTmr = setTimeout(fitToolbar, 60); });
  // шрифты грузятся после первой раскладки: ширина подписей меняется — подгоняем ещё раз
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => setTimeout(fitToolbar, 50));
  new MutationObserver(() => fitToolbar()).observe($('#toolbar'), { childList: true, subtree: true, characterData: true });
  WM.init($('#workspace'));
  wireHotkeys(); wireDnd(); wireEvents(); wireNativeMenu();
  WM.globalOpacity(settings.opacity);
  ui.op.value = String(Math.round(settings.opacity * 100));
  let booted = false;
  try { await boot(); booted = true; }
  catch (e) { toast(T('ядро не запустилось: ') + e.message + T(' — обновите страницу'), 'err'); console.error(e); }
  fillMachines();
  updateStatus(true);
  WM.load();
  if (booted) refreshState().catch(e => console.error(e));     // свежий старт без снимка: ПЗУ с метками и регистры — сразу, а не после первой остановки
  setInterval(() => WM.tickTitles(), 1500);
  // сервер обновили, а вкладка осталась на старом коде (⌘R забыли) — раз в минуту сверяем версию и предлагаем перезагрузить
  setInterval(async () => {
    try {
      const m = /VERSION = '([^']+)'/.exec(await (await fetch('js/version.js', { cache: 'no-store' })).text());
      if (!m || m[1] === VERSION || ui.verToast) return;
      const t = ui.verToast = toast(T('сервер уже отдаёт zxdbg {0}, а вкладка работает на {1} — перезагрузите страницу', (m[1]), (VERSION)), 'ok', 3600000);
      t.classList.add('act');
      t.append(h('button', { type: 'button', text: T('Перезагрузить'), class: 'pri', on: { click: () => location.reload() } }));
    } catch { /* сервер недоступен (открыто с диска) — сверять не с чем */ }
  }, 60000);
  // файл из адреса строки (run.sh) важнее; иначе — сеанс с прошлого раза: машина, носители, брейкпоинты; дизасемблер — на точке старта
  if (booted && !(await autoLoad())) await resumeSession();
  setInterval(() => { if (S.running && S.loadedInfo) scheduleSessionSave(); }, 1500);      // на ходу сеанс обновляется, чтобы перезагрузка не теряла прогресс
}
window.zxdbgWM = WM;          // для диагностики из консоли

main();
