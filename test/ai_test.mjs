// Разбор программы моделью — без самой модели: план разбора (единицы кода, слияние осколков, порядок, лимит),
// дробление крупного листинга по началам блоков, промпт с контекстом программы, разбор и чистка ответа, обзор.
//   node test/ai_test.mjs
import { FN_SCHEMA, PART_SCHEMA, OVERVIEW_SCHEMA, cleanName, systemPrompt, systemPromptPart, systemPromptOverview, buildPlan, splitContext, buildPrompt, buildOverviewPrompt,
  parseJson, normalize, mergePart, overviewOf, overviewMarkdown } from '../js/aicore.js';

let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const B = p => p << 14;

// ---------- план разбора ----------
{
  const F = (page, off, end, insns, calls, kind = 'sub') => ({ entry: B(page) | off, page, off, end: B(page) | end, insns, calls, kind });
  const funcs = [F(2, 0x100, 0x130, 20, 0), F(2, 0x200, 0x260, 40, 2), F(2, 0x300, 0x400, 100, 1, 'block'), F(2, 0x380, 0x400, 30, 0, 'part'), F(2, 0x500, 0x504, 2, 0), F(2, 0x600, 0x620, 8, 0)];
  const p = buildPlan(funcs, { isDone: f => f.off === 0x600 });
  ok(same(p.units.map(f => f.off), [0x100, 0x300, 0x200]), `план: сначала вызываемые, при равенстве — по адресу: ${p.units.map(f => f.off.toString(16)).join(' ')}`);
  ok(same(p.stat, { total: 6, sys: 0, small: 1, covered: 1, done: 1, more: 0 }), `план: итоги ${JSON.stringify(p.stat)} (осколок внутри блока, короче 4 команд, уже разобранная)`);
  const sysFns = [...funcs, { ...F(5, 0x1b00, 0x1b14, 12, 0), sys: true }], done = { isDone: f => f.off === 0x600 };
  const ps = buildPlan(sysFns, done);
  ok(ps.stat.sys === 1 && ps.units.length === 3 && !ps.units.some(f => f.off === 0x1b00) && buildPlan(sysFns, { ...done, skip: () => false }).units.length === 4, 'план: служебный код (рутины редактора 128K в ОЗУ) пропускается, если не выключить skip');
  const p2 = buildPlan(funcs, { maxUnits: 2 });
  ok(p2.units.length === 2 && p2.stat.more === 2 && p2.stat.done === 0, `план: лимит 2 — ещё ${p2.stat.more} за пределами`);
  ok(buildPlan([]).units.length === 0 && buildPlan(funcs, { pages: [5] }).units.length === 0 && buildPlan(funcs, { pages: [2, 5] }).units.length === 4, 'план: пустой список, чужой банк');
  const p3 = buildPlan(funcs, { minInsns: 50 });
  ok(same(p3.units.map(f => f.off), [0x300]) && p3.stat.small === 5, 'план: minInsns отсекает мелкие подпрограммы');
  // вход из двух команд, в который входят по call (одно из нескольких входов диспетчера банков), — тоже единица, после обычных функций
  const tiny = [F(2, 0x700, 0x704, 2, 0), F(2, 0x710, 0x714, 2, 0), F(2, 0x100, 0x130, 20, 0)];
  tiny[1].callers = 3;
  const pt = buildPlan(tiny);
  ok(same(pt.units.map(f => f.off), [0x100, 0x710]) && pt.stat.small === 1, 'план: короткий вход с вызовами разбирается после обычных функций, без вызовов — мелкий');
}

// ---------- листинг по частям ----------
const line = (a, i) => `  0x${a.toString(16).padStart(4, '0')}: 3e ${i.toString(16).padStart(2, '0')}       ld a,$${i.toString(16).padStart(2, '0')}`;
{
  const n = 450, addrs = Array.from({ length: n }, (_, i) => 0x8000 + i * 2), asm = addrs.map((a, i) => line(a, i % 256)).join('\n');
  const leaders = [0, 170, 190, 300, 330, 420].map(i => addrs[i]);
  const ch = splitContext({ asm, addrs, leaders, pseudo: 'x = 1;\n', win: 2 }, 200);
  ok(ch.length === 3 && same(ch.map(c => c.addrs.length), [190, 140, 120]), `части: 450 строк → ${ch.map(c => c.addrs.length).join(' + ')} (разрезы по началам блоков в пределах 200 строк)`);
  ok(ch.every((c, k) => c.part === k && c.parts === 3) && same(ch[0].range, [addrs[0], addrs[189]]) && same(ch[2].range, [addrs[330], addrs[449]]), 'части: номера, диапазоны адресов');
  ok(ch[0].pseudo === 'x = 1;\n' && ch[1].pseudo === '' && ch[2].pseudo === '' && ch[1].asm.split('\n').length === 140 && ch[1].asm.startsWith(line(addrs[190], 190 % 256)), 'части: псевдокод только у первой, листинг — свой кусок');
  ok(same(splitContext({ asm, addrs, leaders: [] }, 200).map(c => c.addrs.length), [200, 200, 50]), 'части: без начал блоков — ровно по 200 строк');
  const one = splitContext({ asm: asm.split('\n').slice(0, 200).join('\n'), addrs: addrs.slice(0, 200), leaders }, 200);
  ok(one.length === 1 && one[0].part === 0 && one[0].parts === 1 && one[0].pseudo === undefined && one[0].asm.includes('0x80'), 'части: 200 строк — один запрос');
}

// ---------- JSON ----------
{
  ok(same(parseJson('{"a":1}'), { a: 1 }) && same(parseJson('Вот ответ:\n```json\n{"a": [1, 2]}\n```\nконец'), { a: [1, 2] }), 'JSON: чистый и в fenced-блоке с текстом вокруг');
  ok(same(parseJson('{"a": 1, "b": [1, 2,],}'), { a: 1, b: [1, 2] }), 'JSON: висячие запятые исправляются');
  let err = '';
  try { parseJson('никакого json тут нет'); } catch (e) { err = e.message; }
  try { parseJson('{"a": '); } catch (e) { err += ' | ' + e.message; }
  ok(err === 'ИИ вернул не JSON | ИИ вернул не JSON', `JSON: ошибки — «${err}»`);
}

// ---------- разбор ответа ----------
const CTX = {
  entry: B(2) | 0x0100, page: 2, win: 2, end: B(2) | 0x0110, kind: 'sub', name: null, map: [8, 5, 2, 0],
  asm: ['  0x8100: c5           push bc', '  0x8101: 21 78 5c      ld hl,$5c78', '  0x8104: 3e 05         ld a,$05', '  0x8106: cd 00 81      call $8100', '  0x8109: 76            halt', '  0x810a: c9            ret'].join('\n'),
  addrs: [0x8100, 0x8101, 0x8104, 0x8106, 0x8109, 0x810a],
};
{
  const j = { name: 'clear screen!', title: 'Очистка экрана', description: 'Заполняет экран нулями.', inputs: ['HL — адрес'], outputs: ['A — 0'], variables: [
    { addr: '0x5c78', name: 'FRAMES', type: 'u8', size: 1, comment: 'счётчик кадров' }, { addr: '0x5c78', name: 'FRAMES', type: 'u8', size: 1, comment: '' },
    { addr: '0x8101', name: 'ptr_screen', type: 'ptr', size: 2, comment: '' }, { addr: '0x8101', name: 'hl', type: 'u8', size: 1 }, { addr: '0x8101', name: 'bw', type: 'u8', size: 1 }, { addr: '0x8101', name: 'counter $8003', type: 'u8', size: 1 }, { addr: 'nope', name: 'X', type: 'u8', size: 1 }], callees: [{ name: 'sub_8100', role: 'рекурсия' }, 'PRINT'] };
  const r = normalize(j, CTX, 'test-model', {});
  ok(r.name === 'CLEAR_SCREEN' && r.source === 'ai' && r.model === 'test-model' && r.title === 'Очистка экрана' && r.summary === 'Заполняет экран нулями.' && r.accepted === false, `ответ: имя «${r.name}», название, описание`);
  ok(r.proto === 'IN HL — адрес → OUT A — 0' && same(r.inputs, ['HL — адрес']) && same(r.callees, ['sub_8100 — рекурсия', 'PRINT']), 'ответ: прототип и вызовы');
  ok(same(r.vars, [{ phys: B(5) | 0x1c78, name: 'FRAMES', type: 'byte', size: 1, comment: 'счётчик кадров' }, { phys: B(2) | 0x0101, name: 'PTR_SCREEN', type: 'ptr', size: 2, comment: '' }]), 'ответ: переменные — системная в банке 5, дубли, регистры и адреса без значения отброшены');
  const taken = normalize({ ...j, variables: [] }, CTX, 'm', { varTaken: (n, la) => n === 'FRAMES' });
  ok(taken.vars.length === 0, 'ответ: имя, занятое другим адресом, отбрасывается (varTaken)');
  // метки входов в середину кода: только начала блоков листинга, не сам вход, годные и не занятые имена
  const ctxL = { ...CTX, leaders: [0x8100, 0x8104, 0x8109] };
  const rl = normalize({ name: 'WAIT_FRAME', labels: [
    { addr: '0x8104', name: 'set counter' }, { addr: '0x8109', name: 'WAIT_FRAME' }, { addr: '0x8101', name: 'NOT_LEADER' }, { addr: '0x8100', name: 'ENTRY' },
    { addr: '0x8109', name: 'hl' }, { addr: '0x8109', name: 'loc_x' }, { addr: 'zz', name: 'X' }, { addr: '0x8109', name: 'CLS' }, { addr: '0x109', name: 'WAIT_INTR' }] }, ctxL, 'm', { taken: new Set(['cls']) });
  ok(same(rl.labels, [[B(2) | 0x0104, 'SET_COUNTER'], [B(2) | 0x0109, 'WAIT_INTR']]), `ответ: метки входов ${JSON.stringify(rl.labels)} (начало блока, не вход, без регистров/занятых/своего имени)`);
  ok(FN_SCHEMA.properties.labels.items.required.join() === 'addr,name', 'схема: поле labels');
}
{
  // комментарии: к началу инструкции, только внутри функции, без пересказа ret/«начало функции»
  const j = { name: 'WAIT', title: '', description: '', comments: [
    { addr: '0x8102', text: 'адрес счётчика кадров' },        // середина ld hl,$5c78 → 0x8101
    { addr: '0x12', text: 'смещение без окна' },               // внутри диапазона → 0x8102 → 0x8101 (уже занят)
    { addr: '0x8100', text: 'Начало функции' },                // пересказ — отброшено
    { addr: '0x810a', text: 'Возврат из функции' }, { addr: '0x8109', text: 'Return' }, { addr: '0x8106', text: 'Вызов' },
    { addr: '0x8109', text: 'halt ждёт прерывание — задержка на один кадр' },
    { addr: '0x8200', text: 'вне функции' }, { addr: 'zz', text: 'не адрес' }, { text: 'без адреса' }] };
  const r = normalize(j, CTX, 'm', {});
  ok(same(r.comments, [[B(2) | 0x0101, 'адрес счётчика кадров'], [B(2) | 0x0109, 'halt ждёт прерывание — задержка на один кадр']]), `ответ: комментарии ${JSON.stringify(r.comments)}`);
  ok(normalize({ name: '123', comments: [] }, CTX, 'm', {}).name === 'SUB_0100' && cleanName('fill $8002 bytes') === 'FILL_BYTES' && cleanName('Init. $61A8') === 'INIT' && cleanName('подпрограмма $61a8') === '' && cleanName('read_key__') === 'READ_KEY', 'ответ: негодное имя → SUB_XXXX; адреса и лишние знаки из имён убираются');
  ok(normalize({ name: 'CLS', comments: [] }, CTX, 'm', { taken: new Set(['cls']) }).name === 'CLS_2' && normalize({ name: 'CLS', comments: [] }, { ...CTX, name: 'CLS' }, 'm', { taken: new Set(['cls']) }).name === 'CLS', 'ответ: занятое имя — суффикс, своё прежнее имя остаётся');
  const part = mergePart({ ...r, comments: [...r.comments], vars: [], notes: '' }, { part: 'вторая часть: обнуляет атрибуты', comments: [{ addr: '0x8109', text: 'уже прокомментировано' }, { addr: '0x8104', text: 'число страниц' }], variables: [] }, CTX, {});
  ok(part.notes === 'вторая часть: обнуляет атрибуты' && part.comments.length === 3 && part.comments[2][1] === 'число страниц', 'ответ: часть крупной функции — заметка и новые комментарии без повторов');
}

{
  // пересказ инструкции («записать 0xaa в HL») не попадает в комментарии, смысл («бордюр: цвет из счётчика») — остаётся
  const C = { ...CTX, asm: ['  0x8100: 36 aa         ld (hl),$aa', '  0x8102: d3 fe         out ($fe),a', '  0x8104: cd 3c 80      call $803c', '  0x8107: 23            inc hl', '  0x8108: 3e 05         ld a,$05', '  0x810a: c9            ret'].join('\n'),
    addrs: [0x8100, 0x8102, 0x8104, 0x8107, 0x8108, 0x810a] };
  const r = normalize({ name: 'X', comments: [{ addr: '0x8100', text: 'записать 0xaa в HL' }, { addr: '0x8102', text: 'и отправить A на порт #FE' }, { addr: '0x8104', text: 'и вызвать sub_803c' },
    { addr: '0x8108', text: 'Load A with $05' }, { addr: '0x8107', text: 'переход к следующему байту атрибутов' }, { addr: '0x8102', text: 'бордюр: цвет из счётчика' }] }, C, 'm', {});
  ok(same(r.comments.map(([p, t]) => [p & 0x3FFF, t]), [[0x0107, 'переход к следующему байту атрибутов'], [0x0102, 'бордюр: цвет из счётчика']]), `ответ: пересказ инструкции отбрасывается, смысл остаётся — ${JSON.stringify(r.comments.map(x => x[1]))}`);
}

// ---------- промпт ----------
const ENV = { name: 'demo.tap', machine: 'ZX Spectrum 128K', hasAy: true, blocks: [
  { name: 'loader', type: 0, page: 5, start: 0x5ccb, length: 0x177 }, { name: 'main', type: 3, page: 5, start: 0x61a8, length: 0x3e70 }], entry: { page: 5, addr: 0x61a8, why: 'tape' },
  known: [{ name: 'SET_BANK', title: 'выбор банка', page: 2, entry: B(2) | 0x0200 }, { name: 'OTHER_BANK', title: '', page: 3, entry: B(3) | 0x0200 }] };
const ctxFull = { ...CTX, regs: { in: ['HL'], out: ['A'], mod: ['BC'], keep: ['DE'] }, features: ['halt', 'AY: 2 записей данных'], callees: [{ name: 'SET_BANK', n: 1, title: 'выбор банка', proto: 'IN A → OUT -; MOD -' }],
  callers: [{ from: 0x80f0, name: 'MAIN' }], vars: [], hits: 42, pseudo: 'a = 5;\n' };
{
  const p = buildPrompt(ctxFull, ENV), L = p.split('\n');
  ok(L[0] === 'Программа: demo.tap. Машина: ZX Spectrum 128K, AY-3-8910.' && L[1].startsWith('Загружено: BASIC «loader» → банк 5:$5ccb+$177; код «main» → банк 5:$61a8+$3e70') && L[2].startsWith('Вход программы: банк 5:$61a8'), `промпт: программа, что загружено, вход\n    ${L[0]}\n    ${L[1]}`);
  ok(/Функция лежит в банке 2, окно \$8000/.test(p) && p.includes('Прототип: IN HL; OUT A; MOD BC; сохраняет DE') && p.includes('Особенности: halt; AY: 2 записей данных') && p.includes('Вызывает: SET_BANK (1) — выбор банка [IN A → OUT -; MOD -]') && p.includes('Вызывается из: MAIN @0x80f0') && p.includes('Исполнялась: 42 попаданий.'), 'промпт: адрес, прототип, особенности, вызовы, исполнения');
  ok(p.includes('Уже разобрано в этом банке (1): SET_BANK — выбор банка') && !p.includes('OTHER_BANK') && p.includes('--- Псевдокод ---\na = 5;') && p.includes('0x8101: 21 78 5c'), 'промпт: известные имена того же банка, листинг, псевдокод');
  ok(!/Это не подпрограмма/.test(p), 'промпт: подпрограмма — без пометки о коде вне подпрограмм');
  const blk = buildPrompt({ ...ctxFull, kind: 'block', callees: [], callers: [], hits: 0, title: 'Главный цикл', features: [...ctxFull.features, 'MOD: BC', 'сохраняет: DE'] }, ENV);
  ok(/Это не подпрограмма: код, в который входят переходом/.test(blk) && blk.includes('Статических вызовов нет — это часть основной программы.') && blk.includes('Ничего не вызывает.') && blk.includes('Не исполнялась: код найден статически.') && blk.includes('Известно: Главный цикл') && !blk.includes('Прототип:') && !blk.includes('MOD: BC') && blk.includes('Особенности: halt; AY: 2 записей данных'), 'промпт: код вне подпрограмм — назвать по роли в программе, без прототипа по регистрам');
  const parts = splitContext({ ...ctxFull, asm: ctxFull.asm, addrs: ctxFull.addrs }, 3);
  const pp = buildPrompt({ ...parts[1], range: [0x8106, 0x810a] }, ENV);
  ok(pp.includes('Это часть 2 из 2 одной большой функции: строки 0x8106–0x810a.') && !pp.includes('--- Псевдокод ---') && !pp.includes('0x8100: c5') && pp.includes('0x8106: cd 00 81'), 'промпт: часть крупной функции — без псевдокода, со своим куском листинга');
  const bare = buildPrompt({ ...CTX, regs: { in: [], out: [], mod: [], keep: [] }, features: [], callees: [], callers: [], vars: [], hits: 0, pseudo: '' }, {});
  ok(bare.startsWith('Программа: снапшот. Машина: ZX Spectrum.\n') && bare.includes('Вызывается через таблицу/указатель (статических вызовов нет).') && !bare.includes('Загружено:') && !bare.includes('--- Псевдокод'), 'промпт: без сведений о программе — только заголовок и листинг');
}

// ---------- обзор ----------
{
  const units = [{ entry: B(5) | 0x21a8, name: 'START', title: 'Инициализация', kind: 'block' }, { entry: B(5) | 0x21ff, name: 'SET_BANK', title: 'Выбор банка', kind: 'sub' }];
  const p = buildOverviewPrompt(ENV, units);
  ok(p.startsWith('Программа: demo.tap.') && p.includes('Разобрано частей: 2.') && p.includes('START'.padEnd(18) + ' банк 5:$21a8  [код вне подпрограмм] Инициализация') && p.includes('SET_BANK'.padEnd(18) + ' банк 5:$21ff  Выбор банка'), 'обзор: промпт — сведения и таблица частей');
  const o = overviewOf({ title: 'Демо 128K', summary: '  Программа — демо.\nОна делает вот что.  ', parts: [{ name: 'START', role: 'старт' }, { name: '', role: 'x' }, 'мусор'] }, 'llama', { units: 2 });
  ok(o.title === 'Демо 128K' && o.text === 'Программа — демо.\nОна делает вот что.' && same(o.parts, [{ name: 'START', role: 'старт' }]) && o.model === 'llama' && o.units === 2 && o.time > 0, 'обзор: запись аннотаций');
  const md = overviewMarkdown(o, ENV);
  ok(md.startsWith('# Демо 128K\n\nПрограмма: demo.tap.') && md.includes('\nПрограмма — демо.\n') && md.includes('## Части программы\n\n- **START** — старт') && md.includes('_Разобрано моделью llama в zxdbg_'), 'обзор: документ Markdown');
}

// ---------- схемы и системные промпты ----------
{
  for (const [name, sc, req] of [['FN', FN_SCHEMA, ['name', 'title', 'description', 'comments']], ['PART', PART_SCHEMA, ['part', 'comments']], ['OVERVIEW', OVERVIEW_SCHEMA, ['title', 'summary']]]) {
    const types = Object.values(sc.properties).every(p => p.type);
    ok(sc.type === 'object' && same(sc.required, req) && types && JSON.stringify(JSON.parse(JSON.stringify(sc))) === JSON.stringify(sc), `схема ${name}: обязательные поля ${req.join(', ')}, сериализуется`);
  }
  const sys = systemPrompt();
  ok(/Ты — реверс-инженер/.test(sys) && sys.includes('{0}') === false && sys.includes('{1}') === false && /НЕ комментируй ret, jp, jr, nop/.test(sys) && /по роли в программе: START, MAIN_LOOP, ISR/.test(sys) && /в description перечисляй конкретные действия/.test(sys), 'системный промпт: правила комментариев, конкретности и имени');
  ok(/Стандартные приёмы ZX Spectrum/.test(sys) && /out \(\$fe\),a/.test(sys) && /halt при включённых прерываниях/.test(sys) && /\$7ffd/.test(sys) && /AY-3-8910/.test(sys) && /rst \$10/.test(sys), 'системный промпт: шпаргалка по идиомам ZX (бордюр, halt, банки, AY, rst)');
  ok(/остальные части разбираются отдельно/.test(systemPromptPart()) && /10–25 предложений/.test(systemPromptOverview()) && /JSON-объект/.test(systemPromptOverview()), 'системные промпты: часть функции и обзор');
}
console.log(fails ? `ai: ${fails} FAIL` : 'ai: ok');
process.exit(fails ? 1 : 0);
