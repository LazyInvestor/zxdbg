// Ядро разбора программы моделью: план разбора, промпты и разбор ответов. Без DOM и без запросов к провайдеру —
// отсюда берут интерфейс (ui/ai.js), мастер открытия (ui/wizard.js) и тест (test/ai_test.mjs).
// Схемы ответов (JSON Schema) Ollama и LM Studio получают как жёсткий формат вывода, прочие провайдеры — просто как
// описание в системном промпте; разбор ответа один и тот же.
import { T } from './i18n.js';
import { validLabel } from './annotations.js';

const hex = v => '$' + (v & 0xFFFF).toString(16).padStart(4, '0');
const la = a => '0x' + (a & 0xFFFF).toString(16).padStart(4, '0');
// адрес в банке: логический ($4000–$FFFF — как в листинге) или смещение в банке
const bankAddr = (page, off) => T("банк {0}:${1}", (page), ((off >= 0x4000 ? off : off & 0x3FFF).toString(16).padStart(4, '0')));

// списки слов для распознавания пустых комментариев (пересказ инструкции, «начало функции») — константы модуля
// комментарий, который ничего не добавляет: пересказ инструкции или голое «начало функции»
const BARE = /^(?:начало|конец|завершение|возврат|выход|переход|вход|return(?:s?|ing)?|ret|start|beginning|end|exit|jump|branch|back|continue|fallthrough|(?:начало|конец|вход в|выход из|переход (?:к|на|в)) (?:функции|подпрограммы|программы|цикла|прерывания|обработчика)|(?:start|beginning|end|entry|exit|top|bottom) of (?:the |this )?(?:function|routine|program|loop|subroutine)|loop (?:start|end|beginning)|function (?:start|beginning|end|entry|exit))[^a-zа-яё0-9]*$/i;
const MNEM = new Set('ld inc dec bit or and xor jr jp call ret out in push pop add adc sub sbc cp rst im ei di ex exx halt nop djnz cpl neg daa scf ccf rlc rrc rl rr sla sra srl sll rld rrd ldi ldir ldd lddr cpi cpir cpd cpdr ini inir ind indr outi otir outd otdr reti retn set res'.split(' '));
/* i18n:ignore */
// служебные слова и общие глаголы (для распознавания комментария, который лишь пересказывает инструкцию) — не тексты интерфейса
const STOP = new Set([
  'и', 'в', 'на', 'по', 'с', 'со', 'к', 'до', 'из', 'не', 'ни', 'это', 'тот', 'эта', 'затем', 'бит', 'порту',
  'порта', 'порт', 'адресу', 'адреса', 'адрес', 'регистр', 'регистра', 'регистру', 'значение', 'значения', 'данные', 'данных', 'результат', 'младшие', 'старшие', 'флаг', 'флага',
  'флаги',
  'output', 'input', 'inputs', 'outputs', 'then', 'and', 'or', 'the', 'a', 'an', 'to', 'of', 'in', 'into', 'from', 'by', 'with',
  'for', 'value', 'register', 'bit', 'port', 'addr', 'address', 'data',
]);
/* i18n:end */
const VERB = /^(сдвиг|сдвин|слож|склад|вычит|умнож|делен|делим|пересл|запис|загруз|сохран|инкремент|декремент|увелич|уменьш|провер|проверя|сравн|вызв|вызов|вызыва|отправ|вывед|вывод|перейт|переход|перех|выполн|устанав|сбрас|обнул|очист|обмен|копир|замен|подстав|взят|бер|чита|прочита|считыва|клад|помещ|модифицир|измен|обновля|обрабатыва|обработ|сохраня|load|store|write|read|put|get|set|clear|increment|decrement|check|test|compare|call|jump|branch|push|pop|save|restore|return|perform|execute|move|copy|assign|update|process|handle|goes|going|send|sent|shift|rotat|swap|exchang|add|subtr|mult|xor)/i;
const COMMENT = { type: 'array', items: { type: 'object', required: ['addr', 'text'], properties: { addr: { type: 'string' }, text: { type: 'string' } } } };
const VARIABLE = { type: 'array', items: { type: 'object', required: ['addr', 'name'], properties: { addr: { type: 'string' }, name: { type: 'string' }, type: { type: 'string' }, size: { type: 'integer' }, comment: { type: 'string' } } } };
export const FN_SCHEMA = {
  type: 'object', required: ['name', 'title', 'description', 'comments'],
  properties: { name: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' },
    inputs: { type: 'array', items: { type: 'string' } }, outputs: { type: 'array', items: { type: 'string' } },
    comments: COMMENT, variables: VARIABLE, callees: { type: 'array', items: { type: 'object', required: ['name', 'role'], properties: { name: { type: 'string' }, role: { type: 'string' } } } },
    labels: { type: 'array', items: { type: 'object', required: ['addr', 'name'], properties: { addr: { type: 'string' }, name: { type: 'string' } } } } },
};
export const PART_SCHEMA = { type: 'object', required: ['part', 'comments'], properties: { part: { type: 'string' }, comments: COMMENT, variables: VARIABLE } };
export const OVERVIEW_SCHEMA = { type: 'object', required: ['title', 'summary'],
  properties: { title: { type: 'string' }, summary: { type: 'string' }, parts: { type: 'array', items: { type: 'object', required: ['name', 'role'], properties: { name: { type: 'string' }, role: { type: 'string' } } } } } };

// шпаргалка по типичным идиомам: маленькая локальная модель без неё часто не узнаёт бордюр за out ($fe),a
const CHEAT = () => T("- out ($fe),a и in a,($fe) — порт ULA #FE: при записи младшие 3 бита — цвет бордюра, бит 3 — MIC, бит 4 — динамик (EAR); при чтении — половина строки клавиатуры (её выбирают биты A8–A15 старшего байта), бит 6 — сигнал с кассеты;\n- halt при включённых прерываниях (ei; im 1; im 2 с таблицей векторов — ld i,a) — ожидание прерывания, на 50 Гц это ≈ один кадр; $5c78 (FRAMES) — счётчик кадров; вход $38 — обработчик прерывания;\n- ld bc,$7ffd: out (c),a — переключение банков 128K: биты 0–2 — банк в окне $c000, бит 3 — страница экрана, бит 4 — ПЗУ;\n- ld bc,$fffd (выбор регистра) и $bffd (данные): out (c),a — AY-3-8910, музыка и шум; ldir в $4000 длиной $1b00 — заполнение экрана, в $5800 длиной $300 — атрибутов;\n- rst $10 — печать символа, rst $08 — ошибка BASIC, rst $28 — калькулятор ПЗУ; ld sp,адрес и push/pop вокруг вызова — сохранение регистров.");
const COMMENT_RULES = () => T("- комментарии — только к инструкциям этого фрагмента и только там, где виден смысл строки: начало цикла, обращение к порту или системной переменной, вызов ради конкретной цели, неочевидный приём; НЕ комментируй ret, jp, jr, nop и не пересказывай инструкцию («загрузить A в B», «начало функции», «возврат»); не более 10, по одному на адресу, кратко, по-русски;\n- адреса в comments и variables записывай ровно так, как они напечатаны в листинге (шестнадцатеричные с 0x, целиком: 0x8012, а не 0x12);");

// системные промпты вычисляются при запросе: язык интерфейса можно переключить после загрузки страницы
export const systemPrompt = () => T("Ты — реверс-инженер программ для ZX Spectrum (процессор Z80). Тебе даны дизасемблированный листинг фрагмента кода, его псевдокод и сведения о вызовах.\nОпредели, что делает этот код, и верни СТРОГО один JSON-объект, без текста вне JSON:\n{\n \"name\": \"метка в стиле sjasmplus: заглавные буквы, цифры, подчёркивание, точка (например CLEAR_SCREEN, PLAY_MUSIC, CALC_SIN)\",\n \"title\": \"короткое название по-русски (до 6 слов)\",\n \"description\": \"что делает код, алгоритм, побочные эффекты (2–6 предложений по-русски)\",\n \"inputs\": [\"HL — указатель на ...\", \"A — ...\"],\n \"outputs\": [\"A — результат ...\", \"флаги: ...\"],\n \"comments\": [{\"addr\": \"0x8012\", \"text\": \"комментарий к этой инструкции\"}],\n \"variables\": [{\"addr\": \"0x5c78\", \"name\": \"FRAMES\", \"type\": \"u8|u16|i8|i16|ptr|bytes\", \"size\": 1, \"comment\": \"что хранит\"}],\n \"callees\": [{\"name\": \"имя или sub_XXXX\", \"role\": \"зачем вызывается\"}],\n \"labels\": [{\"addr\": \"0x8009\", \"name\": \"DO_SET_BANK\"}]\n}\nПравила:\n- опирайся только на листинг и сведения: чего в них не видно, не выдумывай; если назначение неясно — честно пиши «предположительно»;\n- в description перечисляй конкретные действия из листинга — что и куда пишется, какие порты и системные переменные, что происходит в цикле; общие слова («обрабатывает данные», «обновляет переменные») ничего не стоят;\n{0}\n- role у каждого вызова свой — зачем нужен именно этот вызов; если вызываемое уже названо в «Уже разобрано», бери имя оттуда;\n- переменные — только те, чьё назначение понятно из кода (системные переменные ZX: $5C00–$5CB5);\n- labels — имена для входов в середину этого кода и целей переходов (в листинге они стоят с меткой sub_XXXX или loc_XXXX), если это отдельный осмысленный шаг: до 8, только адреса из этого листинга; таких нет — \"labels\": [];\n- имя метки — осмысленное, уникальное (не повторяй уже занятые), не длиннее 24 символов; для кода, не являющегося подпрограммой (начало программы, главный цикл, обработчик прерывания), — по роли в программе: START, MAIN_LOOP, ISR…\n\nСтандартные приёмы ZX Spectrum — узнавай их по байтам:\n{1}", (COMMENT_RULES()), (CHEAT()));
export const systemPromptPart = () => T("Ты — реверс-инженер программ для ZX Spectrum (процессор Z80). Тебе дан листинг одной части большой функции; остальные части разбираются отдельно.\nВерни СТРОГО один JSON-объект, без текста вне JSON:\n{\n \"part\": \"что делает эта часть и какова её роль внутри функции (1–3 предложения по-русски)\",\n \"comments\": [{\"addr\": \"0x8012\", \"text\": \"комментарий к этой инструкции\"}],\n \"variables\": [{\"addr\": \"0x5c78\", \"name\": \"FRAMES\", \"type\": \"u8|u16|i8|i16|ptr|bytes\", \"size\": 1, \"comment\": \"что хранит\"}]\n}\nПравила:\n- опирайся только на листинг: чего в нём не видно, не выдумывай; если назначение неясно — честно пиши «предположительно»;\n{0}\n- переменные — только те, чьё назначение понятно из кода.", (COMMENT_RULES()));
export const systemPromptOverview = () => T("Ты — реверс-инженер программ для ZX Spectrum (процессор Z80). Программа уже разобрана по частям: даны сведения о ней и таблица частей (имя, адрес, что делает).\nНапиши обзор всей программы и верни СТРОГО один JSON-объект, без текста вне JSON:\n{\n \"title\": \"название программы по-русски\",\n \"summary\": \"обзор программы (10–25 предложений по-русски)\",\n \"parts\": [{\"name\": \"имя из таблицы\", \"role\": \"роль этой части в программе\"}]\n}\nПравила:\n- обзор — связный текст по-русски: что это за программа и как устроена — запуск и инициализация, расположение по банкам памяти, главный цикл, прерывания и музыка, графика, ввод; адреса — «банк 5:$61a8»;\n- опирайся только на таблицу и сведения; чего в них не видно, не выдумывай, а пиши «предположительно»;\n- parts — 5–20 самых важных частей программы, имена только из таблицы.");

// ---------- план разбора ----------
// units — что разбирать, в порядке разбора; stat — почему остальных нет:
//   total — функций с кодом в запрошенных банках, sys — служебный код (skip; по умолчанию — рутины редактора 128K в ОЗУ,
//   они живут в банке 5 и исполняются ещё при загрузке ленты), small — короче minInsns, covered — осколки внутри другой
//   единицы, done — уже разобрано (при isDone), more — не поместилось в maxUnits (0 — без лимита)
export function buildPlan(funcs, { pages = null, minInsns = 4, isDone = () => false, maxUnits = 0, skip = f => !!f.sys } = {}) {
  const stat = { total: funcs.length, sys: 0, small: 0, covered: 0, done: 0, more: 0 };
  // короткий вход (2–3 команды), в который реально входят по call, — тоже единица: у диспетчера банков по несколько
  // таких входов на один код, и каждый заслуживает имени; без вызовов короткие осколки по-прежнему пропускаем
  const wanted = f => (f.insns >= minInsns || (f.insns >= 2 && f.callers > 0)) && (!pages || pages.includes(f.page));
  let u = funcs.filter(wanted);
  stat.small = funcs.length - u.length;
  const kept0 = u.filter(f => !skip(f));
  stat.sys = u.length - kept0.length;
  u = kept0;
  // осколок, целиком лежащий внутри другой единицы, отдельно не разбираем: его строки есть в листинге большей
  // (вход в середину функции — «part» — поверх того же кода, что и сама функция)
  u.sort((a, b) => b.insns - a.insns || a.entry - b.entry);
  const kept = [];
  for (const f of u) {
    if (kept.some(g => f.entry >= g.entry && f.end <= g.end)) { stat.covered++; continue; }
    kept.push(f);
  }
  let rest = kept.filter(f => !isDone(f));
  stat.done = kept.length - rest.length;
  // порядок: сначала вызываемые (листья) — к моменту разбора вызывающего его вызовы уже названы; при равенстве — по адресу
  rest.sort((a, b) => (a.insns >= minInsns ? 0 : 1) - (b.insns >= minInsns ? 0 : 1) || a.calls - b.calls || a.entry - b.entry);   // короткие входы — после обычных функций
  const units = maxUnits > 0 ? rest.slice(0, maxUnits) : rest;
  stat.more = rest.length - units.length;
  return { units, stat };
}

// листинг крупной функции — по частям не длиннее maxLines строк; разрезы — только по началам базовых блоков
// (ctx.leaders — логические адреса), чтобы часть не начиналась посреди цикла или ветки.
// Псевдокод даём только первой части: его строки не привязаны к адресам
export function splitContext(ctx, maxLines = 200) {
  const lines = String(ctx.asm || '').split('\n'), addrs = ctx.addrs || [], n = lines.length;
  if (n <= maxLines) return [{ ...ctx, part: 0, parts: 1, from: lines[0], to: lines[n - 1] }];
  const lead = new Set((ctx.leaders || []).map(a => a & 0xFFFF));
  const cuts = [0];
  let i = 0;
  while (n - i > maxLines) {
    let j = -1;
    for (let k = Math.min(n, i + maxLines); k > i + (maxLines >> 1); k--) if (lead.has(addrs[k])) { j = k; break; }
    if (j < 0) j = Math.min(n, i + maxLines);
    cuts.push(j); i = j;
  }
  cuts.push(n);
  return cuts.slice(1).map((to, k) => {
    const from = cuts[k];
    return { ...ctx, asm: lines.slice(from, to).join('\n'), addrs: addrs.slice(from, to), pseudo: k === 0 ? ctx.pseudo : '', part: k, parts: cuts.length - 1, from: lines[from], to: lines[to - 1], range: [addrs[from], addrs[to - 1]] };
  });
}

// ---------- промпт ----------
const blockText = b => {
  const where = `${bankAddr(b.page, b.start)}+$${(b.length || 0).toString(16)}`;
  const kind = b.type === 0 ? T("BASIC «{0}»", (b.name || '')) : b.type === 3 ? T("код «{0}»", (b.name || '')) : b.type === 1 ? T("числовой массив «{0}»", (b.name || '')) : T("массив «{0}»", (b.name || ''));
  return `${kind} → ${where}`;
};
// env — сведения о программе: { name, machine, hasAy, blocks: [{name, type, page, start, length}], entry: {page, addr, why}, known: [{name, title, page}] }
export function programHeader(env) {
  const L = [T("Программа: {0}. Машина: {1}{2}.", (env.name || T('снапшот')), (env.machine || 'ZX Spectrum'), (env.hasAy ? ', AY-3-8910' : ''))];
  if (env.blocks && env.blocks.length) {
    const all = env.blocks.map(blockText);
    L.push(T("Загружено: {0}{1}", (all.slice(0, 8).join('; ')), (all.length > 8 ? T(' … и ещё {0}', (all.length - 8)) : '')));
  }
  if (env.entry) L.push(T("Вход программы: {0}{1}.", (bankAddr(env.entry.page, env.entry.addr)), (env.entry.why === 'usr' || env.entry.why === 'tape' ? T(' (RANDOMIZE USR или запуск блока)') : env.entry.why === 'bin' ? T(' (начало бинарника)') : '')));
  return L;
}
export function buildPrompt(ctx, env = {}) {
  const L = programHeader(env);
  L.push(T("Функция лежит в банке {0}, окно ${1} — адреса листинга относятся к этому окну. Вход: {2}.", (ctx.page), ((ctx.win << 14).toString(16)), (la(ctx.entry & 0xFFFF | ctx.win << 14))));
  if (ctx.parts > 1) L.push(T("Это часть {0} из {1} одной большой функции: строки {2}–{3}.", (ctx.part + 1), (ctx.parts), (la(ctx.range[0])), (la(ctx.range[1]))));
  if (ctx.kind === 'block') L.push(T("Это не подпрограмма: код, в который входят переходом или который выполняется вслед за предыдущим (начало программы, главный цикл, обработчик прерывания) — назови его по роли в программе."));
  else if (ctx.kind === 'part') L.push(T("Это вход в середину другой функции (цель перехода или таблицы)."));
  L.push(T("Текущее имя: {0}. {1}", (ctx.name || T('нет')), (ctx.title ? T('Известно: ') + ctx.title : '')));
  // для кода вне подпрограмм прототип по регистрам — шум: вход в него не по call
  const feats = ctx.kind === 'block' ? ctx.features.filter(x => !/^(IN|OUT|MOD|сохраняет|альтернативные регистры)[: ]/.test(x)) : ctx.features;
  if (ctx.kind !== 'block') L.push(T("Прототип: IN {0}; OUT {1}; MOD {2}; сохраняет {3}", (ctx.regs.in.join(', ') || '-'), (ctx.regs.out.join(', ') || '-'), (ctx.regs.mod.join(', ') || '-'), (ctx.regs.keep.join(', ') || '-')));
  if (feats.length) L.push(T("Особенности: {0}", (feats.join('; '))));
  if (ctx.callees.length) L.push(T("Вызывает: {0}", (ctx.callees.map(c => `${c.name} (${c.n})${c.title ? ' — ' + c.title : ''}${c.proto ? ' [' + c.proto + ']' : ''}`).join('; '))));
  else L.push(T('Ничего не вызывает.'));
  if (ctx.callers.length) L.push(T("Вызывается из: {0}", (ctx.callers.slice(0, 6).map(c => (c.name || 'sub_' + (c.from & 0x3FFF).toString(16)) + ' @' + la(c.from & 0xFFFF | ctx.win << 14)).join(', '))));
  else if (ctx.callersOther) { /* вызывающие есть — просто в другом банке: строка ниже */ }
  else L.push(ctx.kind === 'block' ? T('Статических вызовов нет — это часть основной программы.') : T('Вызывается через таблицу/указатель (статических вызовов нет).'));
  if (ctx.callersOther) L.push(ctx.callers.length ? T("Вызывается также из других банков: {0}", (ctx.callersOther)) : T("Вызывается из других банков: {0}", (ctx.callersOther)));
  if (ctx.vars.length) L.push(T("Известные переменные: {0}", (ctx.vars.map(v => `${v.name}@${la(v.phys & 0xFFFF | ctx.win << 14)} (${v.type})`).join(', '))));
  L.push(ctx.hits > 0 ? T("Исполнялась: {0} попаданий.", (ctx.hits)) : T('Не исполнялась: код найден статически.'));
  if (ctx.runtime && ctx.runtime.calls) L.push(T("Во время выполнения: вызовов {0}, наблюдавшиеся аргументы: {1}", (ctx.runtime.calls), (ctx.runtime.args.slice(0, 3).map(x => `A=${x.a} BC=${hex(x.bc)} DE=${hex(x.de)} HL=${hex(x.hl)}`).join(' | '))));
  const known = (env.known || []).filter(k => k.page === ctx.page && k.entry !== ctx.entry);            // тот же банк, без самой функции
  const kn = known.slice(0, 40).map(k => `${k.name}${k.title ? ' — ' + k.title : ''}`).join('; ');
  if (kn) L.push(T("Уже разобрано в этом банке ({0}): {1}", (known.length), (kn)));
  const head = L.join('\n');
  const asm = ctx.asm.split('\n'), maxA = 400;
  const listing = asm.length > maxA ? asm.slice(0, maxA).join('\n') + T("\n… (ещё {0} строк)", (asm.length - maxA)) : ctx.asm;
  const ps = String(ctx.pseudo || '').split('\n').filter(Boolean), maxP = 200;
  const pseudo = ps.length > maxP ? ps.slice(0, maxP).join('\n') + '\n…' : ps.join('\n');
  return pseudo ? T("{0}\n\n--- Листинг (адрес: байты  инструкция) ---\n{1}\n\n--- Псевдокод ---\n{2}", (head), (listing), (pseudo)) : T("{0}\n\n--- Листинг (адрес: байты  инструкция) ---\n{1}", (head), (listing));
}

export function buildOverviewPrompt(env, units) {
  const row = f => `${(f.name || 'sub_' + (f.entry & 0x3FFF).toString(16)).padEnd(18)} ${bankAddr(f.entry >> 14, f.entry & 0x3FFF)}  ${f.kind === 'block' ? T('[код вне подпрограмм] ') : ''}${f.title || ''}`;
  return [...programHeader(env), T("Разобрано частей: {0}.", (units.length)),
    T("--- Части программы (имя, адрес, что делает) ---\n{0}", (units.map(row).join('\n')))].join('\n');
}

// ---------- разбор ответов ----------
export function parseJson(text) {
  const i = text.indexOf('{'), j = text.lastIndexOf('}');
  if (i < 0 || j < i) throw new Error(T('ИИ вернул не JSON'));
  const s = text.slice(i, j + 1);
  try { return JSON.parse(s); } catch { /* пробуем поправить */ }
  try { return JSON.parse(s.replace(/,\s*([}\]])/g, '$1')); } catch (e) { throw new Error(T('повреждённый JSON от ИИ: ') + e.message); }
}
export const num = s => { if (typeof s === 'number') return s; const m = /\b(?:0x|\$|#)?([0-9a-f]{1,4})\b/i.exec(String(s || '')); return m ? parseInt(m[1], 16) : NaN; };
// логический адрес (в обозначениях листинга) → физический
// адрес листинга → физический: своё окно — банк функции, системные переменные — банк 5, прочие окна — как в машине
export function toPhys(la_, ctx, map) {
  if (!(la_ >= 0) || la_ > 0xFFFF) return null;
  if (la_ >= 0x5C00 && la_ <= 0x5CB5) return (5 << 14) | (la_ & 0x3FFF);
  const w = la_ >> 14;
  const pg = w === ctx.win ? ctx.page : (map || [])[w];
  return pg === undefined || pg === null ? null : (pg << 14) | (la_ & 0x3FFF);
}
// адрес из ответа модели → логический: модели часто пишут смещение без окна (0x12 вместо 0x8012);
// если адрес без битов окна попадает в диапазон функции — это адрес внутри функции
function inWin(la_, ctx) {
  const base = ctx.win << 14;
  if (!(ctx.win > 0) || la_ >= 0x4000) return la_;
  const lo = ctx.entry & 0x3FFF, hi = ctx.end != null ? ctx.end & 0x3FFF : lo + 1;
  return la_ >= lo && la_ < hi ? base | la_ : la_;
}
// адрес комментария → физический адрес начала инструкции функции: адрес из середины инструкции
// подтягивается к её началу, адрес вне функции отбрасывается (модель могла ошибиться окном или смещением)
export function insnPhys(la_, ctx) {
  const p = toPhys(inWin(la_, ctx), ctx, ctx.map);
  if (p === null || (p >> 14) !== ctx.page) return null;
  const off = p & 0x3FFF, lo = ctx.entry & 0x3FFF, hi = ctx.end != null ? ctx.end & 0x3FFF : off + 1;
  if (off < lo || off >= hi) return null;
  const offs = (ctx.addrs || []).map(a => a & 0x3FFF);
  if (!offs.length) return p;
  let k = -1;
  for (let i = 0; i < offs.length && offs[i] <= off; i++) k = i;
  return k < 0 ? null : (ctx.page << 14) | offs[k];
}
// логический адрес начала инструкции → { m: мнемоника, t: текст инструкции } из листинга (адрес: байты  инструкция)
export function mnemonics(ctx) {
  const m = new Map();
  for (const l of String(ctx.asm || '').split('\n')) {
    const x = /^\s*(0x[0-9a-f]{1,4}):\s+((?:[0-9a-f]{2} ){0,5}[0-9a-f]{2})\s{2,}(\S.*?)\s*(?:;.*)?$/i.exec(l);    // байты через пробел, затем ≥ 2 пробелов
    if (x) m.set(+x[1], { m: x[3].split(/\s+/)[0].toLowerCase(), t: x[3].toLowerCase() });
  }
  return m;
}
// пересказ инструкции («записать A в HL», «инкрементировать HL», «и отправить A на порт #FE»): в комментарии нет ни одного
// слова сверх того, что уже есть в инструкции (регистры, числа, цель вызова), её мнемоники и общих глаголов
function restates(text, insn) {
  const src = String(insn && insn.t || '').replace(/^\$|^0x|^#/g, ''), norm = w => w.replace(/^(0x|\$|#)/, '').replace(/^sub_/, '');
  for (const w of String(text).toLowerCase().split(/[^a-zа-яё0-9$#]+/)) {
    if (!w || w.length < 2 || STOP.has(w) || MNEM.has(w) || VERB.test(w) || src.includes(norm(w))) continue;
    if (/^(?:[abcdehl]|ix|iy|i|r|f|hl|bc|de|sp|af|ixl|ixh|iyl|iyh)'?$/.test(w)) continue;
    return false;                                      // содержательное слово — комментарий не пересказ
  }
  return true;
}
function trivial(text, insn) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length < 8) return true;
  if (BARE.test(t)) return true;
  if (/^(reti?|retn|nop)$/.test(insn && insn.m || '') && t.length < 24) return true;
  return restates(t, insn);
}
// имя из ответа → метка: заглавные, без адресов ($8002, 0x61a8 — модели любят вставить их в имя) и лишних знаков
export function cleanName(s) {
  return String(s || '').replace(/(?:\$|0x|#|&h)[0-9a-f]{2,4}\b/gi, '').toUpperCase().replace(/[^A-Z0-9_.]/g, '_').replace(/_+/g, '_').replace(/^[^A-Z_.]+/, '').replace(/_+$/, '').slice(0, 24).replace(/[._]+$/, '');
}
export function normalize(j, ctx, model, env = {}) {
  const nm = cleanName(j.name).replace(/\./g, '');
  let name = validLabel(nm) ? nm : 'SUB_' + (ctx.entry & 0x3FFF).toString(16).toUpperCase().padStart(4, '0');
  // имя занято другой функцией или меткой — суффикс-номер (прежнее имя этой функции оставить можно)
  if (env.taken && env.taken.has(name.toLowerCase()) && (ctx.name || '').toUpperCase() !== name) {
    for (let i = 2; i < 100; i++) { const c = (name.slice(0, 24 - String(i).length) + '_' + i); if (!env.taken.has(c.toLowerCase())) { name = c; break; } }
  }
  const mn = mnemonics(ctx);
  const comments = [], seenP = new Set();
  addComments(comments, seenP, j.comments, ctx, mn);
  const vars = varsOf(j.variables, ctx, env), labels = labelsOf(j.labels, ctx, env, name);
  return { source: 'ai', model: model || '', name, title: String(j.title || '').slice(0, 80), summary: String(j.description || '').slice(0, 900),
    proto: `IN ${(j.inputs || []).join('; ') || '-'} → OUT ${(j.outputs || []).join('; ') || '-'}`, inputs: (j.inputs || []).slice(0, 8).map(String), outputs: (j.outputs || []).slice(0, 8).map(String),
    comments, vars, labels, callees: (j.callees || []).slice(0, 12).map(c => (typeof c === 'string' ? c : `${c.name || ''}${c.role ? ' — ' + c.role : ''}`)), accepted: false };
}
function addComments(comments, seenP, list, ctx, mn) {
  for (const c of list || []) {
    if (!c || !c.addr || !c.text) continue;
    const p = insnPhys(num(c.addr), ctx);
    const text = String(c.text).replace(/\s+/g, ' ').trim().slice(0, 160);
    if (p !== null && comments.length < 16 && !seenP.has(p) && !trivial(text, mn.get(p & 0xFFFF))) { seenP.add(p); comments.push([p, text]); }
  }
}
// метки от ИИ — входы в середину кода и цели переходов: адрес — начало инструкции листинга и начало базового блока,
// имя — годное и не занятое; при принятии функции становятся метками проекта
function labelsOf(list, ctx, env, fname) {
  const out = [], seen = new Set(), lead = new Set((ctx.leaders || []).map(a => a & 0x3FFF)), ep = ctx.entry & 0x3FFF;
  for (const l of list || []) {
    if (!l || !l.addr || !l.name || out.length >= 8) continue;
    const p = insnPhys(num(l.addr), ctx), off = p === null ? -1 : p & 0x3FFF;
    if (p === null || off === ep || (lead.size && !lead.has(off))) continue;
    const name = cleanName(l.name).replace(/\./g, '');
    if (name === fname) continue;                                   // имя самой функции не дублируется меткой внутри
    if (!name || name.length < 3 || REGNAME.test(name) || /^(SUB|LOC)_/.test(name) || !validLabel(name) || seen.has(name) || out.some(x => x[0] === p)) continue;
    if (env.taken && env.taken.has(name.toLowerCase())) continue;
    seen.add(name); out.push([p, name]);
  }
  return out;
}
// последующие части крупной функции: что делает часть — в notes, комментарии и переменные добавляются к первым
export function mergePart(rec, j, ctx, env = {}) {
  const part = String(j.part || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (part) rec.notes = [rec.notes, part].filter(Boolean).join('\n');
  addComments(rec.comments, new Set(rec.comments.map(([p]) => p)), j.comments, ctx, mnemonics(ctx));
  for (const v of varsOf(j.variables, ctx, env)) if (rec.vars.length < 16 && !rec.vars.some(x => x.name === v.name || x.phys === v.phys)) rec.vars.push(v);
  return rec;
}

// переменные от ИИ: чистим тип («byte|word|…» из схемы → byte), отбрасываем дубли имён и имена,
// уже занятые другим адресом (системная переменная FRAMES не может зваться так же в банке 2)
const REGNAME = /^[ABCDEFHLIR]$|^(AF|BC|DE|HL|IX|IY|SP|PC|IXL|IXH|IYL|IYH)'?$/;      // имя регистра — модель часто называет так «переменную»
const TYPES = [[/ptr|point|указ/, 'ptr'], [/word|u16|i16|^w\b/, 'word'], [/bytes|arr|массив|буфер|строк|blob|block/i, 'bytes'], [/i8/, 'i8'], [/i16/, 'i16']];
function typeOf(t, size) {
  const s0 = String(t || '').toLowerCase().split(/[|/,]/)[0].trim();
  for (const [re, v] of TYPES) if (re.test(s0)) return v;
  return size > 1 ? 'word' : 'byte';
}
function varsOf(list, ctx, env = {}) {
  const vars = [], seen = new Set();
  for (const v of list || []) {
    if (!v || !v.addr || !v.name) continue;
    const la_ = num(v.addr), p = toPhys(inWin(la_, ctx), ctx, ctx.map);
    if (p === null || vars.length >= 16) continue;
    const name = cleanName(v.name).replace(/\./g, '');
    if (!name || name.length < 3 || REGNAME.test(name) || /^SUB_/.test(name) || !validLabel(name) || seen.has(name) || vars.some(x => x.phys === p)) continue;   // «HL», «A», «BW» — не имена; один адрес — одно имя
    if (env.varTaken && env.varTaken(name, la_, p)) continue;
    seen.add(name);
    const size = Math.max(1, Math.min(256, +v.size || 0)) || 1;
    vars.push({ phys: p, name, type: typeOf(v.type, size), size, comment: String(v.comment || '').slice(0, 120) });
  }
  return vars;
}
// обзор программы → запись аннотаций
export function overviewOf(j, model, extra = {}) {
  const parts = (j.parts || []).filter(p => p && p.name).slice(0, 30).map(p => ({ name: String(p.name).slice(0, 40), role: String(p.role || '').slice(0, 200) }));
  return { title: String(j.title || '').slice(0, 120), text: String(j.summary || '').trim().slice(0, 8000), parts, model: model || '', time: Date.now(), ...extra };
}
// обзор — документ Markdown
export function overviewMarkdown(o, env = {}) {
  const out = [`# ${o.title || T('Обзор программы')}`, ''];
  for (const l of programHeader(env)) out.push(l);
  out.push('', o.text || '', '');
  if (o.parts && o.parts.length) { out.push(T('## Части программы'), ''); for (const p of o.parts) out.push(`- **${p.name}** — ${p.role}`); out.push(''); }
  out.push(T("_Разобрано моделью {0} в zxdbg_", (o.model || '?')));
  return out.join('\n');
}
