import { T } from '../i18n.js';
// ai.js — ИИ-ассистент: запрос к провайдеру через локальный сервер, разбор функции или всей программы,
// применение предложений к аннотациям проекта (имена функций, комментарии, переменные).
import { S, P, settings, send, emit, toast } from './core.js';
import { validLabel } from '../annotations.js';

export const AI = {
  busy: false, total: 0, done: 0, current: null, stop: false,
  log: [], last: null, on: false,
};
const hex = v => '$' + (v & 0xFFFF).toString(16).padStart(4, '0');

export async function aiModels() {
  const a = settings.ai;
  // ключ — только в теле POST (URL попадает в журналы сервера и истории браузера)
  const r = await fetch('/api/ai/models', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: a.provider, base_url: a.baseUrl || '', api_key: a.key || '' }) });
  return r.json();
}
async function chat(system, prompt) {
  const a = settings.ai;
  // fatal — ошибка, после которой нет смысла разбирать остальные функции (нет модели, сервера, провайдера)
  const fatal = e => { e.fatal = true; return e; };
  if (!a.model) throw fatal(new Error(T('не выбрана модель ИИ')));
  const r = await fetch('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: a.provider, model: a.model, base_url: a.baseUrl || undefined, api_key: a.key || undefined, system, prompt, json: true, temperature: 0.2 }) });
  let j;
  try { j = await r.json(); } catch { throw fatal(new Error(T('сервер недоступен (') + r.status + ')')); }
  if (!j.ok) throw fatal(new Error(j.error || T('ошибка ИИ')));
  return j;
}
function parseJson(text) {
  const i = text.indexOf('{'), j = text.lastIndexOf('}');
  if (i < 0 || j < i) throw new Error(T('ИИ вернул не JSON'));
  try { return JSON.parse(text.slice(i, j + 1)); } catch (e) { throw new Error(T('повреждённый JSON от ИИ: ') + e.message); }
}
const num = s => { if (typeof s === 'number') return s; const m = /\b(?:0x|\$|#)?([0-9a-f]{1,4})\b/i.exec(String(s || '')); return m ? parseInt(m[1], 16) : NaN; };
// логический адрес (в обозначениях листинга) → физический
// адрес листинга → физический: своё окно — банк функции, системные переменные — банк 5, прочие окна — как в машине
function toPhys(la, ctx) {
  if (!(la >= 0) || la > 0xFFFF) return null;
  if (la >= 0x5C00 && la <= 0x5CB5) return (5 << 14) | (la & 0x3FFF);
  const w = la >> 14;
  const pg = w === ctx.win ? ctx.page : S.map[w];
  return pg === undefined || pg === null ? null : (pg << 14) | (la & 0x3FFF);
}
// адрес из ответа модели → логический: модели часто пишут смещение без окна (0x12 вместо 0x8012);
// если адрес без битов окна попадает в диапазон функции — это адрес внутри функции
function inWin(la, ctx) {
  const base = ctx.win << 14;
  if (!(ctx.win > 0) || la >= 0x4000) return la;
  const lo = ctx.entry & 0x3FFF, hi = ctx.end != null ? ctx.end & 0x3FFF : lo + 1;
  return la >= lo && la < hi ? base | la : la;
}
// адрес комментария → физический адрес начала инструкции функции: адрес из середины инструкции
// подтягивается к её началу, адрес вне функции отбрасывается (модель могла ошибиться окном или смещением)
function insnPhys(la, ctx) {
  const p = toPhys(inWin(la, ctx), ctx);
  if (p === null || (p >> 14) !== ctx.page) return null;
  const off = p & 0x3FFF, lo = ctx.entry & 0x3FFF, hi = ctx.end != null ? ctx.end & 0x3FFF : off + 1;
  if (off < lo || off >= hi) return null;
  const offs = (ctx.addrs || []).map(a => a & 0x3FFF);
  if (!offs.length) return p;
  let k = -1;
  for (let i = 0; i < offs.length && offs[i] <= off; i++) k = i;
  return k < 0 ? null : (ctx.page << 14) | offs[k];
}

// системный промпт вычисляется при запросе: язык интерфейса можно переключить после загрузки страницы
export const systemPrompt = () => T("Ты — реверс-инженер программ для ZX Spectrum (процессор Z80). Тебе даны дизасемблированный листинг функции, её псевдокод и сведения о вызовах.\nОпредели, что делает функция, и верни СТРОГО один JSON-объект, без текста вне JSON:\n{\n \"name\": \"метка в стиле sjasmplus: заглавные буквы, цифры, подчёркивание, точка (например CLEAR_SCREEN, PLAY_MUSIC, CALC_SIN)\",\n \"title\": \"короткое название по-русски (до 6 слов)\",\n \"description\": \"что делает функция, алгоритм, побочные эффекты (2–6 предложений по-русски)\",\n \"inputs\": [\"HL — указатель на ...\", \"A — ...\"],\n \"outputs\": [\"A — результат ...\", \"флаги: ...\"],\n \"comments\": [{\"addr\": \"0x8012\", \"text\": \"комментарий к этой инструкции\"}],\n \"variables\": [{\"addr\": \"0x5c78\", \"name\": \"FRAMES\", \"type\": \"u8|u16|i8|i16|ptr|bytes\", \"size\": 1, \"comment\": \"что хранит\"}],\n \"callees\": [{\"name\": \"имя или sub_XXXX\", \"role\": \"зачем вызывается\"}]\n}\nПравила:\n- адреса в comments и variables записывай ровно так, как они напечатаны в листинге (шестнадцатеричные с 0x, целиком: 0x8012, а не 0x12);\n- комментарии — только к инструкциям этой функции, только к важным (не более 12), краткие, по-русски, без очевидного («загрузить A в B»); по одному на адрес;\n- role у каждого вызова свой — зачем нужен именно этот вызов;\n- переменные — только те, чьё назначение понятно из кода (системные переменные ZX: $5C00–$5CB5);\n- если назначение неясно — честно пиши «предположительно»;\n- имя метки — осмысленное, уникальное, не длиннее 24 символов.");

export function buildPrompt(ctx) {
  const la = a => '0x' + (a & 0xFFFF).toString(16).padStart(4, '0');
  const head = [
    T("Программа: {0}. Машина: {1}{2}.", (S.snapName || T('снапшот')), (S.profile ? S.profile.name : 'ZX Spectrum'), (S.profile && S.profile.hasAy ? ', AY-3-8910' : '')),
    T("Функция лежит в банке {0}, окно ${1} — адреса листинга относятся к этому окну. Вход: {2}.", (ctx.page), ((ctx.win << 14).toString(16)), (la(ctx.entry & 0xFFFF | ctx.win << 14))),
    T("Текущее имя: {0}. {1}", (ctx.name || T('нет')), (ctx.title ? T('Известно: ') + ctx.title : '')),
    T("Прототип: IN {0}; OUT {1}; MOD {2}; сохраняет {3}", (ctx.regs.in.join(', ') || '-'), (ctx.regs.out.join(', ') || '-'), (ctx.regs.mod.join(', ') || '-'), (ctx.regs.keep.join(', ') || '-')),
    ctx.features.length ? T("Особенности: {0}", (ctx.features.join('; '))) : '',
    ctx.callees.length ? T("Вызывает: {0}", (ctx.callees.map(c => `${c.name} (${c.n})${c.title ? ' — ' + c.title : ''}${c.proto ? ' [' + c.proto + ']' : ''}`).join('; '))) : T('Ничего не вызывает.'),
    ctx.callers.length ? T("Вызывается из: {0}", (ctx.callers.slice(0, 6).map(c => (c.name || 'sub_' + (c.from & 0x3FFF).toString(16)) + ' @' + la(c.from & 0xFFFF | ctx.win << 14)).join(', '))) : T('Вызывается через таблицу/указатель (статических вызовов нет).'),
    ctx.vars.length ? T("Известные переменные: {0}", (ctx.vars.map(v => `${v.name}@${la(v.phys & 0xFFFF | ctx.win << 14)} (${v.type})`).join(', '))) : '',
    ctx.runtime && ctx.runtime.calls ? T("Во время выполнения: вызовов {0}, наблюдавшиеся аргументы: {1}", (ctx.runtime.calls), (ctx.runtime.args.slice(0, 3).map(x => `A=${x.a} BC=${hex(x.bc)} DE=${hex(x.de)} HL=${hex(x.hl)}`).join(' | '))) : '',
  ].filter(Boolean).join('\n');
  const asm = ctx.asm.split('\n'), maxA = 260;
  const listing = asm.length > maxA ? asm.slice(0, maxA).join('\n') + T("\n… (ещё {0} строк, псевдокод ниже полный)", (asm.length - maxA)) : ctx.asm;
  const ps = ctx.pseudo.split('\n'), maxP = 220;
  const pseudo = ps.length > maxP ? ps.slice(0, maxP).join('\n') + '\n…' : ctx.pseudo;
  return T("{0}\n\n--- Листинг (адрес: байты  инструкция) ---\n{1}\n\n--- Псевдокод ---\n{2}", (head), (listing), (pseudo));
}

// разобрать одну функцию; результат сохраняется в аннотации как предложение ИИ (не применённое)
export async function aiAnalyze(phys, opts = {}) {
  if (!S.loaded) throw new Error(T('сначала загрузите программу'));
  const ctx = await send('context', { phys });
  if (ctx.error) throw new Error(ctx.error);
  log(`→ ${ctx.name || 'sub_' + (ctx.entry & 0x3FFF).toString(16)} (${ctx.insns || ''} ${ctx.where})`, 'dim');
  const res = await chat(systemPrompt(), buildPrompt(ctx));
  const j = parseJson(res.text);
  const rec = normalize(j, ctx, res.model);
  P.ann.setFunction(ctx.entry, rec);
  P.push(); P.markDirty();
  AI.last = { phys: ctx.entry, rec, ctx };
  log(T("✓ {0} — {1} ({2} мс{3})", (rec.name), (rec.title), (res.ms), (res.usage && res.usage.out ? ', ' + res.usage.out + T(' ток.') : '')), 'ok');
  emit('ann', P.ann.rev);
  emit('ai-result', AI.last);
  return AI.last;
}
export function normalize(j, ctx, model) {
  const la0 = ctx.win << 14;
  const nm = String(j.name || '').trim().toUpperCase().replace(/[^A-Z0-9_.$]/g, '_').replace(/^[^A-Z_.]+/, '').slice(0, 24);
  const name = validLabel(nm) ? nm : 'SUB_' + (ctx.entry & 0x3FFF).toString(16).toUpperCase();
  const comments = [];
  for (const c of j.comments || []) { if (!c || !c.addr || !c.text) continue; const p = insnPhys(num(c.addr), ctx); if (p !== null && comments.length < 16 && !comments.some(([q]) => q === p)) comments.push([p, String(c.text).slice(0, 160)]); }
  const vars = varsOf(j.variables, ctx);
  return { source: 'ai', model: model || '', name, title: String(j.title || '').slice(0, 80), summary: String(j.description || '').slice(0, 900),
    proto: `IN ${(j.inputs || []).join('; ') || '-'} → OUT ${(j.outputs || []).join('; ') || '-'}`, inputs: (j.inputs || []).slice(0, 8).map(String), outputs: (j.outputs || []).slice(0, 8).map(String),
    comments, vars, callees: (j.callees || []).slice(0, 12).map(c => (typeof c === 'string' ? c : `${c.name || ''}${c.role ? ' — ' + c.role : ''}`)), accepted: false };
}

// переменные от ИИ: чистим тип («byte|word|…» из схемы → byte), отбрасываем дубли имён и имена,
// уже занятые другим адресом (системная переменная FRAMES не может зваться так же в банке 2)
const TYPES = [[/ptr|point|указ/, 'ptr'], [/word|u16|i16|^w\b/, 'word'], [/bytes|arr|массив|буфер|строк|blob|block/i, 'bytes'], [/i8/, 'i8'], [/i16/, 'i16']];
function typeOf(t, size) {
  const s0 = String(t || '').toLowerCase().split(/[|/,]/)[0].trim();
  for (const [re, v] of TYPES) if (re.test(s0)) return v;
  return size > 1 ? 'word' : 'byte';
}
function varsOf(list, ctx) {
  const vars = [], seen = new Set();
  for (const v of list || []) {
    if (!v || !v.addr || !v.name) continue;
    const la = num(v.addr), p = toPhys(inWin(la, ctx), ctx);
    if (p === null || vars.length >= 16) continue;
    const name = String(v.name).toUpperCase().replace(/[^A-Z0-9_.$]/g, '_').slice(0, 24);
    if (!validLabel(name) || seen.has(name)) continue;
    const known = S.symbols.resolve(name);
    if ((known && (known.value & 0xFFFF) !== la) || [...P.ann.labels].some(([ph, n]) => n === name && (ph & 0x3FFF) !== (p & 0x3FFF))) continue;
    seen.add(name);
    const size = Math.max(1, Math.min(256, +v.size || 0)) || 1;
    vars.push({ phys: p, name, type: typeOf(v.type, size), size, comment: String(v.comment || '').slice(0, 120) });
  }
  return vars;
}
// разобрать много функций: в порядке вызовов (сначала вызываемые); без уже разобранных, если не force
export async function aiAnalyzeAll({ pages = null, minInsns = 4, force = false, limit = 60 } = {}) {
  if (AI.busy) { toast(T('ИИ уже работает — дождитесь окончания или нажмите «Стоп»'), 'err'); return; }
  if (!settings.ai.model) { toast(T('выберите модель ИИ в окне «ИИ»'), 'err'); emit('open-ai'); return; }
  const r = await send('funcs', { op: 'list', pages: pages || [...Array(S.ramPages).keys()] });
  let fns = r.funcs.filter(f => f.insns >= minInsns && f.page < S.romBase);
  if (!force) fns = fns.filter(f => !(P.ann.fnInfo(f.entry) && P.ann.fnInfo(f.entry).source === 'ai') && !P.ann.rejected.has(f.entry));
  // порядок: топологически «сначала вызываемые» — сортируем по числу собственных вызовов (листья первыми), затем по адресу
  fns.sort((a, b) => a.calls - b.calls || a.entry - b.entry);
  if (fns.length > limit) fns = fns.slice(0, limit);
  if (!fns.length) { toast(T('все функции уже разобраны')); return; }
  AI.busy = true; AI.stop = false; AI.total = fns.length; AI.done = 0; AI.on = true;
  emit('ai-progress', AI);
  log(T("разбор {0} функций ({1}/{2})…", (fns.length), (settings.ai.provider), (settings.ai.model)), 'dim');
  try {
    for (const f of fns) {
      if (AI.stop) { log(T('остановлено'), 'dim'); break; }
      AI.current = f; AI.done++;
      emit('ai-progress', AI);
      try { await aiAnalyze(f.entry); }
      catch (e) { log(`✗ ${f.name || 'sub_' + f.off.toString(16)}: ${e.message}`, 'err'); if (e.fatal) { AI.stop = true; break; } }            // по флагу, а не по русскому тексту сообщения
      emit('ai-progress', AI);
    }
  } finally {
    AI.busy = false; AI.on = false; AI.current = null;
    emit('ai-progress', AI);
  }
  toast(T("ИИ: разобрано {0} функций, предложений ожидает {1}", (AI.done), (P.ann.aiPending())));
}
// принять/отклонить предложения
export function aiAccept(phys) { if (P.ann.acceptAi(phys)) { P.push(); P.markDirty(); emit('ann', P.ann.rev); emit('ai-progress', AI); } }
export function aiAcceptAll() { let n = 0; for (const [p, f] of P.ann.functions) if (f.source === 'ai' && !f.accepted && P.ann.acceptAi(p)) n++; P.push(); P.markDirty(); emit('ann', P.ann.rev); emit('ai-progress', AI); toast(T("принято предложений: {0}", (n))); }
export function aiReject(phys) { P.ann.rejectAi(phys); P.push(); P.markDirty(); emit('ann', P.ann.rev); emit('ai-progress', AI); }
function log(text, kind = '') {
  const t = new Date().toTimeString().slice(0, 8);
  AI.log.push({ t, text, kind });
  if (AI.log.length > 400) AI.log.splice(0, AI.log.length - 300);
  emit('ai-log', AI.log);
}
