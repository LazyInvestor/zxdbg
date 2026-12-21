// Мастер открытия файла: чистая логика без DOM — для каких файлов он показывается, что в файле известно заранее,
// какую модель отметить и какой план действий получается из выбранных параметров. Интерфейс (js/ui/wizard.js)
// только рисует шаги и исполняет план; само описание файла считает ядро (сообщение peek).
import { T } from './i18n.js';

// группы файлов, о которых есть что спрашивать: у снимка — модель, у ленты и диска — грузить или только вставить,
// у ПЗУ — слот, у бинарника — адрес. Метки, листинги, карты и проекты мастеру спрашивать не о чем — открываются сразу
export const FILE_GROUPS = { sna: 'snapshot', z80: 'snapshot', szx: 'snapshot', tap: 'tape', tzx: 'tape', pzx: 'tape', trd: 'disk', scl: 'disk', rom: 'rom', bin: 'bin', zx: 'bin', unknown: 'bin' };
export const GROUP_ORDER = ['snapshot', 'tape', 'disk', 'rom', 'bin'];
export const fileGroup = kind => FILE_GROUPS[kind] || null;
export const groupName = g => ({ snapshot: T('снимок'), tape: T('лента'), disk: T('диск'), rom: T('ПЗУ'), bin: T('бинарный файл') })[g] || g;
// та же группа в родительном падеже — «больше не спрашивать для: лент»
export const groupGen = g => g === 'snapshot' ? T('снимков') : g === 'tape' ? T('лент') : g === 'disk' ? T('дисков') : g === 'rom' ? T('ПЗУ') : g === 'bin' ? T('бинарников') : g;

// показывать ли мастер для файла такого рода: выключен в настройках или «больше не спрашивать» для группы — нет;
// «Открыть с параметрами…» (forced) спрашивает всегда
export function wizardWanted(kind, settings = {}, forced = false) {
  const g = fileGroup(kind);
  return !!g && (forced || (settings.openWizard !== false && !(settings.openWizardSkip && settings.openWizardSkip[g])));
}
// файл, о котором спросим: первый с группой (остальные из того же выбора обрабатываются как раньше)
export const pickWizardItem = items => items.find(it => fileGroup(it.kind)) || null;

const PAGE = 16384;
// какой слот ПЗУ занимает образ — по имени файла (48.rom, trdos.rom, plus3.rom…) или имя без расширения
export function romIdFor(name, buf) {
  const n = name.toLowerCase();
  if (/trdos|tr-dos|beta/.test(n)) return 'trdos';
  if (/pentagon|pent(128|agon)?\.rom/.test(n)) return 'pentagon';                       // целый образ Pentagon: редактор 128 + 48K BASIC
  if (/^(plus3|p2a4\d|p2[fs])\.rom$/.test(n) && buf && buf.length > 2 * PAGE) return 'plus3';   // целый образ +2A/+3 (ZEsarUX p2a40.rom, Fuse plus3.rom)
  if (/128s|plus2|128\.rom$/.test(n)) return '128s';
  if (/48/.test(n)) return '48';
  if (/3dos|plus3dos/.test(n)) return '3dos';
  if (/3basic|plus3/.test(n)) return '3basic';
  if (/scorp/.test(n)) return 'scorp-svc';
  if (/128/.test(n)) return '128';
  return n.replace(/\.[^.]+$/, '');
}

// какую модель отметить в мастере: у снимка — та, что в файле (если определилась); для диска нужна модель с дисководом;
// иначе текущая
export function defaultModelFor(desc, currentId, models = []) {
  const has = id => models.some(m => m.id === id);
  if (desc.group === 'snapshot' && desc.modelHint && has(desc.modelHint)) return { id: desc.modelHint, why: 'file' };
  if (desc.group === 'disk' && !(models.find(m => m.id === currentId) || {}).trdos) { const d = models.find(m => m.trdos); if (d) return { id: d.id, why: 'disk' }; }
  return has(currentId) ? { id: currentId, why: 'current' } : { id: (models[0] || {}).id, why: 'current' };
}
// чем выбранная модель мешает именно этому файлу: без ПЗУ BASIC ленту не загрузить, без дисковода не запустить диск;
// прочие отсутствующие ПЗУ — предупреждение (48K-программа на 128K без 128.rom и т.п.)
export function modelIssues(desc, m) {
  const out = [], missing = m.missing || [], basic = (m.roms && m.roms[0] || {}).name;
  const noBasic = desc.group === 'tape' && missing.includes(basic);
  if (noBasic) out.push(T('нет ПЗУ BASIC — LOAD "" не набрать'));
  if (desc.group === 'disk' && !m.trdos) out.push(T('нет контроллера диска — с дискеты не загрузиться'));
  const rest = missing.filter(x => !(noBasic && x === basic));
  if (rest.length) out.push(T('нет ПЗУ: {0}', (rest.join(', '))));
  return out;
}

// план действий из выбранных параметров — в порядке исполнения; paid — тратит запросы к провайдеру ИИ
export function planActions(desc, o = {}) {
  const a = [];
  if (o.model && o.model !== 'auto' && o.model !== o.current) a.push({ id: 'model', title: T('машина: {0}', (o.modelName || o.model)), model: o.model });   // текущая — не действие
  if (desc.group === 'snapshot') a.push({ id: 'snapshot', title: T('загрузка снимка'), sym: !!o.sym, lst: !!o.lst });
  else if (desc.group === 'tape') {
    a.push({ id: 'insert', title: T('вставить ленту') });
    if (o.tape === 'load') a.push({ id: 'tape-load', title: T('LOAD "" — загрузка с ленты') });
  } else if (desc.group === 'disk') {
    a.push({ id: 'insert', title: T('вставить дискету') });
    if (o.disk === 'boot') a.push({ id: 'disk-boot', title: T('загрузка с дискеты (TR-DOS)') });
    else if (typeof o.disk === 'number') a.push({ id: 'disk-file', title: T('файл с дискеты в память'), file: o.disk });
  } else if (desc.group === 'rom') a.push({ id: 'rom', title: T('ПЗУ в слот «{0}»', ((o.rom && o.rom.slot) || '?')), reset: !!(o.rom && o.rom.reset) });
  else if (desc.group === 'bin') a.push({ id: 'bin', title: T('в память по адресу {0}', ((o.bin && o.bin.addr) || '?')), code: !!(o.bin && o.bin.code) });
  if (o.waitTape) a.push({ id: 'wait-tape', title: T('дождаться конца ленты и остановить машину') });
  else if (o.run && o.run.frames > 0) a.push({ id: 'run', title: T('прогнать {0} кадров и остановить', (o.run.frames)), frames: o.run.frames });
  if (o.analysis !== false) a.push({ id: 'analysis', title: T('дизасемблирование: код, данные, ссылки, функции по всем банкам') });
  if (o.ai) a.push({ id: 'ai', title: T('ИИ: разобрать до {0} функций ({1})', (o.ai.limit), (o.ai.pages === 'pc' ? T('банк PC') : T('все банки'))), paid: true, max: o.ai.limit, pages: o.ai.pages });
  if (o.open && o.open.length) a.push({ id: 'open', title: T('открыть окна: {0}', (o.open.map(openLabel).join(', '))), views: o.open });
  return a;
}
export const openLabel = v => ({ functions: T('функции'), screen: T('экран'), basic: 'BASIC', decompile: T('псевдокод'), hot: T('горячие точки') })[v] || v;

// размер файла: 12,5 КБ / 640 КБ / 1,2 МБ
export function sizeText(n) {
  if (n < 1024) return T('{0} байт', (n));
  if (n < 1024 * 1024) return T('{0} КБ', ((n / 1024).toFixed(n % 1024 ? 1 : 0).replace('.', ',')));
  return T('{0} МБ', ((n / (1024 * 1024)).toFixed(1).replace('.', ',')));
}
