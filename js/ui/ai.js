import { T } from '../i18n.js';
// ai.js — ИИ-ассистент: запросы к провайдеру через локальный сервер, разбор функции (крупные — по частям) и всей
// программы по плану, обзор программы, применение предложений к аннотациям проекта (имена, комментарии, переменные).
// План, промпты и разбор ответов — в aicore.js (без DOM).
import { S, P, settings, send, emit, toast, annChanged, requestAnalysis, h, physName, pageShort } from './core.js';
import { FN_SCHEMA, PART_SCHEMA, OVERVIEW_SCHEMA, systemPrompt, systemPromptPart, systemPromptOverview, buildPlan, splitContext, buildPrompt, buildOverviewPrompt, parseJson, normalize, mergePart, overviewOf } from '../aicore.js';

export const AI = {
  busy: false, total: 0, done: 0, ok: 0, failed: 0, current: null, stop: false, phase: 'fn',      // phase: fn | part | overview
  log: [], last: null, on: false, batch: false, overview: null, stopped: false,     // batch — разбор нескольких единиц (журнал в «Функциях» раскрывается сам)
  t0: 0, tokens: 0, elapsed: 0, abort: null, rid: null, stream: null,     // stream — ход текущего запроса {out, think, elapsed} от сервера
};
export const MAX_LINES = 200;                                 // строк листинга в одном запросе (~6 тыс. токенов)
const hex = v => '$' + (v & 0xFFFF).toString(16).padStart(4, '0');

export async function aiModels() {
  const a = settings.ai;
  // ключ — только в теле POST (URL попадает в журналы сервера и истории браузера)
  const r = await fetch('/api/ai/models', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: a.provider, base_url: a.baseUrl || '', api_key: a.key || '' }) });
  return r.json();
}
// «Стоп»: ждём ответ провайдера — abort в браузере и отмена на сервере (тот закрывает соединение с Ollama,
// и модель перестаёт генерировать; без этого следующий запрос ждал бы конца брошенного ответа)
export function aiStop() {
  AI.stop = true;
  const ac = AI.abort, rid = AI.rid;
  if (!ac) return;
  ac.abort();
  if (rid) fetch('/api/ai/cancel', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rid }) }).catch(() => {});
}
// ушли со страницы — не держать модель
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { if (AI.abort) { const rid = AI.rid; AI.abort.abort(); fetch('/api/ai/cancel', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rid }) }).catch(() => {}); } });

// один запрос к провайдеру; schema — JSON-схема ответа (Ollama делает по ней жёсткий формат вывода).
// fatal — ошибка, после которой нет смысла разбирать остальные функции (нет модели, сервера, провайдера);
// aborted — нажали «Стоп»; прочее (испорченный ответ, слишком длинный запрос) — ошибка одной функции
async function chat(system, prompt, { schema = null, temperature = 0.2 } = {}) {
  const a = settings.ai;
  const fatal = e => { e.fatal = true; return e; };
  const aborted = () => { const e = new Error(T('отменено')); e.aborted = true; return e; };
  if (!a.model) throw fatal(new Error(T('не выбрана модель ИИ')));
  const rid = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'r' + Date.now() + Math.random().toString(16).slice(2);
  const ac = new AbortController();
  AI.abort = ac; AI.rid = rid; AI.stream = null;
  // ход ответа: локальная модель может размышлять минутами — раз в секунду спрашиваем сервер, сколько уже пришло
  const poll = setInterval(() => {
    if (a.provider !== 'ollama' || !AI.rid) return;
    // ответ опроса может прийти позже конца запроса — принимаем его, только пока тот же запрос ещё идёт
    fetch('/api/ai/progress?rid=' + encodeURIComponent(rid)).then(r => r.json()).then(p => { if (p && p.ok && AI.rid === rid) { AI.stream = p; emit('ai-stream', p); } }).catch(() => {});
  }, 1000);
  const done = () => { clearInterval(poll); AI.abort = null; AI.rid = null; AI.stream = null; emit('ai-stream', null); };
  let r;
  try {
    r = await fetch('/api/ai', { method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: a.provider, model: a.model, base_url: a.baseUrl || undefined, api_key: a.key || undefined, system, prompt, json: true,
        schema: a.provider === 'ollama' ? schema || null : null, think: a.provider === 'ollama' ? !!a.think : undefined, temperature, rid }) });
  } catch (e) {
    done();
    if (ac.signal.aborted) throw aborted();
    throw fatal(new Error(T('сервер недоступен (') + e.message + ')'));
  }
  let j;
  try { j = await r.json(); } catch { done(); if (ac.signal.aborted) throw aborted(); throw fatal(new Error(T('сервер недоступен (') + r.status + ')')); }
  done();
  if (j.cancelled || ac.signal.aborted) throw aborted();
  if (!j.ok) {
    const e = new Error(j.error || T('ошибка ИИ'));
    if (!/HTTP 4(00|13|22)|повреждённый|JSON/.test(e.message)) e.fatal = true;      // неверный запрос к модели — ошибка одной функции, остальное — провайдер недоступен
    throw e;
  }
  if (j.usage && j.usage.out) AI.tokens += j.usage.out;
  AI.elapsed += j.ms;
  return j;
}
// запрос с JSON-ответом; при повреждённом JSON — одна повторная попытка
async function askJson(system, prompt, schema, temperature = 0.2) {
  let res, err;
  for (let attempt = 0; attempt < 2; attempt++) {
    res = await chat(system, prompt, { schema, temperature: attempt ? 0.5 : temperature });
    try { return { j: parseJson(res.text), res }; } catch (e) { err = e; }
  }
  throw err;
}

// сведения о программе и уже известные имена — общий контекст всех запросов одного разбора
export function makeEnv(facts = {}, funcs = null) {
  const known = [], taken = new Set(), labels = [...P.ann.labels];
  for (const [, n] of labels) taken.add(n.toLowerCase());
  for (const [ph, f] of P.ann.functions) if (f.name) known.push({ name: f.name, title: f.title || '', page: ph >> 14, entry: ph });
  if (funcs) for (const f of funcs) if (f.name && !known.some(k => k.entry === f.entry)) known.push({ name: f.name, title: '', page: f.page, entry: f.entry });
  for (const k of known) taken.add(k.name.toLowerCase());
  return { name: facts.name, machine: facts.machine, hasAy: facts.hasAy, blocks: facts.blocks, entry: facts.entry, known, taken,
    varTaken: (name, la, p) => { const k = S.symbols.resolve(name); return (k && (k.value & 0xFFFF) !== la) || labels.some(([ph, n]) => n === name && (ph & 0x3FFF) !== (p & 0x3FFF)); } };
}
async function aiEnv(funcs = null) { return makeEnv((await send('aifacts').catch(() => null)) || {}, funcs); }

// разобрать одну функцию (крупная — по частям, в нескольких запросах); результат сохраняется в аннотации
// как предложение ИИ (не применённое). Ошибка с noCode: по этому адресу анализа нет кода
export async function aiAnalyze(phys, opts = {}) {
  if (!S.loaded) throw Object.assign(new Error(T('сначала загрузите программу')), { fatal: true });
  // ядро отвечает «функция не найдена» ошибкой запроса (send отклоняет промис) либо полем error
  const noCode = e => Object.assign(new Error(e && e.message || String(e)), { noCode: phys, entry: phys });
  let ctx;
  try { ctx = await send('context', { phys }); } catch (e) { throw noCode(e); }
  if (ctx.error) throw noCode(ctx.error);
  const env = opts.env || await aiEnv();
  const chunks = splitContext(ctx, MAX_LINES);
  const label = () => ctx.name || 'sub_' + (ctx.entry & 0x3FFF).toString(16);
  log(T("→ {0} ({1}, {2}{3})", (label()), (T("{0} команд", (ctx.addrs.length))), (ctx.where), (chunks.length > 1 ? T(", {0} частей", (chunks.length)) : '')), 'dim', ctx.entry);
  let rec = null, model = '', ms = 0, out = 0;
  for (let k = 0; k < chunks.length; k++) {
    AI.part = k; AI.phase = k ? 'part' : 'fn'; emit('ai-progress', AI);
    const first = k === 0;
    const { j, res } = await askJson(first ? systemPrompt() : systemPromptPart(), buildPrompt(chunks[k], env), first ? FN_SCHEMA : PART_SCHEMA);
    model = res.model; ms += res.ms; out += res.usage && res.usage.out ? res.usage.out : 0;
    if (first) rec = normalize(j, ctx, model, env); else mergePart(rec, j, ctx, env);
  }
  rec.kind = ctx.kind;
  if (env.taken) env.taken.add(rec.name.toLowerCase());            // следующие единицы не повторят это имя
  P.ann.setFunction(ctx.entry, rec);
  P.push(); P.markDirty();
  AI.last = { phys: ctx.entry, rec, ctx };
  log(T("✓ {0} — {1} ({2} мс{3})", (rec.name), (rec.title), (ms), (out ? ', ' + out + T(' ток.') : '')), 'ok', ctx.entry);
  emit('ann', P.ann.rev);
  emit('ai-result', AI.last);
  return AI.last;
}
// единица уже разобрана (предложение ИИ ждёт решения или принято); отклонённые не предлагаем снова
const isDone = f => { const fi = P.ann.fnInfo(f.entry); return !!fi && fi.source === 'ai'; };

let aiToast = null;                                        // тост с итогом разбора — убирается началом следующего
// разобрать всю программу или банк: план из функций и прочего кода (aicore.buildPlan) — сначала вызываемые,
// крупные по частям, без уже разобранных (если не force). maxUnits = 0 — без лимита. После разбора всей
// программы — обзор. Остановлено — результаты сохранены, повторный вызов продолжит с неразобранных
export async function aiAnalyzeAll({ pages = null, minInsns = 4, force = false, maxUnits = 0, overview = null } = {}) {
  // отказ (уже идёт, нет модели, нечего разбирать): причина — в журнале, в тосте и в ответе; один тост легко не заметить,
  // и выходит «запустил — ничего не произошло». Мастер покажет причину в строке шага
  // kind: warn — журнал в окне «Функции» раскрывается сам (это и есть «запустил — ничего не произошло»); dim — разбор уже идёт
  const refuse = (why, kind = 'warn') => { log(T("разбор не запущен: {0}", (why)), kind); toast(why, 'err'); return { ok: 0, failed: 0, total: 0, stopped: false, why }; };
  if (AI.busy) return refuse(T('ИИ уже работает — дождитесь окончания или нажмите «Стоп»'), 'dim');
  if (!settings.ai.model) { const r = refuse(T('выберите модель ИИ в окне «ИИ-ассистент»')); emit('open-ai'); return r; }
  if (!S.loaded) return refuse(T('сначала загрузите программу'));
  if (P.loading) await P.loading;                                   // проект только что переключился: предложения — в проект этой программы
  const want = pages || [...Array(S.ramPages).keys()];
  // индикация — сразу после щелчка: список функций и окружение промптов готовятся заметное время, и без этого
  // несколько секунд непонятно, пошёл ли разбор
  const idle = () => { AI.busy = false; AI.on = false; AI.batch = false; AI.current = null; AI.total = 0; AI.done = 0; AI.phase = 'fn'; emit('ai-progress', AI); };
  Object.assign(AI, { busy: true, on: true, batch: true, stop: false, phase: 'fn', part: 0, total: 0, done: 0, ok: 0, failed: 0, current: null, overview: null, t0: Date.now(), tokens: 0, elapsed: 0, stopped: false });
  emit('ai-progress', AI);
  let r;
  try { r = await send('funcs', { op: 'list', pages: want }); } catch (e) { idle(); return refuse(e.message); }
  const all = r.funcs.filter(f => f.page < S.romBase && (force || !P.ann.rejected.has(f.entry)));
  const plan = buildPlan(all, { minInsns, maxUnits, isDone, skip: force ? () => false : undefined });
  const st = plan.stat;
  if (!plan.units.length) {
    // разбирать нечего, а обзора ещё нет (его не было в проекте или удалили) — «Всю программу» строит обзор
    if (st.done && pages === null && overview !== false && !P.ann.ai.overview) {
      AI.phase = 'overview'; AI.total = 1; emit('ai-progress', AI);
      try { const o = await aiOverview(null, { run: true }); if (o) toast(T('ИИ: обзор программы готов')); }            // нет модели — aiOverview уже показал тост
      catch (e) { if (!e.aborted) toast(T('ИИ: обзор не получен — ') + e.message, 'err'); }
      idle();
      return { ok: 0, failed: 0, total: 1, stopped: false, overview: true };
    }
    idle();
    // почему нечего разбирать — точно: кода нет, всё короче minInsns или всё уже разобрано; для одного банка — какой это банк
    const one = pages && pages.length === 1 ? T(' в банке {0}', (pageShort(pages[0]))) : '';
    return refuse(!st.total ? T('код для разбора не найден{0} — запустите программу или отметьте адрес как код', (one))
      : st.small >= st.total ? T('разбирать нечего{0}: все {1} функций короче {2} команд', (one), (st.total), (minInsns))
      : st.done && st.done + st.small >= st.total ? T('все функции уже разобраны{0}', (one))
      : T('разбирать нечего{0}: уже разобрано {1}, короче {2} команд {3}, осколков внутри других {4}, служебного кода {5}', (one), (st.done), (minInsns), (st.small), (st.covered), (st.sys)));   // служебный код (редактор 128K) — не программа
  }
  if (!force && (st.done || st.covered || st.small || st.sys || st.more)) log(T("всего единиц кода {0}: уже разобрано {1}, осколки внутри других {2}, короче {3} команд {4}, служебного кода {5}{6}", (st.total), (st.done), (st.covered), (minInsns), (st.small), (st.sys), (st.more ? T(", за пределами лимита {0}", (st.more)) : '')), 'dim');
  AI.total = plan.units.length;
  emit('ai-progress', AI);
  if (aiToast) aiToast.remove();                           // итог прошлого разбора больше не актуален
  log(T("разбор {0} единиц кода ({1}/{2})…", (plan.units.length), (settings.ai.provider), (settings.ai.model)), 'dim');
  toast(T("ИИ: разбор запущен — {0} единиц кода · ход: кнопка «ИИ» на панели и строка состояния", (plan.units.length)));
  const env = await aiEnv(r.funcs);
  let streak = 0;
  try {
    for (const f of plan.units) {
      if (AI.stop) break;
      AI.current = f; AI.done++; emit('ai-progress', AI);
      try { await aiAnalyze(f.entry, { env }); AI.ok++; streak = 0; }
      catch (e) {
        if (e.aborted) { AI.done--; break; }
        AI.failed++;
        log(T("✗ {0}: {1}", (f.name || 'sub_' + f.off.toString(16)), (e.message)), 'err', f.entry);
        if (e.fatal || ++streak >= 3) { if (!e.fatal) log(T('три ошибки подряд — разбор остановлен'), 'err'); AI.stop = true; break; }
      }
      emit('ai-progress', AI);
    }
    if (overview !== false && (pages === null || overview === true) && !AI.stop && AI.ok > 0) {
      try { await aiOverview(env, { run: true }); } catch (e) { if (!e.aborted) log(T("✗ обзор программы: {0}", (e.message)), 'err'); }
    }
  } finally {
    AI.busy = false; AI.on = false; AI.batch = false; AI.current = null; AI.phase = 'fn'; AI.stopped = AI.stop;
    emit('ai-progress', AI);
  }
  const tail = AI.overview ? T(' · обзор готов') : '';
  const pend = P.ann.aiPending();
  const t = aiToast = toast(AI.stop ? T("ИИ: остановлено — разобрано {0} из {1}{2}", (AI.ok), (AI.total), (tail)) : T("ИИ: разобрано {0} единиц кода{1}{2}{3}", (AI.ok), (AI.failed ? T(", ошибок: {0}", (AI.failed)) : ''), (tail), (st.more ? T(" · ещё {0} за пределами лимита", (st.more)) : '')), AI.stop ? 'err' : 'ok', 600000);
  t.classList.add('act');                                 // итог живёт десять минут: разбор идёт минутами, за ним могут и не смотреть
  // остановили — продолжить с неразобранного; всё сделано — принять предложения, не открывая окно «ИИ»
  if (AI.stop) t.append(h('button', { type: 'button', text: T('Продолжить'), class: 'pri', on: { click: () => { t.remove(); aiAnalyzeAll({ pages }); } } }));
  // ошибки и остановка понятны только по строкам журнала — какая функция, что ответила модель
  if (AI.failed || AI.stop) t.append(h('button', { type: 'button', text: T('Журнал'), title: T('что случилось — по строкам, в окне «Функции»'), on: { click: () => { t.remove(); emit('open-journal'); } } }));
  else if (pend) t.append(h('button', { type: 'button', text: T('✓ Принять все ({0})', (pend)), class: 'pri', on: { click: () => { t.remove(); aiAcceptAll(); } } }));                       // aiAcceptAll сам подтверждает принятыми
  t.append(h('button', { type: 'button', text: T('Окно «ИИ»'), on: { click: () => { t.remove(); emit('open-ai'); } } }));
  return { ok: AI.ok, failed: AI.failed, total: AI.total, stopped: AI.stop };
}

// обзор всей программы по разобранным частям; сохраняется в аннотациях (ann.ai.overview)
export async function aiOverview(envIn = null, { run = false } = {}) {
  if (!run && AI.busy) { toast(T('ИИ уже работает — дождитесь окончания или нажмите «Стоп»'), 'err'); return null; }
  if (!settings.ai.model) { toast(T('выберите модель ИИ в окне «ИИ-ассистент»'), 'err'); emit('open-ai'); return null; }
  const units = [...P.ann.functions].filter(([, f]) => f.source === 'ai' && (f.title || f.summary)).map(([entry, f]) => ({ entry, name: f.name, title: f.title, kind: f.kind || '' })).sort((a, b) => a.entry - b.entry);
  if (!units.length) { toast(T('сначала разберите хотя бы одну функцию')); return null; }
  const prev = { busy: AI.busy, stop: AI.stop, total: AI.total, done: AI.done, phase: AI.phase, t0: AI.t0 };
  if (!run) { AI.busy = true; AI.stop = false; AI.on = true; AI.total = 1; AI.done = 0; AI.t0 = Date.now(); AI.tokens = 0; AI.elapsed = 0; }
  AI.phase = 'overview'; AI.current = null;
  emit('ai-progress', AI);
  log(T("обзор программы: частей {0}…", (units.length)), 'dim');
  try {
    const env = envIn || await aiEnv();
    const { j, res } = await askJson(systemPromptOverview(), buildOverviewPrompt(env, units), OVERVIEW_SCHEMA, 0.3);
    const o = overviewOf(j, res.model, { units: units.length });
    if (!o.text) throw new Error(T('ИИ вернул пустой обзор'));
    o.model = res.model;
    P.ann.ai.overview = o; P.ann.touch(); P.push(); P.markDirty();
    AI.overview = o; AI.done = 1;
    log(T("✓ обзор программы — «{0}» ({1} мс)", (o.title || T('без названия')), (res.ms)), 'ok');
    emit('ann', P.ann.rev);
    emit('ai-overview', o);
    if (!run) toast(T("ИИ: обзор программы готов"));
    return o;
  } catch (e) {
    if (!run && !e.aborted) toast(T('ИИ: обзор не получен — ') + e.message, 'err');
    throw e;
  } finally {
    if (!run) { AI.busy = prev.busy; AI.on = prev.busy; AI.stop = prev.stop; AI.phase = prev.phase; AI.total = prev.total; AI.done = prev.done; AI.t0 = prev.t0; }
    emit('ai-progress', AI);
  }
}

// принять/отклонить предложения
export function aiAccept(phys) { if (P.ann.acceptAi(phys)) { P.push(); P.markDirty(); emit('ann', P.ann.rev); emit('ai-progress', AI); } }
export function aiAcceptAll() { let n = 0; for (const [p, f] of P.ann.functions) if (f.source === 'ai' && !f.accepted && P.ann.acceptAi(p)) n++; P.push(); P.markDirty(); emit('ann', P.ann.rev); emit('ai-progress', AI); toast(T("принято предложений: {0}", (n))); }
export function aiReject(phys) { P.ann.rejectAi(phys); P.push(); P.markDirty(); emit('ann', P.ann.rev); emit('ai-progress', AI); }
export { isDone as aiIsDone };
// адрес, где нет распознанного кода: ИИ нечего разбирать — предложить отметить его как код (анализ пойдёт
// дальше от него) и разобрать; у отказа — подсказка, как вызвать ИИ из окна дизасемблера
export async function aiMarkCodeAndAnalyze(phys) {
  P.ann.markCode(phys); P.push(); P.markDirty(); emit('ann', P.ann.rev);
  await requestAnalysis(S.map).catch(() => {});
  try { return await aiAnalyze(phys); }
  catch (e) {
    // нули или данные: обход никуда не ушёл, функции не появилось
    if (e.noCode !== undefined) throw new Error(T('после пометки кода здесь ничего не нашлось — тут нули или данные; отметьте первый байт настоящего кода'));
    throw e;
  }
}
// ход разбора одним описанием — для кнопки «ИИ» на панели инструментов, строки состояния и окна «Функции»: сколько
// сделано, что разбирается и что делает модель прямо сейчас. null — ИИ не занят
export function aiStatus() {
  if (!AI.busy) return null;
  const s = aiStats(), f = AI.current, sr = AI.stream;
  // модель с размышлением долго молчит — показываем, что она думает, а не зависла
  const live = !sr ? '' : sr.think && !sr.out ? T('размышляет: {0}', (fmtT(sr.elapsed))) : sr.out ? T('отвечает: {0} ток.', (sr.out)) : T('готовится: {0}', (fmtT(sr.elapsed)));   // модель грузится или читает запрос
  return {
    done: aiDone(), total: AI.total, pct: 100 * aiDone() / Math.max(1, AI.total), phase: AI.phase, live,
    what: !AI.total ? T('готовлю список функций…') : AI.phase === 'overview' ? T('обзор программы') : f ? (f.name || 'sub_' + f.off.toString(16).padStart(4, '0')) + ' ' + physName(f.entry) : '…',
    eta: s.eta > 1500 ? T('осталось ≈ {0}', (fmtT(s.eta))) : '',
  };
}
// единиц закончено: AI.done считает и ту, что разбирается сейчас (её индекс), — пока ИИ не ответил, она не готова
const aiDone = () => AI.current ? AI.done - 1 : AI.done;
// прогресс: скорость и оценка остатка — по законченным единицам, поэтому до первого ответа оценки нет
export function aiStats() {
  const el = Date.now() - AI.t0, fin = aiDone();
  const per = fin > 0 ? el / fin : 0;
  return { elapsed: el, per, eta: AI.busy && per > 0 ? per * Math.max(0, AI.total - fin) : 0, tps: AI.elapsed > 0 ? Math.round(AI.tokens / (AI.elapsed / 1000)) : 0 };
}
const fmtT = ms => { const s = Math.round(ms / 1000); return s < 60 ? T("{0} с", (s)) : T("{0} мин {1} с", (Math.floor(s / 60)), (String(s % 60).padStart(2, '0'))); };
export { fmtT as aiFmtT };
function log(text, kind = '', phys = undefined) {
  const t = new Date().toTimeString().slice(0, 8);
  AI.log.push({ t, text, kind, phys });
  if (AI.log.length > 400) AI.log.splice(0, AI.log.length - 300);
  emit('ai-log', AI.log);
}
