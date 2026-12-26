// Мастер открытия файла — «подготовка к работе»: файл и машина → подготовка → выполнение. Показывается для файлов,
// о которых есть что спросить (js/openplan.js): у снимка — модель, у ленты и диска — грузить или только вставить,
// у ПЗУ — слот, у бинарника — адрес; затем — что сделать после загрузки (анализ, прогон, ИИ, окна). Описание файла
// считает ядро (peek), план собирает planActions; здесь рисунок шагов и исполнитель, который зовёт готовые шаги
// ядра (loadSnapshot, insertTapeFile…), не дублируя их.
import { S, P, settings, h, on, emit, modal, toast, send, hex, pageShort, PAGE, PAGE_SHIFT, physOf, annChanged, loadSnapshot, insertTapeFile, insertDiskFile, loadRomFile, loadBinAt, waitState, requestAnalysis, resolveAddr, itemText, itemBuf, saveSettings } from './core.js';
import { groupName, groupGen, defaultModelFor, modelIssues, planActions, sizeText, openLabel, tapeReport } from '../openplan.js';
import { basicError } from '../basic.js';
import { T } from '../i18n.js';
import { WM } from './wm.js';
import { AI, aiAnalyzeAll, aiAcceptAll, aiStatus } from './ai.js';
import { gotoPhys } from './views/lists.js';

const ROM_SLOTS = ['48', '128', '128s', 'trdos', 'pentagon', 'plus3', '3dos', '3basic', 'scorp-svc'];
const TAPE_WAIT_MS = 240000;                              // лента грузится с ~57-кратным ускорением: хватает на несколько часов записи
const TAPE_TAIL_FRAMES = 60;                              // после конца ленты — ещё столько кадров: ROM дописывает последний блок, USR начинает работать
const VIEWS = [['functions', () => T('функции')], ['screen', () => T('экран')], ['basic', () => 'BASIC'], ['decompile', () => T('псевдокод функции под PC')], ['hot', () => T('горячие точки')]];
const ROW_ICON = { wait: '·', run: '◌', ok: '✓', err: '✗', skip: '–' };

const hdrType = c => c === 0 ? T('программа') : c === 1 ? T('числовой массив') : c === 2 ? T('символьный массив') : c === 3 ? T('код') : '#' + c;
const fileType = t => t === 'B' ? 'BASIC' : t === 'C' ? 'CODE' : t === '#' ? T('массив') : t === 'M' ? T('экран') : t === 'D' ? T('каталог') : String(t);
const durText = ms => { const s = Math.round(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const hdrExtra = hd => hd.typeCode === 0 && hd.param1 ? T(', автозапуск {0}', (hd.param1)) : hd.typeCode === 3 ? T(', старт {0}', (hex(hd.start))) : '';

// промис с планом { used, run } или null (отменён/закрыт). run() исполняет план и показывает ход в том же окне;
// used — соседние файлы (.sym/.lst), которые мастер уже учёл: openItems их не применяет повторно
export function openWizard(item, { companions = [] } = {}) {
  return new Promise(async resolve => {
    let desc;
    try {
      if (!item.buf) item.buf = await itemBuf(item);      // дальше каждый шаг берёт байты из item
      desc = await send('peek', { name: item.name, data: item.buf });
      S.models = (await send('machine', { model: 'list' })).models || S.models;
    } catch (e) { toast(T('не открыл {0}: {1}', (item.name), (e.message)), 'err'); return resolve(null); }
    if (!desc || !desc.group) return resolve(null);       // спросить не о чем

    const cur = (S.profile && S.profile.id) || '';
    const def = defaultModelFor(desc, cur, S.models);
    const modelName = id => (S.models.find(m => m.id === id) || {}).name || id;
    const symC = companions.filter(c => c.kind === 'sym'), lstC = companions.filter(c => c.kind === 'lst');
    const codeFiles = (desc.files || []).filter(f => f.type === 'C' || f.type === 'M');
    const st = {
      step: 0, model: desc.group === 'snapshot' ? 'auto' : def.id,
      tape: 'load', tapeFrom: 0, waitTape: true, disk: 'boot', diskFile: codeFiles.length ? codeFiles[0].index : -1,
      romSlot: desc.slot || '', romReset: true, binAddr: '$' + S.pc.toString(16), binCode: true, take: new Set([...symC, ...lstC]),
      analysis: true, run: false, runTouched: false, frames: 300, ai: false, aiPages: 'pc', aiLimit: 20,
      open: { functions: true, screen: false, basic: false, decompile: false, hot: false },
      skip: false, actions: [], status: {}, started: false, done: false, stop: false, aiTaken: false,
    };
    const opts = () => {
      const o = { model: st.model, modelName: modelName(st.model), current: cur };
      if (desc.group === 'snapshot') { o.sym = symC.some(c => st.take.has(c)); o.lst = lstC.some(c => st.take.has(c)); }
      else if (desc.group === 'tape') { o.tape = st.tape; o.tapeFrom = st.tapeFrom; if (st.tape === 'load' && st.waitTape) o.waitTape = true; }
      else if (desc.group === 'disk') o.disk = st.disk === 'file' && st.diskFile >= 0 ? st.diskFile : st.disk === 'file' ? 'insert' : st.disk;
      else if (desc.group === 'rom') o.rom = { slot: st.romSlot.trim(), reset: st.romReset };
      else if (desc.group === 'bin') o.bin = { addr: st.binAddr, code: st.binCode };
      if (!o.waitTape && wantRun() && st.frames > 0) o.run = { frames: st.frames };
      o.analysis = st.analysis;
      if (st.ai) o.ai = { pages: st.aiPages, limit: st.aiLimit };
      o.open = VIEWS.map(v => v[0]).filter(k => st.open[k]);
      return o;
    };
    const wantRun = () => st.runTouched ? st.run : desc.group === 'disk' && st.disk === 'boot';   // старт с дискеты идёт бесконечно — его останавливаем прогоном
    // чего не хватает, чтобы идти дальше: пустой слот ПЗУ, адрес бинарника, который не разбирается
    const blocked = () => {
      if (desc.group === 'rom' && !st.romSlot.trim()) return T('укажите слот ПЗУ');
      if (desc.group === 'bin' && !resolveAddr(st.binAddr)) return T('не понял адрес: {0}', (st.binAddr));
      return null;
    };

    let mapi = null, body = null, rowsEl = null, logEl = null, offLog = null, logT0 = '', lastFuncs = null, runP = null, settled = false, report = null;   // report — итог загрузки с ленты; logEl — журнал шага ИИ
    const ui = {};                                         // элементы, которые обновляются на месте, без перерисовки (не терять фокус в поле)
    const offs = [];
    const off = f => offs.push(f);
    const mo = new MutationObserver(() => { if (!st.started && document.getElementById('modal').classList.contains('hidden')) settle(null); });   // окно скрыли без нас (смена языка) — это отмена
    const settle = v => { if (settled) return; settled = true; for (const u of offs.splice(0)) u(); mo.disconnect(); resolve(v); };
    const progress = (a, text) => { if (st.status[a.id]) { st.status[a.id].text = text; if (rowsEl) rowsEl.replaceChildren(...rows()); } };

    // прогнать N кадров без ограничения темпа и встать (темп потом как был)
    const runFrames = async n => {
      const speed = S.speed || 100;
      await send('speed', { v: 0 });
      try {
        await send('runfor', { frames: n });
        await waitState(() => st.stop || S.running, 3000);
        if (!st.stop) await waitState(() => !S.running, 120000);
        if (S.running) { await send('pause'); await waitState(() => !S.running, 5000); }
      } finally { await send('speed', { v: speed }).catch(() => {}); }
    };
    // ---- исполнитель плана: одно действие → строка состояния; ошибка останавливает остаток ----
    const exec = async a => {
      switch (a.id) {
        case 'model':
          if (!S.profile || S.profile.id === a.model) return T('уже текущая');
          await send('machine', { model: a.model });
          await waitState(() => S.profile && S.profile.id === a.model, 8000);
          return (S.profile && S.profile.name) || a.model;
        case 'snapshot': {
          const sc = symC.find(c => st.take.has(c)), lc = lstC.find(c => st.take.has(c));
          await loadSnapshot({ name: item.name, data: item.buf, path: item.path,
            sym: sc ? await itemText(sc).catch(() => null) : null, lst: lc ? await itemText(lc).catch(() => null) : null,
            model: st.model === 'auto' ? 'auto' : null });
          return T('PC {0} · {1}', (hex(S.pc)), ((S.profile && S.profile.name) || ''));
        }
        case 'insert':
          if (desc.group === 'tape') {
            const r = await insertTapeFile(item, { load: false, quiet: true });
            emit('media-inserted', { tab: 'tape' });
            return T('{0} блоков · {1}', (r.tape ? r.tape.blocks : 0), (r.tape ? durText(r.tape.totalMs) : '—'));
          }
          { const r = await insertDiskFile(item, { boot: false, quiet: true });
            emit('media-inserted', { tab: 'disk' });
            return r.disk && r.disk.bootLine ? T('{0} · {1}', (r.disk.name), (T('автозапуск: {0}', (r.disk.bootLine)))) : (r.disk ? r.disk.name : item.name); }
        case 'tape-load': {
          const r = await send('tape', { op: 'load', i: a.from || 0 });
          if (r.tape) { S.tape = r.tape; S.tapeInfo = r.tapeInfo || S.tapeInfo; }
          return a.from ? T('машина сброшена, LOAD "" набран, лента играет с блока #{0}', (a.from)) : T('машина сброшена, LOAD "" набран, лента играет');
        }
        case 'disk-boot': {
          const r = await send('disk', { op: 'boot' });
          if (r.disk) S.disk = r.disk;
          return T('машина погнана с дискеты');
        }
        case 'disk-file': {
          const r = await send('disk', { op: 'load', i: a.file });
          if ((desc.files[a.file] || {}).type === 'C') markCode(r.start, r.length);   // код-файл — как бинарник «считать кодом»: анализ начнёт отсюда
          return T('{0} → {1}, {2} байт{3}', (r.name), (hex(r.start)), (r.length), ((desc.files[a.file] || {}).type === 'C' ? T(' · размечено как код') : ''));
        }
        case 'rom': { const slot = await loadRomFile(item, { slot: st.romSlot.trim() || undefined, reset: a.reset, quiet: true }); return T('слот «{0}»{1}', (slot), (a.reset ? T(' · машина перезапущена') : '')); }
        case 'bin': {
          const r = await loadBinAt(item.name, new Uint8Array(item.buf), st.binAddr, { code: a.code, quiet: true });
          if (!r) throw new Error(T('не понял адрес: {0}', (st.binAddr)));
          return T('{0} · {1} байт{2}', (pageShort(r.page) + ':' + hex(r.addr)), (item.buf.byteLength), (a.code ? T(' · размечено как код') : ''));
        }
        case 'wait-tape': {
          const u = on('state', () => { if (S.tape) progress(a, T('блок {0} из {1}', (Math.min(S.tape.blocks, S.tape.block + 1)), (S.tape.blocks))); }); off(u);
          let ended = true;
          try { ended = await waitState(() => st.stop || !!(S.tape && !S.tape.playing), TAPE_WAIT_MS); } finally { u(); }
          if (S.running) await send('pause');
          await waitState(() => !S.running, 5000);
          if (st.stop) throw new Error(T('остановлено'));
          if (!ended) throw new Error(T('лента не доиграла за {0} с — машина остановлена', (TAPE_WAIT_MS / 1000)));
          if (!st.stop) await runFrames(TAPE_TAIL_FRAMES);   // последнему блоку — додекодироваться и записаться, программе — начать работать
          if (st.stop) throw new Error(T('остановлено'));
          if (P.loading) await P.loading;                     // пометки блоков — в проект этой ленты, а не прежней программы
          report = collectTape();
          return T('прочитано блоков: {0} · {1}', (report.items.length), (machineText(report)));
        }
        case 'run': {
          await runFrames(a.frames);
          if (st.stop) throw new Error(T('остановлено'));
          if (P.loading) await P.loading;
          if (desc.group === 'tape') report = collectTape();
          return T('PC {0} · {1}', (hex(S.pc)), (S.detail || T('остановлено')));
        }
        case 'analysis': {
          await requestAnalysis(S.map);
          const r = await send('funcs', { op: 'list' });   // список по всем банкам заодно строит страницы программы в каждом
          lastFuncs = r.funcs || [];
          return T('функций: {0}', (lastFuncs.length));
        }
        case 'ai': {
          // банк программы — где начинается её код (точка старта): после загрузки PC часто стоит в ПЗУ, а не в программе
          const pg = S.entry && S.entry.page < S.romBase ? S.entry.page : S.pcPhys >> 14;
          const u = on('ai-progress', () => { const s = aiStatus(); if (s) progress(a, T('{0} из {1}{2}{3}', (s.done), (s.total), (AI.failed ? T(' · ошибок {0}', (AI.failed)) : ''), (s.what ? ' · ' + s.what : ''))); }); off(u);
          let r;
          try { r = await aiAnalyzeAll({ pages: a.pages === 'pc' ? [pg] : null, maxUnits: a.max }); } finally { u(); }
          // разбор не запущен (нет модели, нечего разбирать) — не «✓ разобрано 0», а ✗ с причиной; остальные шаги идут дальше
          if (!r || r.why) return { err: r ? r.why : T('разбор не запущен') };
          return T('разобрано {0}{1} · предложений: {2}', (r.ok), (r.failed ? T(', ошибок {0}', (r.failed)) : ''), (P.ann.aiPending()));
        }
        case 'open': {
          // после загрузки показать точку старта программы, а не редактор BASIC: её знает ядро (S.entry — вход USR, первая команда в ОЗУ
          // или первый код-блок); иначе — как в отчёте (PC в коде, вход USR, код-блок)
          const t = S.entry || (report && report.target), focus = t ? physOf(t.page, t.addr) : null;
          openViews(a.views, focus);
          if (focus !== null) gotoPhys(focus);
          return focus === null ? '' : T('показано: {0}', (pageShort(t.page) + ':' + hex(t.addr)));   // названия окон уже в заголовке строки
        }
      }
      return '';
    };
    // байты диапазона — код проекта (логический адрес через текущую карту памяти), как в loadBinAt
    const markCodePage = (page, start, len) => {          // байты блока ленты — код проекта (физический адрес: банк, что был подключён при записи)
      let n = 0;
      const base = physOf(page, start), count = Math.min(len, 0x10000 - start, PAGE - (start & (PAGE - 1)));
      for (let i = 0; i < count; i++) { const phys = base + i; P.ann.data.delete(phys); P.ann.code.add(phys); n++; }
      if (n) annChanged();
    };
    // итог загрузки с ленты: прочитанные блоки, где машина и куда показать; блоки, куда входил USR, — код проекта
    const collectTape = () => {
      const rep = tapeReport(S.tapeInfo && S.tapeInfo.loaded, { pcPage: S.page, pcAddr: S.pc, ramPages: S.ramPages, errNr: S.memAt(5, 0x5C3A) });
      for (const it of rep.items) if (it.entry) markCodePage(it.page, it.start, it.length);
      return rep;
    };
    const machineText = rep => rep.basic === null
      ? T('выполняется код: {0}', (rep.target ? pageShort(rep.target.page) + ':' + hex(rep.target.addr) : hex(S.pc)))
      : rep.basic ? T('BASIC: ошибка {0}', (basicError(rep.basic))) : T('BASIC: приглашение редактора');
    const openViews = (views, focusPhys) => {
      for (const v of views) {
        if (v !== 'decompile') { WM.open(v); continue; }
        WM.ofType('decompile')[0] || WM.open('decompile');
        const pc = focusPhys === undefined || focusPhys === null ? S.pcPhys : focusPhys;
        const f = (lastFuncs || []).find(f => f.entry <= pc && pc < f.end);   // функция под показанным адресом — если анализ её нашёл
        if (f) emit('decompile-show', f.entry);
      }
    };
    // список «что куда загрузилось» под итогом; Basic вернулся в редактор — подсказать, как грузить следующие части
    const tapeSummary = () => report && report.items.length ? h('div.wz-loaded', {},
      h('div.hd', { text: T('загружено с ленты') }),
      h('div.wz-list', { style: { userSelect: 'text', maxHeight: '168px' } }, report.items.map(it => h('div', {},
        h('span', { text: T('#{0} · «{1}» → {2} · {3}', (it.block), (it.name || '?'), (pageShort(it.page) + ':' + hex(it.start)), (sizeText(it.length))) }),
        h('span.dim', { text: ' · ' + hdrType(it.typeCode) + (it.entry ? T(' · точка входа') : '') })))),
      report.basic ? h('div.wz-note', { text: T('программа вернулась в BASIC. Если у ленты есть следующие части — «Файлы и носители» → «Лента» → ▶ у заголовка части: сброс и LOAD "" с этого блока') }) : null) : null;
    const runAll = async () => {
      for (const a of st.actions) {
        if (st.stop) break;
        st.status[a.id] = { state: 'run', text: '' }; render();
        // шаг вернул { err } — сам не сделан (например, ИИ не запущен), но остальные шаги идут дальше
        try { const out = await exec(a); if (out && out.err) { st.status[a.id] = { state: 'err', text: out.err }; st.softErr = true; } else st.status[a.id] = { state: 'ok', text: out || '' }; }
        catch (e) { st.status[a.id] = { state: 'err', text: e.message }; st.hardErr = true; console.error(e); break; }
      }
      for (const a of st.actions) if (st.status[a.id].state === 'wait') st.status[a.id] = { state: 'skip', text: T('пропущено') };
      st.done = true; mapi.lock(false); render();
      if (offLog) { offLog(); offLog = null; }            // журнал шага ИИ больше не обновляется
    };
    const run = () => runP || (runP = runAll());
    const start = async () => {
      st.actions = planActions(desc, opts());
      st.step = 2; st.started = true; mapi.lock(true); logT0 = new Date().toTimeString().slice(0, 8);
      for (const a of st.actions) st.status[a.id] = { state: 'wait', text: '' };
      if (st.skip) { settings.openWizardSkip = { ...(settings.openWizardSkip || {}), [desc.group]: true }; saveSettings(); }
      render();
      settle({ used: new Set([...symC, ...lstC]), run });   // settle отпускает всё, что записано в offs, — журнал подписываем после него
      if (st.actions.some(a => a.id === 'ai')) offLog = on('ai-log', renderWizLog);
      await run();
    };

    // ---- рисунок шагов ----
    const stepsBar = () => h('div.wz-steps', {}, [T('Файл и машина'), T('Подготовка'), T('Выполнение')].map((s, i) =>
      h('div.st' + (i === st.step ? '.cur' : i < st.step ? '.done' : ''), {}, h('i', { text: i < st.step ? '✓' : String(i + 1) }), h('span', { text: s }))));
    const check = (label, get, set, sub) => h('label.wz-opt', {},
      h('input', { type: 'checkbox', checked: get(), onchange: () => { set(); render(); } }),
      h('div', {}, h('span', { text: label }), sub ? h('div.dim', { text: sub }) : null));
    const radio = (name, value, curv, label, sub, on2) => h('label.wz-opt', {},
      h('input', { type: 'radio', name, checked: curv === value, onchange: () => { on2(value); render(); } }),
      h('div', {}, h('span', { text: label }), sub ? h('div.dim', { text: sub }) : null));
    const num = (value, set, min, max, title) => h('input', { type: 'number', min, max, step: 1, value, title, style: { width: '76px' },
      on: { keydown: e => { if (e.key === 'Enter') e.stopPropagation(); }, change: e => { set(Math.max(min, Math.min(max, Math.round(+e.target.value) || min))); render(); } } });   // Enter в числе — не «начать»
    const hd = text => h('div.hd', { text });

    const fileCard = () => {
      const g = desc.group, bits = [];
      if (g === 'snapshot') { bits.push(T('PC {0}', (hex(desc.pc || 0)))); if (desc.ramKb) bits.push(T('{0} КБ ОЗУ', (desc.ramKb))); if (desc.machine) bits.push(desc.machine); if (desc.modelHint) bits.push(T('модель по файлу: {0}', (modelName(desc.modelHint)))); }
      else if (g === 'tape') { bits.push(T('{0} блоков', (desc.blocks)), T('{0} записи', (durText(desc.totalMs || 0)))); if (desc.programs) bits.push(T('программ: {0}', (desc.programs))); }
      else if (g === 'disk') { bits.push(T('файлов: {0}', ((desc.files || []).length))); if (desc.bootLine) bits.push(T('автозапуск: {0}', (desc.bootLine))); if (desc.checksumOk === false) bits.push(T('контрольная сумма не сходится')); }
      else if (g === 'rom') bits.push(T('{0} × 16 КБ', (Math.max(1, Math.round(desc.size / 16384)))));
      if (desc.error) bits.push(desc.error);
      return h('div.wz-file', {},
        h('div.wz-file-h', {}, h('b', { text: desc.name, style: { userSelect: 'text' } }), h('span.badge', { text: groupName(g) }), h('span.dim', { text: (desc.kind || '').toUpperCase() + ' · ' + sizeText(desc.size) })),
        bits.length ? h('div.dim', { text: bits.join(' · ') }) : null);
    };
    const fileParams = () => {
      const g = desc.group;
      if (g === 'snapshot') {
        const list = [...symC.map(c => [c, T('метки')]), ...lstC.map(c => [c, T('листинг')])];
        const tog = c => { if (st.take.has(c)) st.take.delete(c); else st.take.add(c); };
        return [hd(T('вместе со снимком')),
          list.length ? list.map(([c, what]) => check(T('{0} — {1}', (c.name), (what)), () => st.take.has(c), () => tog(c)))
                      : h('div.dim', { text: T('файлов меток и листинга рядом нет') })];
      }
      if (g === 'tape') {
        const parts = (desc.from || []).filter(b => b.index > 0);        // многочастная лента: следующая часть грузится с её заголовка; блок #0 и есть начало
        return [hd(T('что делать с лентой')),
          radio('wz-tape', 'load', st.tape, T('загрузить — LOAD "" с клавиатуры, лента с начала'), T('машина сбрасывается; грузит без ограничения темпа'), v => st.tape = v),
          radio('wz-tape', 'insert', st.tape, T('только вставить'), T('машина не трогается — загрузите сами'), v => st.tape = v),
          st.tape === 'load' && parts.length ? h('div.wz-from', {},
            h('span', { text: T('грузить с блока') }),
            h('select', { onchange: e => { st.tapeFrom = +e.target.value; render(); } },
              h('option', { value: 0, selected: st.tapeFrom === 0, text: T('с начала ленты') }),
              parts.map(b => h('option', { value: b.index, selected: st.tapeFrom === b.index, text: `#${b.index} · ${hdrType(b.typeCode)}${b.name ? ' «' + b.name + '»' : ''}` })))) : null,
          desc.headers && desc.headers.length ? [hd(T('заголовки')), h('div.wz-list', { style: { userSelect: 'text' } }, desc.headers.slice(0, 8).map(b =>
            h('div', { text: T('#{0} · {1}{2} · {3} байт{4}', (b.index), (hdrType(b.typeCode)), (b.name ? ' «' + b.name + '»' : ''), (b.length), (hdrExtra(b))) })))] : null];
      }
      if (g === 'disk') return [hd(T('что делать с дискетой')),
        radio('wz-disk', 'boot', st.disk, T('загрузиться с дискеты (TR-DOS)'), T('машина стартует через ПЗУ дисковода'), v => st.disk = v),
        codeFiles.length ? [radio('wz-disk', 'file', st.disk, T('файл с дискеты → в память'), T('код-файл записывается по стартовому адресу; машина не трогается'), v => st.disk = v),
          st.disk === 'file' ? h('select', { onchange: e => { st.diskFile = +e.target.value; render(); } }, codeFiles.map(f => h('option', { value: f.index, selected: f.index === st.diskFile, text: T('{0} · {1} байт · старт {2}', (f.name), (f.length), (hex(f.start))) }))) : null] : null,
        radio('wz-disk', 'insert', st.disk, T('только вставить'), T('машина не трогается'), v => st.disk = v),
        hd(T('каталог')), h('div.wz-list', { style: { userSelect: 'text' } }, (desc.files || []).slice(0, 12).map(f =>
          h('div', { text: T('{0} · {1} · {2} байт{3}', (f.name), (fileType(f.type)), (f.length), (f.type === 'C' ? T(', старт {0}', (hex(f.start))) : f.type === 'B' && f.param1 ? T(', строка {0}', (f.param1)) : '')) })))];
      if (g === 'rom') return [hd(T('куда записать')),
        h('div.wz-opt', {}, h('span', { text: T('слот ПЗУ') }), h('input', { type: 'text', value: st.romSlot, list: 'wz-rom-slots', style: { width: '170px' },
          on: { input: e => { st.romSlot = e.target.value; refresh(); } } }),
          h('datalist', { id: 'wz-rom-slots' }, ROM_SLOTS.map(s => h('option', { value: s })))),
        check(T('перезапустить машину после записи'), () => st.romReset, () => st.romReset = !st.romReset, T('иначе новое ПЗУ вступит в силу при следующем сбросе'))];
      return [hd(T('куда записать')),
        h('div.wz-opt', {}, h('input', { type: 'text', value: st.binAddr, style: { width: '170px' }, on: { input: e => { st.binAddr = e.target.value; refresh(); } } }),
          h('div', {}, h('div.dim', { text: T('$8000, 2:$c000, имя метки') }), h('div.wz-prev.dim', {}))),
        check(T('считать кодом'), () => st.binCode, () => st.binCode = !st.binCode, T('байты размечаются как код — дизасемблер и анализ начнут отсюда'))];
    };
    // что обновляется на месте во время ввода в полях первого шага: подсказка под адресом и кнопка «Далее»
    const refresh = () => {
      const why = blocked();
      if (ui.binPrev) { const r = resolveAddr(st.binAddr); ui.binPrev.textContent = r ? T('→ {0}', (pageShort(r.page) + ':' + hex(r.addr))) : T('не понял адрес'); ui.binPrev.classList.toggle('err', !r); }
      if (ui.next) ui.next.disabled = !!why;
      if (ui.why) ui.why.textContent = why || '';
    };
    const modelCard = (value, title, sub, badges, issues) => h('label.wz-model' + (st.model === value ? '.sel' : ''), {},
      h('input', { type: 'radio', name: 'wz-model', checked: st.model === value, onchange: () => { st.model = value; render(); } }),
      h('div', {}, h('b', { text: title }), sub ? h('div.dim', { text: sub }) : null),
      h('div.wz-badges', {}, badges),
      issues && issues.length ? h('div.wz-issues', {}, issues.map(s => h('div', { text: s }))) : null);
    const modelCards = () => {
      const out = [];
      if (desc.group === 'snapshot') {
        const m = S.models.find(x => x.id === def.id) || null;
        out.push(modelCard('auto', T('по файлу'), def.why === 'file' ? T('в файле: {0}', (modelName(def.id))) : T('файл не указывает модель — останется текущая: {0}', (modelName(cur))),
          [], m && def.why === 'file' ? modelIssues(desc, m) : []));
      }
      for (const m of [...S.models].sort((a, b) => (b.id === cur) - (a.id === cur))) {
        const badges = [];
        if (m.id === cur) badges.push(h('span.badge', { text: T('текущая') }));
        if (m.missing && m.missing.length) badges.push(h('span.badge.err', { text: T('нет: {0}', (m.missing.join(', '))) }));
        else if (m.standIn && m.standIn.length) badges.push(h('span.badge', { text: T('заменитель: {0}', (m.standIn.join(', '))) }));
        else badges.push(h('span.badge.ok', { text: T('ПЗУ ок') }));
        if (desc.group === 'disk') badges.push(m.trdos ? h('span.badge.ok', { text: 'TR-DOS' }) : h('span.badge.err', { text: T('нет дисковода') }));
        out.push(modelCard(m.id, m.name || m.id, T('{0} КБ ОЗУ', (m.ramKb || 0)), badges, st.model === m.id ? modelIssues(desc, m) : []));
      }
      return out;
    };
    const fileStep = () => {
      const step = h('div.wz-cols', {},
        h('div', {}, fileCard(), fileParams(),
          check(T('больше не спрашивать для: {0}', (groupGen(desc.group))), () => st.skip, () => st.skip = !st.skip, T('вернуться к мастеру — «Открыть с параметрами…» или сброс в настройках'))),
        h('div', {}, hd(T('машина')), h('div.wz-models', {}, modelCards())));
      ui.binPrev = step.querySelector('.wz-prev');
      return step;
    };
    const runRow = () => h('div.wz-opt', {},
      h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, h('input', { type: 'checkbox', checked: wantRun(), onchange: () => { st.run = !wantRun(); st.runTouched = true; render(); } }), h('span', { text: T('прогнать') })),
      h('div', {}, h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, num(st.frames, v => { st.frames = v; st.run = true; st.runTouched = true; }, 1, 100000, T('число кадров')), h('span', { text: T('кадров и остановить') })),
        h('div.dim', { text: T('исполнение попадёт в карту кода — анализ увидит, что действительно работает') })));
    const aiBlock = () => {
      const ok = !!settings.ai.model;
      return h('div.wz-ai', {},
        h('label.wz-opt', {}, h('input', { type: 'checkbox', checked: st.ai, disabled: !ok, onchange: () => { st.ai = !st.ai; render(); } }),
          h('div', {}, h('span', { text: T('разобрать функции: имя, псевдокод, назначение') }),
            h('div.dim', { text: ok ? T('до {0} запросов к {1} / {2}', (st.aiLimit), (settings.ai.provider), (settings.ai.model)) : T('модель ИИ не выбрана — окно «ИИ»') }))),
        st.ai && ok ? h('div.wz-ai-opts', {},
          radio('wz-ai-pages', 'pc', st.aiPages, T('банк старта'), T('где начинается код программы — точка старта'), v => st.aiPages = v),
          radio('wz-ai-pages', 'all', st.aiPages, T('все банки'), T('весь найденный код — дольше'), v => st.aiPages = v),
          h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, h('span', { text: T('лимит') }), num(st.aiLimit, v => { st.aiLimit = v; render(); }, 1, 500, T('сколько функций')))) : null);
    };
    const waitTape = desc.group === 'tape' && st.tape === 'load';
    const prepStep = () => h('div.wz-cols', {},
      h('div', {},
        hd(T('после загрузки')),
        check(T('дизасемблирование'), () => st.analysis, () => st.analysis = !st.analysis, T('код и данные, перекрёстные ссылки, функции по всем банкам, эвристические имена')),
        waitTape ? check(T('дождаться конца ленты и остановить машину'), () => st.waitTape, () => st.waitTape = !st.waitTape, T('загрузка идёт с ускорением; машина встанет, когда лента доиграет')) : null,
        !(waitTape && st.waitTape) ? runRow() : null,
        hd(T('ИИ')), aiBlock(),
        hd(T('открыть окна')),
        h('div.wz-views', {}, VIEWS.map(([k, name]) => h('label', {}, h('input', { type: 'checkbox', checked: st.open[k], onchange: () => { st.open[k] = !st.open[k]; render(); } }), ' ' + name())))),
      h('div', {}, hd(T('план')), h('ol.wz-plan', {}, planActions(desc, opts()).map(a => h('li', {}, h('span', { text: a.title }), a.paid ? h('span.badge.ai', { text: T('ИИ') }) : null)))));
    const rows = () => st.actions.map(a => {
      const s = st.status[a.id] || { state: 'wait', text: '' };
      const pct = a.id === 'ai' && s.state === 'run' && AI.total ? Math.round(AI.done / AI.total * 100) : null;
      return h('div.wz-row' + (s.state === 'wait' ? '' : '.' + s.state), {},
        h('i', { text: ROW_ICON[s.state] || '·' }),
        h('div', {}, h('span', { text: a.title }), s.text ? h('div.dim', { text: s.text, style: { userSelect: 'text' } }) : null),
        a.paid ? h('span.badge.ai', { text: T('ИИ') }) : null,
        pct !== null ? h('div.progress', { style: { width: '120px' } }, h('i', { style: { width: pct + '%' } })) : null);
    });
    const summary = () => h('div.wz-sum', {},
      h('span', { text: st.stop ? T('остановлено') : st.hardErr ? T('прервано на ошибке') : st.softErr ? T('готово, но шаг ИИ не выполнен — см. красную строку') : T('готово') }),
      lastFuncs !== null ? T('функций: {0}', (lastFuncs.length)) : null,
      !st.aiTaken && P.ann.aiPending() ? h('button', { type: 'button', text: T('Принять все предложения ИИ ({0})', (P.ann.aiPending())), on: { click: () => { aiAcceptAll(); st.aiTaken = true; render(); } } }) : null);
    const buttons = () => {
      if (st.step === 2) return h('div.btns', {}, st.done
        // машина после подготовки остановлена (дождались конца ленты, прогнали кадры) — предложить пустить: смотреть демо, а не разбирать
        ? [!S.running ? h('button.pri', { type: 'button', text: '▶ ' + T('Запустить машину'), title: T('Машина остановлена — запустить (F5). Клавиатура пойдёт ей, как только окно экрана в фокусе'),
             on: { click: async () => { await send('run').catch(() => {}); mapi.close(); const sv = WM.ofType('screen')[0]; if (sv) WM.focus(sv); } } }) : null,
           h('button', { type: 'button', text: T('Закрыть'), class: S.running ? 'pri' : '', on: { click: () => mapi.close() } })]
        : h('button.danger', { type: 'button', text: T('Остановить'), on: { click: () => { st.stop = true; AI.stop = true; render(); } } }));
      const why = blocked();
      return h('div.btns', {}, h('span.dim', { text: why || '' }), h('button', { type: 'button', text: T('Отмена'), on: { click: () => mapi.close() } }),
        st.step === 1 ? h('button', { type: 'button', text: T('← Назад'), on: { click: () => { st.step = 0; render(); } } }) : null,
        st.step === 0 ? h('button.pri', { type: 'button', text: T('Далее'), disabled: !!why, on: { click: () => { st.step = 1; render(); } } })
                      : h('button.pri', { type: 'button', text: T('Начать'), on: { click: start } }));
    };
    // журнал шага ИИ: строки с момента запуска плана — что запрошено, что ответила модель, почему разбор не запущен
    const renderWizLog = () => {
      if (!logEl) return;
      const stick = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 12;
      logEl.innerHTML = '';
      const lines = AI.log.filter(l => l.t >= logT0);
      if (!lines.length) logEl.append(h('div.l.dim', { text: (st.status.ai || {}).state === 'run' ? T('готовлю список функций…') : T('здесь появятся запросы к модели и её ответы, когда шаг ИИ начнётся') }));
      for (const l of lines.slice(-100)) logEl.append(h('div.l.' + l.kind, { text: `${l.t}  ${l.text}` }));
      if (stick) logEl.scrollTop = logEl.scrollHeight;
    };
    const render = () => {
      if (!body) return;
      ui.binPrev = ui.next = ui.why = null; rowsEl = null; logEl = null;
      const hasAi = st.actions.some(a => a.id === 'ai');
      const main = st.step === 0 ? [fileStep()] : st.step === 1 ? [prepStep()] : [rowsEl = h('div.wz-run', {}, rows()), hasAi ? (logEl = h('div.wz-log.ai-log')) : null];
      if (logEl) renderWizLog();
      if (st.step === 2 && st.done) { const ts = tapeSummary(); if (ts) main.push(ts); main.push(summary()); }
      body.replaceChildren(stepsBar(), ...main, buttons());
      ui.next = body.querySelector('.btns button.pri'); ui.why = body.querySelector('.btns span.dim');
    };

    body = h('div.wz');
    mapi = modal(T('Подготовка к работе'), box => box.append(body), true);
    mapi.onClose(() => settle(null));
    // Enter — дальше (кроме полей со списком подсказок и чисел: там он свой), Esc — отмена; слушаем документ: фокус может быть вне окна
    const onKey = e => {
      if (st.started) return;
      if (e.key === 'Escape') return mapi.close();
      if (e.key !== 'Enter' || st.step > 1 || e.target.tagName === 'TEXTAREA' || (e.target.matches && e.target.matches('input[list], input[type=number]'))) return;
      e.preventDefault();
      if (st.step === 0) { if (!blocked()) { st.step = 1; render(); } } else start();
    };
    document.addEventListener('keydown', onKey); off(() => document.removeEventListener('keydown', onKey));
    mo.observe(document.getElementById('modal'), { attributes: true, attributeFilter: ['class'] });
    render();
    refresh();
  });
}
