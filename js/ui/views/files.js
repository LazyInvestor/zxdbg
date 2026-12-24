import { T } from '../../i18n.js';
// Файлы: обозреватель папки проекта, лента (TAP/TZX/PZX), диск (TRD/SCL), савстейты-слоты, POK-читы, ПЗУ.
import { S, P, settings, h, on, emit, send, hex, clamp, PAGE, pageShort, physOf, toast, prompt2, download, saveSna, saveZ80, scheduleAnalysis, icon, openItems, siblingCandidates, fileGroup } from '../core.js';
import { detectFormat, parsePOK } from '../../formats.js';
import { View } from '../view.js';
import { WM } from '../wm.js';
import { gotoPhys } from './lists.js';

const furl = p => '/files/' + p.split('/').map(encodeURIComponent).join('/');
const TEXT_KIND = { sym: 1, lst: 1, zxdbg: 1, skool: 1, ctl: 1, ref: 1, sld: 1 };   // текстовые — сервер отдаёт как есть, бинарные качаем целиком
const fsize = n => n >= 1048576 ? (n / 1048576).toFixed(1) + T(' МБ') : n >= 1024 ? (n / 1024).toFixed(1) + T(' КБ') : n + T(' Б');
const ICON = { sna: 'camera', z80: 'camera', szx: 'camera', map: 'route', tap: 'cassette-tape', tzx: 'cassette-tape', pzx: 'cassette-tape', trd: 'disc-3', scl: 'disc-3', sym: 'tag', lst: 'list', pok: 'star', rom: 'memory-stick', zxdbg: 'file-pen', skool: 'file-pen', sld: 'file-pen' };
const KIND = { dir: 'папка', sna: 'снапшот', z80: 'снапшот', szx: 'снапшот', map: 'карта исполнения', tap: 'лента', tzx: 'лента', pzx: 'лента', trd: 'диск TR-DOS', scl: 'диск TR-DOS', sym: 'метки', lst: 'листинг', pok: 'читы', rom: 'ПЗУ', zxdbg: 'проект zxdbg' };

export class FilesView extends View {
  static TYPE = 'files'; static get TITLE() { return T('Файлы и носители'); } static ICON = 'folder'; static INK = 'var(--yellow)'; static SINGLE = true;
  static SIZE = { w: 680, h: 420 };
  static DEFAULTS = { path: '', tab: 'tree' };
  constructor(params) { super(params); this.pokes = []; this.tree = []; }
  get subtitle() { return this.params.tab === 'tape' && S.tape ? T('лента') : this.params.tab === 'disk' && S.disk ? T('диск') : ''; }
  init() {
    this.nav = h('div.view-toolbar');
    this.tabs = h('div.view-toolbar');
    this.left = h('div.tree');
    this.right = h('div', { style: { flex: '1', minHeight: '0', display: 'flex', flexDirection: 'column', overflow: 'hidden' } });
    this.body.append(this.nav, this.tabs, h('div', { style: { flex: '1', minHeight: '0', display: 'flex' } }, h('div', { style: { width: '38%', minHeight: '0', display: 'flex', flexDirection: 'column', borderRight: '1px solid var(--border)' } }, this.left), this.right));
    this._offs = [on('state', () => this.render()), on('frame', () => { if (S.tape && S.tape.playing) this.renderTapeState(); }), on('pok-file', ({ buf }) => this.loadPok(buf))];
    this.browse(this.params.path);
    this.buildTabs();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.buildTabs(); this.render(); }
  // показать вкладку — например, «Диск»/«Ленту» сразу после вставки перетаскиванием или через диалог ( WM.open('files', {tab}) )
  navigate(params) { this.params = { ...this.params, ...params }; this.buildTabs(); this.render(); WM.tabTitle(this); }
  // ---------- панель вкладок ----------
  buildTabs() {
    const tabs = [['tree', T('Обозреватель')], ['tape', T('Лента') + (S.tapeInfo ? ` (${S.tapeInfo.blocks.length})` : '')], ['disk', T('Диск') + (S.disk ? ` (${S.disk.files.length})` : '')], ['slots', T('Савстейты')], ['pok', 'POK' + (this.pokes.length ? ` (${this.pokes.length})` : '')], ['rom', T('ПЗУ')]];
    this.tabs.innerHTML = '';
    for (const [t, n] of tabs) this.tabs.append(h('button', { type: 'button', text: n, class: this.params.tab === t ? 'on' : '', on: { click: () => { this.params.tab = t; this.buildTabs(); this.render(); } } }));
    this.tabs.append(h('span.grow'));
    this.nav.innerHTML = '';
    this.nav.append(
      h('button', { type: 'button', text: T('Открыть файл…'), on: { click: () => emit('pick-files') } }),
      h('button', { type: 'button', text: T('Снимок .sna'), on: { click: () => saveSna() } }),
      h('button', { type: 'button', text: T('Снимок .z80'), on: { click: () => saveZ80(false) } }),
      h('button', { type: 'button', text: T('Экспорт .asm'), on: { click: () => emit('export-asm', { pages: null }) } }),
      h('button', { type: 'button', text: T('Метки .sym'), on: { click: () => emit('export-sym') } }),
      h('button', { type: 'button', text: T('Проект (.zxdbg.json)'), on: { click: () => emit('export-project') } }),
    );
  }
  render() {
    if (!this.visible) return;
    const t = this.params.tab;
    if (t === 'tape') this.renderTape(); else if (t === 'disk') this.renderDisk(); else if (t === 'slots') this.renderSlots(); else if (t === 'pok') this.renderPok(); else if (t === 'rom') this.renderRom();
    else { this.left.classList.remove('hidden'); this.right.innerHTML = ''; this.right.append(h('div.empty', { text: T('выберите файл слева: снапшот загрузится, лента/диск вставятся, метки и листинг применятся') })); }
    if (t !== 'tree') { this.left.classList.add('hidden'); }
  }
  // ---------- обозреватель ----------
  async browse(path) {
    this.params.path = path;
    try {
      const r = await (await fetch('/api/tree?path=' + encodeURIComponent(path))).json();
      this.tree = r.entries || [];
      this.parent = r.parent;
    } catch { this.tree = []; this.parent = null; this.left.innerHTML = T('<div class="empty">сервер zxdbg не отвечает — файлы можно открыть кнопкой «Открыть файл…» или перетащить в окно</div>'); return; }
    this.renderTree();
  }
  renderTree() {
    const L = this.left; L.innerHTML = '';
    if (this.params.path) L.append(h('div.d', { on: { click: () => this.browse(this.parent === null ? '' : this.parent) } }, h('span', { html: icon('corner-left-up', 13) }), h('span', { text: '..' })));
    for (const e of this.tree) {
      const kind = e.dir ? 'dir' : detectName(e.name);
      if (e.dir) L.append(h('div.d', { on: { click: () => this.browse((this.params.path ? this.params.path + '/' : '') + e.name) } }, h('span.icon', { html: icon('chevron-right', 13) }), h('span', { text: e.name })));
      else L.append(h('div.f', { 'data-kind': kind, title: `${KIND[kind] ? T(KIND[kind]) : T('файл')} · ${fsize(e.size)}`, on: { click: ev => this.openPath((this.params.path ? this.params.path + '/' : '') + e.name, e.name, ev.shiftKey) }, oncontextmenu: ev => { ev.preventDefault(); emit('file-menu', { path: (this.params.path ? this.params.path + '/' : '') + e.name, name: e.name, x: ev.clientX, y: ev.clientY }); } },
        h('span.icon', { html: icon(ICON[kind] || 'file', 13) }), h('span', { text: e.name }), h('span.sz', { text: fsize(e.size) })));
    }
    this.setFoot(T("<span>папка: <b>/{0}</b></span><span>{1} записей</span>", (escH(this.params.path || '')), (this.tree.length)));
  }
  // открыть из дерева — тот же путь, что у диалога и перетаскивания (core.openItems): снимок, лента, диск, ПЗУ и
  // бинарник сначала спрашивают мастера; соседние .sym/.lst идут с ним «спутниками» (есть ли они, узнаёт HEAD)
  async openPath(path, name, shift, opts = {}) {
    try {
      const ext = (name.lastIndexOf('.') >= 0 ? name.slice(name.lastIndexOf('.') + 1) : '').toLowerCase();
      let item;
      if (TEXT_KIND[ext]) item = { name, path, url: furl(path), kind: ext };
      else { const buf = await (await fetch(furl(path), { cache: 'no-store' })).arrayBuffer(); item = { name, path, buf, kind: detectFormat(name, new Uint8Array(buf)) || 'unknown' }; }
      const companions = [];
      if (fileGroup(item.kind) === 'snapshot') {
        const cands = siblingCandidates(path).flatMap(c => [['sym', c.symPath], ['lst', c.lstPath]]);
        const have = await Promise.all(cands.map(([, p]) => fetch(furl(p), { method: 'HEAD' }).then(r => r.ok).catch(() => false)));
        cands.forEach(([kind, p], i) => { if (have[i]) companions.push({ name: p.slice(p.lastIndexOf('/') + 1), path: p, url: furl(p), kind }); });
      }
      await openItems([item, ...companions], opts);
    } catch (e) { toast(T('не открыл ') + name + ': ' + e.message, 'err'); }
  }
  loadPok(buf) {
    try { const r = parsePOK(new Uint8Array(buf)); this.pokes = r.pokes.map(p => ({ ...p, on: p.kind !== 'N' })); this.title2 = r.title; this.params.tab = 'pok'; this.buildTabs(); this.render(); toast(T("POK: {0} читов", (r.pokes.length))); } catch (e) { toast('POK: ' + e.message, 'err'); }
  }
  // ---------- лента ----------
  renderTape() {
    const R = this.right; R.innerHTML = '';
    const info = S.tapeInfo, t = S.tape, L = (info && info.loaded) || { data: {}, headers: [], entries: [] };   // loaded — что машина уже прочитала
    const bar = h('div.view-toolbar');
    const btn = (txt, op, title, ic, why = null) => h('button', { type: 'button', html: icon(ic, 13) + `<span>${txt}</span>`, title: why || title, disabled: !!why, on: { click: () => send('tape', { op }).catch(e => toast(e.message, 'err')) } });
    const why = info ? S.tape && S.tape.loadWhy : T('лента не вставлена — откройте .tap/.tzx/.pzx');   // info — описание вставленной ленты; loadWhy — почему её нельзя загрузить
    bar.append(btn(T('Играть'), 'play', null, 'play'), btn(T('Пауза'), 'pause', null, 'pause'), btn(T('Стоп'), 'stop', null, 'square'), btn(T('В начало'), 'rewind', null, 'rotate-ccw'),
      btn('LOAD ""', 'load', T('сброс, LOAD "" клавиатурой и лента с начала; грузит без ограничения темпа, пока лента играет'), 'play', why), btn(T('Извлечь'), 'eject', null, 'arrow-up-from-line'), h('span.grow'), h('span.hint', { text: T('лента читается через порт $FE как на настоящем кассетнике; на максимуме скорости грузится быстрее') }));
    R.append(bar);
    this.tstate = h('div.hint');
    R.append(this.tstate);
    const list = h('div.list');
    if (!info) list.append(h('div.empty', { text: T('лента не вставлена — откройте .tap/.tzx/.pzx') }));
    else info.blocks.forEach((b, i) => {
      list.append(h('div.f.trow' + (t && t.block === i ? ' sel' : ''), { on: { click: () => send('tape', { op: 'block', i }) }, oncontextmenu: e => { e.preventDefault(); send('tape', { op: 'seek', i }); }, title: T('щелчок — играть с блока; правая кнопка — перемотать к блоку') },
        h('span.icon', { html: icon(b.type === 'header' ? 'flag' : 'list', 13) }), h('span', { text: `#${i}` }), h('span.ttext', { text: b.text || T("{0} {1} байт", (b.type), (b.length)) }),
        b.type === 'header' && b.typeCode >= 0 && b.typeCode <= 2 && h('button', { type: 'button', style: { height: '18px', padding: '0 6px' }, text: T('показать текст'), title: T('листинг BASIC: программа или содержимое массива'), on: { click: ev => { ev.stopPropagation(); WM.open('basic', { source: { tape: i, name: b.name || '' } }); } } }),
        h('span.sz.dim', { text: (b.ms / 1000).toFixed(1) + T(' с') + (b.parityOk === false ? T(' · КС!') : '') }),
        // ▶ у заголовка: сброс, LOAD "" и лента с этого блока — так грузится следующая часть многочастной демки
        b.type === 'header' ? h('button', { type: 'button', style: { height: '18px', padding: '0 5px' }, html: icon('play', 11), disabled: !!why, title: why || T('сброс, LOAD "" и лента с этого блока — так загружается следующая часть демо'),
          on: { click: ev => { ev.stopPropagation(); send('tape', { op: 'load', i }).catch(e => toast(e.message, 'err')); } } }) : null,
        // что прочитано: у блока данных — куда записан (клик — перейти в дизасемблер), у заголовка — отметка
        L.data[i] ? h('button.tloaded', { type: 'button', title: T('записано в память: {0} байт — щёлкните, чтобы показать', (L.data[i].length)), on: { click: ev => { ev.stopPropagation(); gotoPhys(physOf(L.data[i].page, L.data[i].start)); } } },
          h('span', { text: '→ ' + pageShort(L.data[i].page) + ':' + hex(L.data[i].start) }))
          : L.headers.includes(i) ? h('span.badge.ok', { text: T('прочитан') }) : null));
    });
    R.append(list);
    this.renderTapeState();
  }
  renderTapeState() {
    if (!this.tstate || this.params.tab !== 'tape' || !this.visible) return;
    const t = S.tape, info = S.tapeInfo;
    const L = info && info.loaded, nl = L ? Object.keys(L.data).length : 0;
    this.tstate.innerHTML = t && info ? T("<b>{0}</b> · {1} · блок <b>{2}</b>/{3} · <b>{4}</b> / {5} с", (escH(info.name || '')), (t.playing ? T('играет') : T('пауза')), (t.block + 1), (t.blocks), ((t.ms / 1000).toFixed(1)), ((t.totalMs / 1000).toFixed(1))) + (nl ? T(' · загружено блоков: {0}', (nl)) : '') : '';
  }
  // ---------- диск ----------
  // загрузиться с дискеты: сброс с ПЗУ TR-DOS и ход. Окна обновит полное состояние, которое пришлёт worker
  async bootDisk() {
    try { await send('disk', { op: 'boot' }, true); toast(T('TR-DOS запущен: загрузка с диска')); }
    catch (e) { toast(e.message, 'err'); }
  }
  renderDisk() {
    const R = this.right; R.innerHTML = '';
    const d0 = S.disk, why = d0 && d0.bootWhy;            // почему нельзя загрузиться с дискеты (null — можно)
    R.append(h('div.view-toolbar', {}, h('span.hint', { text: T('образ TR-DOS: код-файлы кладутся в память по их адресу, BASIC-файлы показываются листингом') }), h('span.grow'),
      d0 ? h('button', { type: 'button', html: icon('play', 13) + T('<span>Загрузиться с дискеты</span>'), disabled: !!why, title: why || T('сброс с подключённым ПЗУ TR-DOS и ход: файл boot запустится сам, иначе TR-DOS покажет каталог'), on: { click: () => this.bootDisk() } }) : null,
      d0 ? h('button', { type: 'button', html: icon('arrow-up-from-line', 13) + T('<span>Извлечь</span>'), on: { click: () => send('disk', { op: 'eject' }) } }) : null));
    const tbl = h('table.list');
    const d = S.disk;
    if (!d) { R.append(h('div.empty', { text: T('диск не вставлен — откройте .trd/.scl') })); return; }
    let html = T('<thead><tr><th>#</th><th>имя</th><th>тип</th><th>старт</th><th>длина</th><th></th></tr></thead>');
    // кнопка: BASIC-файл открывается листингом, прочие байты — в память по старту (до 1.1.3 подписи не было — «undefined»)
    d.files.forEach(f => {
      const basic = f.type === 'B';
      const type = f.type === 'B' ? 'BASIC' : f.type === 'C' ? 'CODE' : f.type === '#' ? T('массив') : f.type === 'M' ? T('экран') : f.type === 'D' ? T('каталог') : escH(String(f.type));
      const start = f.start === undefined ? '' : basic && f.param1 <= 9999 ? String(f.param1) : hex(f.start);   // у BASIC старт — номер строки автостарта (десятичный)
      html += T("<tr><td class=\"dim\">{0}</td><td>{1}</td><td>{2}</td><td>{3}</td><td>{4}</td><td><button data-i=\"{5}\" title=\"{6}\">{7}</button></td></tr>", (f.index), (escH(f.name)), (type),
        (start), (f.length), (f.index), (basic ? T('показать BASIC-файл листингом') : T('Записать байты файла в память по стартовому адресу')), (basic ? T('листинг') : T('в память')));
    });
    tbl.innerHTML = html;
    tbl.addEventListener('click', e => {
      const b = e.target.closest('button[data-i]'); if (!b) return;
      const f = d.files[+b.dataset.i];
      if (f && f.type === 'B') { WM.open('basic', { source: { disk: f.index, name: f.name } }); return; }
      send('disk', { op: 'load', i: +b.dataset.i }).then(r => toast(r.skipped ? T('записано в память; {0} байт под ПЗУ не записаны', (r.skipped)) : T('файл записан в память'))).catch(err => toast(err.message, 'err'));
    });
    R.append(tbl);
    const i = d.info;
    this.setFoot(`<span><b>${escH(d.name)}</b>${d.checksumOk === false ? T(' · <span style="color:var(--red)">контрольная сумма SCL не сошлась</span>') : ''}</span><span>${i ? T("{0} · свободно {1} секторов", (escH(i.label || '')), (i.freeSectors)) : ''}</span>`);
  }
  // ---------- слоты ----------
  renderSlots() {
    const R = this.right; R.innerHTML = '';
    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '8px', padding: '10px' } });
    for (let i = 0; i < 10; i++) {
      const s = S.slots[i];
      const box = h('div', { style: { border: '1px solid var(--border)', borderRadius: '8px', padding: '8px', minHeight: '84px', display: 'flex', flexDirection: 'column', gap: '6px' } },
        h('div', { style: { fontWeight: '700' }, text: T("Слот {0}", (i)) }),
        h('div.dim', { style: { fontSize: '11px', flex: '1' }, text: s ? T("кадр {0}\n#{1}\nPC {2}", (s.frame), (s.seq), (hex(s.pc))) : T('пусто') }),
        h('div', { style: { display: 'flex', gap: '4px' } }, h('button', { type: 'button', text: T('Сохр.'), on: { click: () => send('slots', { op: 'save', i }) } }), h('button', { type: 'button', text: T('Загр.'), disabled: !s, on: { click: () => send('slots', { op: 'load', i }) } })));
      grid.append(box);
    }
    R.append(grid, h('div.hint', { text: T('савстейты хранятся в памяти отладчика: состояние машины + брейкпоинты; «Загр.» отматывает время к сохранённому кадру') }));
  }
  // ---------- POK ----------
  renderPok() {
    const R = this.right; R.innerHTML = '';
    R.append(h('div.view-toolbar', {}, h('span.hint', { text: this.title2 ? `«${this.title2}»` : '' }), h('span.grow'), h('button', { type: 'button', text: T('Применить отмеченные'), class: 'pri', on: { click: () => { let n = 0; for (const p of this.pokes) if (p.on) { send('cmd', { text: `poke ${hex(p.addr)} ${p.val}` }); n++; } toast(T("применено читов: {0}", (n))); } } })));
    const tbl = h('table.list', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { text: T('адрес') }), h('th', { text: T('было') }), h('th', { text: T('станет') }), h('th', { text: T('тип') }))));
    const tb = tbl.createTBody();
    if (!this.pokes.length) tb.append(h('tr', {}, h('td.dim', { colspan: '5', text: T('POK-файл не открыт') })));
    this.pokes.forEach((p, i) => tb.append(h('tr', {}, h('td', {}, h('input', { type: 'checkbox', checked: p.on, onchange: e => { p.on = e.target.checked; } })), h('td', { text: hex(p.addr) }), h('td', { text: hex(p.val, 2) }), h('td', { text: p.kind === 'Y' || p.kind === 'Z' ? T('вкл/выкл') : T('замена') }), h('td', { text: p.kind }))));
    R.append(tbl);
  }
  // ---------- ПЗУ ----------
  renderRom() {
    const R = this.right; R.innerHTML = '';
    const P_ = S.profile || {};
    R.append(h('div.view-toolbar', {}, h('span.hint', { text: T("модель: {0}. Образы ПЗУ сервер берёт из ZEsarUX/rom-папки; свой файл — кнопкой ниже", (P_.name || '')) }), h('span.grow'), h('button', { type: 'button', text: T('Загрузить ПЗУ…'), on: { click: () => emit('pick-rom') } })));
    const tbl = h('table.list', {}, h('thead', {}, h('tr', {}, h('th', { text: T('слот') }), h('th', { text: T('название') }), h('th', { text: T('образ') }), h('th', { text: T('состояние') }))));
    const tb = tbl.createTBody();
    (S.models.find(m => m.id === P_.id) || { roms: [] }).roms.forEach((r, i) => {
      const miss = (P_.missingRoms || []).includes(r.name), stand = (P_.standInRoms || []).includes(r.name);
      tb.append(h('tr', {}, h('td', { text: 'ROM' + i }), h('td', { text: T(r.name) }), h('td', { text: r.id + (r.part !== undefined ? '[' + r.part + ']' : '') }), h('td', { html: miss && !stand ? T('<span class="badge err">нет</span>') : stand ? T('<span class="badge">заменён</span>') : T('<span class="badge ok">ок</span>') })));
    });
    if (P_.hasTrdos) tb.append(h('tr', {}, h('td', { text: 'TR-DOS' }), h('td', { text: 'TR-DOS 5.03 (Beta128)' }), h('td', { text: 'trdos' }), h('td', { html: S.hasPage(S.romBase + (P_.romCount || 2)) ? T('<span class="badge ok">ок</span>') : T('<span class="badge err">нет</span>') })));
    R.append(tbl, h('div.hint', { text: T('целые образы +2A/+3 (p2a40.rom, plus3.rom) и Pentagon (pentagon.rom) сервер берёт из ZEsarUX сам; отдельные файлы — кнопкой выше; без нужного ПЗУ слот заполняется 48K BASIC из 128.rom') }));
  }
}
function detectName(name) { const ext = (name.lastIndexOf('.') >= 0 ? name.slice(name.lastIndexOf('.') + 1) : '').toLowerCase(); return ICON[ext] ? ext : (ext === 'bin' ? 'bin' : 'file'); }
const escH = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
