// Мастер открытия файла — чистая логика (js/openplan.js): каким файлам показываться, какую модель отметить,
// чем модель мешает файлу и какой план действий выходит из выбранных параметров
import { fileGroup, wizardWanted, pickWizardItem, defaultModelFor, modelIssues, planActions, romIdFor, sizeText, tapeReport } from '../js/openplan.js';

let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (c) return; fails++; };
const models = [
  { id: 's48', trdos: {}, roms: [{ name: '48K BASIC' }] },
  { id: 's128', trdos: {}, roms: [{ name: 'ROM0 редактор 128K' }, { name: 'ROM1 48K BASIC' }] },
  { id: 'plus3', trdos: null, roms: [{ name: 'ROM0 48K BASIC' }] },
];

// ---- группы: мастеру есть что спрашивать у снимков, носителей, ПЗУ и бинарников; метки и проекты — сразу
ok(['sna', 'z80', 'szx'].every(k => fileGroup(k) === 'snapshot') && ['tap', 'tzx', 'pzx'].every(k => fileGroup(k) === 'tape') && ['trd', 'scl'].every(k => fileGroup(k) === 'disk') && fileGroup('rom') === 'rom' && ['bin', 'zx', 'unknown'].every(k => fileGroup(k) === 'bin'), 'группы: снимки, ленты, диски, ПЗУ, бинарники');
ok(['sym', 'lst', 'skool', 'ctl', 'ref', 'map', 'zxdbg', 'pok', 'sld'].every(k => fileGroup(k) === null) && fileGroup('чушь') === null, 'метки, листинги, карты, проекты и поки — без группы (открываются без мастера)');

// ---- показывать ли
ok(wizardWanted('sna', {}) && wizardWanted('tap') && wizardWanted('unknown', { openWizardSkip: {} }), 'по умолчанию мастер показывается для всех своих групп');
ok(!wizardWanted('sna', { openWizard: false }) && !wizardWanted('bin', { openWizard: false, forced: true }) , 'выключен в настройках — не показывается');
const st = { openWizardSkip: { tape: true, bin: true } };
ok(!wizardWanted('tap', st) && !wizardWanted('unknown', st) && wizardWanted('trd', st) && wizardWanted('z80', st), '«больше не спрашивать»: ленты и бинарники пропущены, диски и снимки спрашиваются');
ok(wizardWanted('tap', { ...st, openWizard: false }, true) && wizardWanted('sna', { openWizard: false }, true), '«Открыть с параметрами…» спрашивает всегда');
ok(!wizardWanted('sym', {}, true) && !wizardWanted('sym', {}), 'меткам мастер не нужен даже по команде');

const pick = pickWizardItem([{ kind: 'sym', name: 'a.sym' }, { kind: 'sym', name: 'b.sym' }]);
ok(pickWizardItem([{ kind: 'sym', name: 'a.sym' }, { kind: 'tap', name: 'b.tap' }, { kind: 'z80', name: 'c.z80' }])?.name === 'b.tap' && pick === null, 'спрашивают про первый файл с группой; только метки — не о чем спрашивать');

// ---- какую модель отметить
ok(defaultModelFor({ group: 'snapshot', modelHint: 's48' }, 's128', models).id === 's48' && defaultModelFor({ group: 'snapshot', modelHint: 's48' }, 's128', models).why === 'file', 'снимок 48K: модель из файла');
ok(defaultModelFor({ group: 'snapshot', modelHint: 'pentagon512' }, 's128', models).id === 's128' && defaultModelFor({ group: 'snapshot', modelHint: null }, 's48', models).id === 's48', 'снимок с неопределившейся моделью или моделью вне списка: текущая');
ok(defaultModelFor({ group: 'disk' }, 'plus3', models).id === 's48' && defaultModelFor({ group: 'disk' }, 'plus3', models).why === 'disk', 'диск на модели без дисковода: первая модель с дисководом');
ok(defaultModelFor({ group: 'disk' }, 's128', models).id === 's128' && defaultModelFor({ group: 'tape' }, 'plus3', models).id === 'plus3', 'диск на 128K и лента на любой модели: текущая');
ok(defaultModelFor({ group: 'tape' }, 'x2000', models).id === 's48', 'текущей модели нет в списке: первая');

// ---- чем модель мешает файлу
let iss = modelIssues({ group: 'tape' }, { ...models[0], missing: ['48K BASIC', 'TR-DOS'] });
ok(iss.length === 2 && /нет ПЗУ BASIC/.test(iss[0]) && /TR-DOS/.test(iss[1]) && !/48K BASIC/.test(iss[1]), `лента без ПЗУ BASIC: ${iss.join(' | ')}`);
iss = modelIssues({ group: 'disk' }, { ...models[2], missing: [] });
ok(iss.length === 1 && /контроллера/.test(iss[0]), `диск на +3: ${iss[0]}`);
iss = modelIssues({ group: 'snapshot' }, { ...models[0], missing: ['TR-DOS'] });
ok(iss.length === 1 && iss[0] === 'нет ПЗУ: TR-DOS', `снимок без TR-DOS: ${iss[0]}`);
ok(modelIssues({ group: 'snapshot' }, { ...models[1], missing: [] }).length === 0, 'всё на месте — без замечаний');

// ---- план действий
const ids = a => a.map(x => x.id).join(' ');
let a = planActions({ group: 'tape' }, { model: 's128', modelName: 'Spectrum 128K', tape: 'load', waitTape: true, analysis: true, open: ['functions', 'screen'] });
ok(ids(a) === 'model insert tape-load wait-tape analysis open' && a.every(x => !x.paid) && a[0].model === 's128' && a[a.length - 1].views.join() === 'functions,screen', `лента с загрузкой: ${ids(a)}`);
a = planActions({ group: 'tape' }, { model: 'auto', tape: 'insert' });
ok(ids(a) === 'insert analysis', `лента «только вставить», модель «по файлу»: ${ids(a)}`);
a = planActions({ group: 'tape' }, { tape: 'load', waitTape: true, analysis: false, ai: { pages: 'pc', limit: 20 } });
ok(ids(a) === 'insert tape-load wait-tape ai' && a[3].paid === true && a[3].max === 20 && /до 20 функций/.test(a[3].title), `ИИ отмечен платным с лимитом: ${ids(a)} · ${a[3].title}`);
a = planActions({ group: 'disk' }, { model: 's48', disk: 'boot', run: { frames: 300 }, open: ['hot'] });
ok(ids(a) === 'model insert disk-boot run analysis open' && a[3].frames === 300, `диск с загрузкой и прогоном: ${ids(a)}`);
a = planActions({ group: 'disk' }, { disk: 2, analysis: false });
ok(ids(a) === 'insert disk-file' && a[1].file === 2, `файл с дискеты в память: ${ids(a)} (${a[1].title})`);
a = planActions({ group: 'snapshot' }, { model: 'auto', sym: true, lst: false, run: { frames: 0 } });
ok(ids(a) === 'snapshot analysis' && a[0].sym === true && a[0].lst === false, `снимок «по файлу»: ${ids(a)}, без действия модели`);
a = planActions({ group: 'snapshot' }, { model: 'pentagon', modelName: 'Pentagon', sym: false, lst: true });
ok(ids(a) === 'model snapshot analysis' && a[1].lst === true && a[1].sym === false, `снимок с явной моделью: ${ids(a)} (${a[0].title})`);
a = planActions({ group: 'bin' }, { model: 's48', bin: { addr: '$8000', code: true }, analysis: true });
ok(ids(a) === 'model bin analysis' && a[1].code === true && /\$8000/.test(a[1].title), `бинарник: ${ids(a)} (${a[1].title})`);
a = planActions({ group: 'rom' }, { rom: { slot: 'trdos', reset: true }, analysis: false });
ok(ids(a) === 'rom' && a[0].reset === true && /trdos/.test(a[0].title), `ПЗУ: ${ids(a)} (${a[0].title})`);
a = planActions({ group: 'tape' }, { tape: 'load', waitTape: true, run: { frames: 50 } });
ok(ids(a) === 'insert tape-load wait-tape analysis', 'ожидание ленты важнее прогона кадров');
a = planActions({ group: 'tape' }, { tape: 'load', tapeFrom: 22, waitTape: true });
ok(ids(a) === 'insert tape-load wait-tape analysis' && a[1].from === 22 && /с блока #22/.test(a[1].title) && planActions({ group: 'tape' }, { tape: 'load' })[1].from === 0, `многочастная лента: ${a[1].title}`);

// ---- слот ПЗУ по имени файла и размер
ok(romIdFor('48.rom') === '48' && romIdFor('TR-DOS.rom') === 'trdos' && romIdFor('beta128.rom') === 'trdos' && romIdFor('3dos.rom') === '3dos' && romIdFor('plus3.rom', new Uint8Array(131072)) === 'plus3', 'слоты по имени: 48, trdos, 3dos, plus3');
ok(romIdFor('pentagon.rom', new Uint8Array(65536)) === 'pentagon' && romIdFor('my-game.rom') === 'my-game', 'целый образ Pentagon; неизвестное — имя файла');
ok(sizeText(512) === '512 байт' && sizeText(16384) === '16 КБ' && sizeText(158148) === '154,4 КБ' && sizeText(1048576) === '1,0 МБ', `размер: ${sizeText(512)}, ${sizeText(16384)}, ${sizeText(158148)}, ${sizeText(1048576)}`);

// ---- итог загрузки с ленты: блоки по порядку, точка показа и состояние BASIC
let r = tapeReport(undefined, {});
ok(r.items.length === 0 && r.target === null && r.why === '' && r.basic === null, 'ленты нет: пустой отчёт');
r = tapeReport({ data: { 3: { name: 'm', typeCode: 3, length: 100, start: 0xC000, page: 3 } }, headers: [2], entries: [] }, { pcPage: 3, pcAddr: 0xC010, ramPages: 8, errNr: 0xFF });
ok(r.items.length === 1 && r.items[0].block === '3' && r.items[0].kind === 'bytes' && r.target.page === 3 && r.target.addr === 0xC010 && r.why === 'pc' && r.basic === null, 'код программы выполняется: точка — PC, к BASIC отношения не имеет');
const L = { data: { 3: { name: 'cblock', typeCode: 3, length: 8, start: 0x8000, page: 2, declared: 0x8000 }, 1: { name: 'prog', typeCode: 0, length: 23, start: 0x5CCB, page: 5 } }, headers: [0, 2], entries: [{ page: 2, addr: 0x8000, n: 2 }] };
r = tapeReport(L, { pcPage: 9, pcAddr: 0x25E3, ramPages: 8, errNr: 4 });
ok(r.items.map(i => i.block + ':' + i.kind + (i.entry ? '!' : '')).join(' ') === '1:program 3:bytes!' && r.target.page === 2 && r.target.addr === 0x8000 && r.why === 'usr' && r.basic === 4, `вернулись в BASIC с ошибкой: ${r.items.map(i => i.block + ':' + i.kind + (i.entry ? '!' : '')).join(' ')} → ${r.why}, ошибка ${r.basic}`);
r = tapeReport({ ...L, entries: [{ page: 2, addr: 0x8008, n: 1 }] }, { pcPage: 9, pcAddr: 0x25E3, ramPages: 8, errNr: 0xFF });
ok(r.items[1].entry === false && r.target.page === 2 && r.target.addr === 0x8008 && r.why === 'usr' && r.basic === 0, 'вход USR вне записанных блоков; ERR_NR $FF — приглашение без ошибки');
r = tapeReport({ data: { 3: { name: 'c', typeCode: 3, length: 8, start: 0x8000, page: 2 } }, headers: [2], entries: [] }, { pcPage: 9, pcAddr: 0x25E3, ramPages: 8, errNr: 0 });
ok(r.target.page === 2 && r.target.addr === 0x8000 && r.why === 'code' && r.basic === 0, 'ни PC, ни USR — первый код-блок; ERR_NR 0 — тоже приглашение');
r = tapeReport({ data: { 1: { name: 'p', typeCode: 0, length: 10, start: 0x5CCB, page: 5 }, 3: { name: 'a', typeCode: 1, length: 4, start: 0x8000, page: 2 } }, headers: [0, 2], entries: [] }, { pcPage: 5, pcAddr: 0x6000, ramPages: 8, errNr: 9 });
ok(r.items.map(i => i.kind).join() === 'program,array' && r.target.page === 5 && r.target.addr === 0x6000 && r.why === 'pc' && r.basic === null, 'программа и массив: PC в ОЗУ — точка PC, не BASIC');
r = tapeReport({ data: { 1: { name: 'p', typeCode: 0, length: 10, start: 0x5CCB, page: 5 } }, headers: [0], entries: [] }, { pcPage: 9, pcAddr: 0x25E3, ramPages: 8, errNr: 9 });
ok(r.target === null && r.basic === 9 && r.items[0].entry === false, 'одна программа, ошибка STOP: точки показа нет, ошибка 9');

console.log(fails ? `openplan: ${fails} FAIL` : 'openplan: ok');
process.exit(fails ? 1 : 0);
