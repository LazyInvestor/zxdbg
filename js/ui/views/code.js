import { T } from '../../i18n.js';
// Функции (статический анализ: прототип, регистры, вызовы, версии имён), псевдокод, исходник (листинг sjasmplus).
import { S, P, settings, h, on, emit, send, labelPhys, pageName, pageShort, physName, hex, clamp, PAGE, PAGE_SHIFT, toast, showMenu , icon } from '../core.js';
import { View } from '../view.js';
import { WM } from '../wm.js';
import { AI, aiStatus, aiStop } from '../ai.js';

const escH = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const laOf = phys => { const pg = phys >> PAGE_SHIFT, off = phys & (PAGE - 1); return pg === 5 ? 0x4000 | off : pg === 2 ? 0x8000 | off : pg >= S.romBase ? off : 0xC000 | off; };
export const fnGoto = phys => emit('disasm-goto', { page: phys >> PAGE_SHIFT, addr: laOf(phys) });

export class FunctionsView extends View {
  static TYPE = 'functions'; static get TITLE() { return T('Функции'); } static ICON = 'braces'; static INK = 'var(--green)'; static SINGLE = true;
  static SIZE = { w: 660, h: 440 };
  static DEFAULTS = { page: null, filter: '', auto: true, onlyAi: false, journal: false };
  constructor(params) { super(params); this.funcs = []; this.sel = null; }
  get subtitle() { return this.params.page === null ? T('все банки') : pageName(this.params.page); }
  init() {
    this.bar = h('div.view-toolbar');
    this.tbl = h('table.list');
    // список прокручивается сам: без контейнера таблица на тысячу строк (банк экрана с «функциями» из данных) выше окна,
    // обрезалась, колесо не крутило, а карточка снизу сжималась в ноль
    this.tblWrap = h('div', { style: { flex: '1.2', minHeight: '0', overflow: 'auto', position: 'relative' } }, this.tbl);
    this.card = h('div', { style: { flex: '1', minHeight: '0', overflow: 'auto', borderTop: '1px solid var(--border)' } });
    // ход разбора ИИ, запущенного отсюда: «Стоп», сколько сделано и что разбирается сейчас; под строкой — полоса
    this.aiTxt = h('span', { style: { minWidth: '0', whiteSpace: 'nowrap' } });
    this.aiCur = h('span.ai-cur', { title: T('щелчок — показать разбираемую функцию в списке'), on: { click: () => { if (AI.current) this.select(AI.current.entry); } } });
    this.aiLive = h('span.dim', { style: { minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis' } });
    this.aiErr = h('span.err', { style: { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis' } });      // последняя ошибка модели — пока разбор идёт
    this.aiStrip = h('div.ai-strip.hidden', {}, h('button', { type: 'button', text: T('■ Стоп'), class: 'danger', on: { click: () => aiStop() } }), this.aiTxt, this.aiCur, this.aiLive, this.aiErr);
    this.aiProg = h('div.progress', { style: { height: '3px', opacity: '0' } }, h('i', { style: { width: '0%' } }));
    // журнал разбора — те же строки, что в окне «ИИ»: что запрошено, что ответила модель, ошибки; свёрнут, пока не нужен
    this.aiJournal = h('div.ai-journal.ai-log.hidden');
    this.body.append(this.bar, this.aiStrip, this.aiProg, this.aiJournal, this.tblWrap, this.card);
    // щелчок по строке — выбрать функцию (карточка снизу) и сразу перейти к ней в дизасемблере
    this.tbl.addEventListener('click', e => { const tr = e.target.closest('tr[data-phys]'); if (!tr) return; this.select(+tr.dataset.phys); fnGoto(+tr.dataset.phys); });
    this._offs = [
      on('state', () => { if (this.params.auto && !S.running) this.load(); }),
      on('function-select', ({ phys }) => this.select(phys, true)),
      on('ann', () => { if (this.sel) this.renderCard(); this.renderList(); }),
      on('ai-result', ({ phys }) => this.select(phys)),
      on('ai-progress', () => this.aiTick()), on('ai-stream', () => this.aiTick()),
      on('ai-log', lines => this.onAiLog(lines)),
      on('load', () => { this.params.page = null; this.load(); }),
    ];
    this.buildBar(); this.load(); this.aiTick();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.load(); }
  buildBar() {
    this.bar.innerHTML = '';
    const sel = h('select', { onchange: e => { this.params.page = e.target.value === 'all' ? null : +e.target.value; this.load(); } }, h('option', { value: 'all', text: T('все банки') }), ...[...Array(S.ramPages).keys()].map(p => h('option', { value: p, text: pageName(p) })));
    sel.value = this.params.page === null ? 'all' : String(this.params.page);
    const flt = h('input', { type: 'text', placeholder: T('фильтр: имя/адрес/назначение'), style: { width: '200px' }, value: this.params.filter, oninput: e => { this.params.filter = e.target.value; this.renderList(); } });
    this.bar.append(sel, flt, h('button', { type: 'button', text: T('Обновить'), on: { click: () => this.load() } }),
      // пока ИИ разбирает — кнопки погашены, ход и «Стоп» в строке под панелью
      h('button', { type: 'button', text: T('ИИ: разобрать банк'), class: 'ai', disabled: !!aiStatus(), on: { click: () => emit('ai-bank', this.params.page) } }),
      h('button', { type: 'button', text: T('ИИ: всё'), disabled: !!aiStatus(), on: { click: () => emit('ai-all') } }),
      // крупный банк: оставить в списке только то, что ИИ уже распознал (имя или назначение)
      h('button', { type: 'button', text: T('Только ИИ'), class: this.params.onlyAi ? 'on' : '', title: T('показывать только функции, которые ИИ уже распознал'), on: { click: () => { this.params.onlyAi = !this.params.onlyAi; this.buildBar(); this.renderList(); } } }),
      h('button', { type: 'button', text: T('Журнал'), class: this.params.journal ? 'on' : '', title: T('журнал разбора ИИ: что запрошено, что ответила модель, ошибки'), on: { click: () => this.setJournal(!this.params.journal) } }),
      h('span.grow'), h('button', { type: 'button', html: icon('crosshair', 13) + T('<span>авто</span>'), class: this.params.auto ? 'on' : '', title: T('Обновлять после остановок'), on: { click: () => { this.params.auto = !this.params.auto; this.buildBar(); } } }));
  }
  // ход разбора ИИ: строка над списком, полоса и подсветка разбираемой функции; кончился — кнопки снова доступны
  aiTick() {
    const st = aiStatus();
    this.aiStrip.classList.toggle('hidden', !st);
    this.aiProg.style.opacity = st ? '1' : '0';
    if (st) {
      this.aiTxt.innerHTML = T('ИИ разбирает: <b>{0}</b> из <b>{1}</b> · сейчас', (st.done), (st.total));
      this.aiCur.textContent = st.what;
      this.aiLive.textContent = (st.phase === 'part' ? T(' · часть {0}', (st.part)) : '') + (st.live ? ' · ' + st.live : '') + (st.eta ? ' · ' + st.eta : '');
      this.aiProg.firstElementChild.style.width = st.pct + '%';
      this.aiErr.textContent = this.lastErr ? '⚠ ' + this.lastErr : '';
      this.aiErr.title = this.lastErr || '';
      // пошёл разбор нескольких единиц — журнал раскрывается сам (если его не закрыли руками): видно, что происходит
      if (AI.batch && !this.params.journal && !this.journalClosed) this.setJournal(true);
    }
    if (!!st !== this.aiOn) { this.aiOn = !!st; this.buildBar(); if (st) { this.lastErr = ''; this.aiErr.textContent = ''; } }
    if ((st ? st.what : null) !== this.aiWhat) { this.aiWhat = st ? st.what : null; this.renderList(); }
  }
  // строка журнала: ошибка модели раскрывает журнал сама (иначе видно только «отвечает: N ток.»); причина отказа — в строке хода
  onAiLog(lines) {
    const last = lines[lines.length - 1];
    if (last && last.kind === 'err' && AI.busy) { this.lastErr = last.text; if (!this.journalClosed) this.setJournal(true); }
    else if (last && last.kind === 'warn') this.lastErr = last.text, this.setJournal(true);       // отказ: без журнала снова «ничего не произошло»
    this.renderJournal();
    this.aiTick();
  }
  setJournal(open) {
    if (!open) this.journalClosed = true;                      // закрыл сам — при следующем разборе не раскрываем
    this.params.journal = open; this.buildBar(); this.renderJournal();
  }
  showJournal() { this.journalClosed = false; this.setJournal(true); }      // кнопка «Журнал» в итоговом тосте
  // те же строки, что в журнале окна «ИИ»; строка с адресом — щелчок показывает функцию; читают старое — не дёргать вниз
  renderJournal() {
    const J = this.aiJournal, open = !!this.params.journal;
    J.classList.toggle('hidden', !open);
    if (!open) return;
    const stick = J.scrollHeight - J.scrollTop - J.clientHeight < 12;
    J.innerHTML = '';
    if (!AI.log.length) J.append(h('div.l.dim', { text: T('журнал пуст — запустите разбор: «ИИ: разобрать банк», «ИИ: всё» или «ИИ: разобрать» в карточке функции') }));
    for (const l of AI.log.slice(-200)) {
      const row = h('div.l.' + l.kind + (l.phys !== undefined ? ' link' : ''), { text: `${l.t}  ${l.text}` });
      if (l.phys !== undefined) { row.title = T('показать функцию {0}', (physName(l.phys))); row.onclick = () => { this.select(l.phys); fnGoto(l.phys); }; }
      J.append(row);
    }
    if (stick || AI.busy) J.scrollTop = J.scrollHeight;
  }
  async load() {
    if (!this.visible) return;
    try {
      const r = await send('funcs', { op: 'list', pages: this.params.page === null ? undefined : [this.params.page] });
      this.funcs = r.funcs || [];
      this.renderList();
      if (this.sel && !this.funcs.some(f => f.entry === this.sel.entry)) this.sel = null;
      if (!this.sel && this.funcs.length) this.select(this.funcs.find(f => f.entry === S.pcPhys)?.entry || null, true);
      this.scrollToSel();
    } catch (e) { toast(e.message, 'err'); }
  }
  async select(phys, quiet) {
    if (phys === null || phys === undefined) return;
    if (!this.funcs.some(f => f.entry === phys)) { this.params.page = phys >> PAGE_SHIFT; await this.load(); }
    const f = this.funcs.find(x => x.entry === phys);
    if (!f) { if (!quiet) toast(T('здесь нет начала функции (цели call/rst) — отметьте адрес как код или вызовите ИИ из контекстного меню дизасемблера')); return; }
    this.sel = f; this.renderList();
    this.renderCard();
    this.scrollToSel();
  }
  // выбранная строка — в поле зрения: выбор приходит из дизасемблера, из строки хода разбора и из журнала
  scrollToSel() {
    const tr = this.tbl.querySelector('tr.sel'), W = this.tblWrap;
    if (!tr || !W) return;
    const head = this.tbl.tHead ? this.tbl.tHead.offsetHeight : 0, top = W.scrollTop + head, bottom = W.scrollTop + W.clientHeight, r = tr.offsetTop, h = tr.offsetHeight;
    if (r < top) W.scrollTop = r - head; else if (r + h > bottom) W.scrollTop = r + h - W.clientHeight;
  }
  navigate(p) { if (p && p.phys !== undefined && p.phys !== null) this.select(p.phys, true); }
  renderList() {
    const q = this.params.filter.trim().toLowerCase();
    let html = T("<thead><tr><th>функция</th><th>инстр.</th><th>вызовы</th><th>вызывающих</th><th>выполнений</th><th>назначение</th></tr></thead>");
    // имя и распознанное ИИ — из проекта, а не из снимка списка: так они появляются в списке сразу, по мере разбора,
    // и меняются после принятия, отклонения или переименования, без перечитывания списка у воркера
    const info = f => {
      const fi = P.ann.fnInfo(f.entry);
      const ai = fi ? (fi.source === 'ai' ? fi : null) : P.ann.rejected.has(f.entry) ? null : f.ai;      // отклонённое предложение больше не показываем
      // автометки — те же, что показывает дизасемблер (loc_/sub_ с номером банка): имя слева и справа совпадает
      return { ai, lbl: f.name || (ai && ai.accepted ? ai.name : '') || (!ai && fi && fi.name) || '', auto: !f.name && !ai && !fi ? (S.autoLabels.get(f.entry) || '') : '' };
    };
    const rows = this.funcs.map(f => [f, info(f)]);
    const nAi = rows.filter(([, i]) => i.ai).length, nPend = rows.filter(([, i]) => i.ai && !i.ai.accepted).length;
    const list = rows.filter(([f, i]) => (!this.params.onlyAi || i.ai) && (!q || (i.lbl || '').toLowerCase().includes(q) || (i.ai && i.ai.name || '').toLowerCase().includes(q) || hex(f.entry).includes(q) || (i.ai && i.ai.title || '').toLowerCase().includes(q) || (i.ai && i.ai.summary || '').toLowerCase().includes(q) || f.guess.some(g => g.name.includes(q) || g.why.toLowerCase().includes(q))));
    list.sort((a, b) => a[0].page - b[0].page || a[0].entry - b[0].entry);
    this.shown = list.map(r => r[0]);
    for (const [f, { ai, lbl, auto }] of list.slice(0, 1500)) {
      const pend = !!(ai && !ai.accepted);
      // имя: метка (в том числе принятая от ИИ — снимок списка о ней ещё может не знать) → предложение ИИ → эвристика → sub_XXXX
      const nm = lbl ? `<span class="t-lbl">${escH(lbl)}</span>` : ai && ai.name ? `<span class="ai-nm" title="${escH(T('имя предложено ИИ — принять: кнопка в карточке функции или «Принять все»'))}">${escH(ai.name)}</span>` : f.guess.length ? `<span class="dim">${escH(f.guess[0].name)}</span><span class="dim"> ?</span>` : `<span class="dim">${escH(auto || 'sub_' + f.off.toString(16).padStart(4, '0'))}</span>`;
      // назначение: что ИИ распознал (наведите курсор — подробное описание), пока не принято — с пометкой ◌
      const what = ai ? `<span class="ai-what" title="${escH(ai.summary || ai.title || '')}">${escH(ai.title || '')}${pend ? ' ◌' : ''}</span>` : f.guess.length ? `<span class="dim">${escH(f.guess[0].why)}</span>` : '';
      const cur = AI.busy && AI.current && AI.current.entry === f.entry;      // ИИ разбирает её прямо сейчас
      html += `<tr data-phys="${f.entry}" class="${this.sel && this.sel.entry === f.entry ? 'sel' : ''} ${f.kind === 'block' ? 'unk' : ''} ${cur ? 'ai-cur' : ''}"><td>${pageShort(f.page)}:${f.off.toString(16).padStart(4, '0')} ${nm}</td><td>${f.insns}</td><td>${f.calls}</td><td>${f.callers}</td><td>${f.hits}</td><td>${what}</td></tr>`;
    }
    if (!list.length) html += this.params.onlyAi && !nAi ? T('<tr><td colspan="6" class="dim">ИИ ещё ничего не распознал — запустите разбор: «ИИ: разобрать банк» или «ИИ: разобрать» в карточке функции</td></tr>') : T('<tr><td colspan="6" class="dim">функций не найдено — запустите программу или отметьте код в дизасемблере</td></tr>');
    this.tbl.innerHTML = html;
    this.setFoot(T("<span>функций: <b>{0}</b>{1}</span><span>с именами: <b>{2}</b> · распознано ИИ: <b>{3}</b>{4}</span><span>щелчок по строке — перейти к функции</span>", (this.funcs.length), (q || this.params.onlyAi ? T(" (показано {0})", (list.length)) : ''), (rows.filter(([, i]) => i.lbl).length), (nAi), (nPend ? T(" (не принято {0})", (nPend)) : '')));
  }
  async renderCard() {
    const f = this.sel, C = this.card;
    if (!f) { C.innerHTML = T('<div class="empty">выберите функцию в списке или строку в дизасемблере (контекстное меню → «Функция: открыть»)</div>'); return; }
    let info = null;
    try { info = await send('funcs', { op: 'info', phys: f.entry }); } catch (e) { /* статический анализ не удался */ }
    if (this.sel !== f) return;
    const fi = P.ann.fnInfo(f.entry);
    const r = info && info.regs;
    const callees = (info && info.callees || []).map(c => T("<span class=\"chip\" data-phys=\"{0}\" title=\"вызовов: {1}\">{2}</span>", (c.phys), (c.n), (escH(c.name || 'sub_' + (c.phys & 0x3FFF).toString(16))))).join(' ');
    const callers = (info && info.callers || []).slice(0, 12).map(c => T("<span class=\"chip\" data-phys=\"{0}\" data-from=\"{1}\" title=\"откуда вызывается\">{2}</span>", (c.phys ?? ((c.from >> PAGE_SHIFT) << PAGE_SHIFT)), (c.from), (escH(c.name || physName(c.from))))).join(' ');
    C.innerHTML = '';
    C.append(h('div.fn-card', {},
      h('h4', {}, h('span', { text: (info && info.name) || (fi && fi.name) || `sub_${f.off.toString(16).padStart(4, '0')}` }), h('span.where', { text: T("{0}:{1} · {2} инстр. · {3}", (pageName(f.page)), (hex(f.off).slice(1)), (f.insns), (f.kind === 'block' ? T('код без статических вызовов') : T('подпрограмма'))) }),
        fi && fi.source === 'ai' ? h('span.badge.ai', { text: fi.accepted ? T('ИИ принято') : T('ИИ предложение') }) : null),
      fi && (fi.title || fi.summary) ? h('div.sum.ai', { text: (fi.title ? fi.title + '. ' : '') + (fi.summary || '') }) : (info && info.features.length ? h('div.feat', { text: info.features.filter(x => !/^(IN|OUT|MOD):/.test(x)).join(' · ') }) : null),
      r ? h('div.proto', { html: `IN <b>${escH(r.in.join(' ') || '—')}</b> · OUT <b>${escH(r.out.join(' ') || '—')}</b> · MOD <b>${escH(r.mod.join(' ') || '—')}</b>${r.keep.length ? T(" · сохраняет <b>{0}</b>", (escH(r.keep.join(' ')))) : ''}` }) : null,
      fi && (Object.keys(fi.inputs || {}).length || Object.keys(fi.outputs || {}).length) ? h('div.feat', { html: [['inputs', 'IN'], ['outputs', 'OUT']].map(([k, n]) => Object.entries(fi[k]).map(([r, d]) => `<b>${n} ${escH(r)}</b>${d ? ' ' + escH(d) : ''}`).join(' · ')).filter(Boolean).join(' · ') }) : null,
      info && info.guess.length && !info.name ? h('div.feat', { text: T('похоже на: ') + info.guess.map(g => `${g.name} (${g.why})`).join('; ') }) : null,
      info && info.runtime && info.runtime.calls ? h('div.feat', { text: T("за время выполнения: вызовов {0}, разные наборы регистров: {1}", (info.runtime.calls), (info.runtime.args.slice(0, 3).map(x => `A=${hex(x.a, 2)} BC=${hex(x.bc)} DE=${hex(x.de)} HL=${hex(x.hl)}`).join(' | '))) }) : null,
      callees ? h('div.feat', { html: T("вызывает: {0}", (callees)) }) : null,
      callers ? h('div.feat', { html: T("вызывают: {0}", (callers)) }) : null,
      fi && fi.labels && fi.labels.length ? h('div.feat', { html: T("метки от ИИ: {0}", (fi.labels.map(([p, n]) => `<span class="chip" data-phys="${p}" title="${escH(physName(p))}">${escH(n)}</span>`).join(' '))) }) : null,   // входы в середину кода и цели переходов: станут метками при принятии
      h('div.view-toolbar', { style: { paddingLeft: '0' } },
        h('button', { type: 'button', text: T('→ Дизасемблер'), on: { click: () => fnGoto(f.entry) } }),
        h('button', { type: 'button', text: T('Псевдокод'), on: { click: () => emit('decompile-show', f.entry) } }),
        h('button', { type: 'button', text: T('ИИ: разобрать'), class: 'ai', on: { click: () => emit('ai-analyze', f.entry) } }),
        fi && fi.source === 'ai' && !fi.accepted ? h('button', { type: 'button', text: T('✓ Принять предложение'), class: 'pri', on: { click: () => emit('ai-accept', f.entry) } }) : null,
        fi && fi.source === 'ai' && !fi.accepted ? h('button', { type: 'button', text: T('✗ Отклонить'), class: 'danger', on: { click: () => emit('ai-reject', f.entry) } }) : null,
        !info?.name && fi && fi.name ? h('button', { type: 'button', text: T('Имя → метка'), on: { click: () => emit('ai-accept', f.entry) } }) : null,
        h('button', { type: 'button', text: T('Вотчпоинт на вход'), on: { click: () => send('bp', { op: 'add', page: f.page, addr: f.off }) } }),
      )));
    C.querySelectorAll('[data-phys]:not([data-from])').forEach(el => el.addEventListener('click', () => this.select(+el.dataset.phys)));   // у «вызывают:» свой обработчик
    C.querySelectorAll('[data-from]').forEach(el => el.addEventListener('click', ev => { ev.stopPropagation(); const from = +el.dataset.from; emit('disasm-goto', { page: from >> PAGE_SHIFT, addr: laOf(from) }); }));
  }
}

export class DecompileView extends View {
  static TYPE = 'decompile'; static get TITLE() { return T('Псевдокод'); } static ICON = 'file-code'; static INK = 'var(--green)'; static SINGLE = true;
  static SIZE = { w: 640, h: 440 };
  constructor(params) { super(params); this.phys = null; }
  get subtitle() { return this.phys !== null ? physName(this.phys) : ''; }
  init() {
    this.bar = h('div.view-toolbar');
    this.out = h('div.list', { style: { flex: '1' } }, h('pre.code', { style: { margin: '0' } }));
    this.body.append(this.bar, this.out);
    this.bar.append(h('button', { type: 'button', text: T('→ Дизасемблер'), on: { click: () => this.phys !== null && fnGoto(this.phys) } }), h('button', { type: 'button', text: T('ИИ: разобрать'), class: 'ai', on: { click: () => this.phys !== null && emit('ai-analyze', this.phys) } }), h('span.grow'), h('button', { type: 'button', text: T('Копировать'), on: { click: () => navigator.clipboard.writeText(this.text || '') } }));
    this._offs = [on('function-select', ({ phys }) => this.load(phys)), on('decompile-show', phys => this.load(phys))];
    this.out.querySelector('pre').textContent = T('выберите функцию в окне «Функции» или строку в дизасемблере');
  }
  destroy() { clearTimeout(this._t); for (const f of this._offs || []) f(); }
  navigate(p) { if (p && p.phys !== undefined && p.phys !== null) this.load(p.phys); }
  show() { this.visible = true; if (this.phys !== null) this.refresh(); }
  async load(phys) {
    this.phys = phys;
    try {
      const r = await send('funcs', { op: 'lift', phys });
      if (this.phys !== phys) return;
      this.data = r; this.text = r.text;
      const pre = this.out.querySelector('pre');
      pre.innerHTML = '';
      r.head.forEach(l => pre.append(h('div', { style: { color: 'var(--cmt)' }, text: l })));
      r.body.forEach(l => pre.append(h('div', { style: l.trim().startsWith('//') ? { color: 'var(--cmt)' } : null, text: l })));
      this.setFoot(T("<span>{0} · <b>{1}</b> строк</span><span class=\"dim\">псевдокод — приближение: флаги Z80 символические, циклы восстановлены по обратным рёбрам</span>", (physName(phys)), (r.body.length)));
      WM.tickTitles();
    } catch (e) { this.out.querySelector('pre').textContent = T('не удалось: ') + e.message; }
  }
  // после остановок псевдокод пересчитывается не чаще, чем раз в 400 мс (аннотации/исправления могли измениться)
  refresh() {
    if (!this.visible || this.phys === null || this._t) return;
    this._t = setTimeout(() => { this._t = null; if (this.visible && this.phys !== null) this.load(this.phys); }, 400);
  }
}

export class SourceView extends View {
  static TYPE = 'source'; static get TITLE() { return T('Исходник'); } static ICON = 'file-text'; static INK = 'var(--blue)'; static SINGLE = true;
  static SIZE = { w: 720, h: 440 };
  static DEFAULTS = { file: '', q: '', top: 0 };
  constructor(params) { super(params); this.lines = []; }
  get subtitle() { return this.params.file || ''; }
  init() {
    this.bar = h('div.view-toolbar');
    this.out = h('div.list');
    this.body.append(this.bar, this.out);
    this.fileSel = h('select', { onchange: e => { this.params.file = e.target.value; this.render(); } });
    this.q = h('input', { type: 'text', placeholder: T('поиск по тексту (Enter)'), style: { width: '240px' }, value: this.params.q });
    this.q.addEventListener('keydown', e => { if (e.key === 'Enter') { this.params.q = this.q.value; this.render(); e.preventDefault(); } e.stopPropagation(); });
    this.bar.append(this.fileSel, this.q, h('button', { type: 'button', html: icon('locate-fixed', 13) + T('<span>строка PC</span>'), on: { click: () => this.follow() } }), h('span.grow'), h('button', { type: 'button', text: T('Загрузить .lst…'), on: { click: () => emit('pick-files') } }));
    this.out.addEventListener('click', e => { const el = e.target.closest('[data-phys]'); if (el) fnGoto(+el.dataset.phys); });
    this._offs = [on('state', () => { if (!S.running) this.markPc(); }), on('symbols', () => this.render()), on('load', () => this.render())];
    this.render();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.render(); }
  follow() {
    const l = S.symbols.srcAt.get(S.pcPhys);
    if (!l) { toast(T('для текущего PC нет строки листинга')); return; }
    this.params.file = l.file; this.params.q = ''; this.q.value = '';
    this.render();                                   // окно отцентрируется на строке PC
  }
  // после остановки: строка PC подсвечивается (стиль строки), при шагах листинг прокручивается за ней
  markPc() {
    if (!this.visible) return;
    const el = this.out.querySelector(`[data-phys="${S.pcPhys}"]`);
    if (el) this.out.scrollTop = Math.max(0, el.offsetTop - this.out.clientHeight / 2);
    else if (!this.params.q && S.symbols.srcAt.has(S.pcPhys)) { this.params.file = S.symbols.srcAt.get(S.pcPhys).file; this.params.top = 0; this.render(); }
  }
  // листинг показывается окном по WINDOW строк (файлы бывают десятки тысяч строк); окно центрируется на строке PC
  render(keepTop = false) {
    if (!this.visible) return;
    const files = S.symbols.lstFiles || [];
    this.fileSel.innerHTML = '';
    this.fileSel.append(h('option', { value: '', text: T('все файлы') }), ...files.map(f => h('option', { value: f, text: f.split('/').pop() })));
    this.fileSel.value = this.params.file;
    this.foot.onclick = e => { const b = e.target.closest('[data-top]'); if (b) { this.params.top = +b.dataset.top; this.render(true); } };
    if (!S.symbols.haveLst) { this.out.innerHTML = T('<div class="empty">листинг не загружен — откройте .lst от sjasmplus (рядом со снапшотом или кнопкой выше)</div>'); return this.setFoot(''); }
    const q = this.params.q.trim().toLowerCase();
    this.lines = S.symbols.lst.filter(l => (!this.params.file || l.file === this.params.file) && (!q || l.text.toLowerCase().includes(q)));
    const total = this.lines.length, W = 1500, maxTop = Math.max(0, total - W);
    const physOf = l => l.page >= 0 && l.bytes.length ? (l.page << PAGE_SHIFT) | ((l.off >= 0 ? l.off : l.addr) & (PAGE - 1)) : null;
    let top = clamp(Math.round(this.params.top || 0), 0, maxTop), li = -1;
    if (!keepTop && !q) { li = this.lines.findIndex(l => physOf(l) === S.pcPhys); if (li >= 0) top = clamp(li - (W >> 2), 0, maxTop); }
    this.params.top = top;
    const rows = this.lines.slice(top, top + W);
    const frag = document.createDocumentFragment();
    for (const l of rows) {
      const phys = physOf(l);
      frag.append(h('div.row', { style: { position: 'relative', height: 'var(--row)', display: 'flex', alignItems: 'center', gap: '10px', padding: '0 8px', opacity: l.macro ? '.75' : '', background: phys === S.pcPhys ? 'var(--pc-bg)' : '' },
        'data-phys': phys !== null ? String(phys) : null },
        h('span.dim', { style: { width: '44px', textAlign: 'right', flex: 'none' }, text: String(l.line) }),
        h('span.dim', { style: { width: '52px', flex: 'none' }, text: l.bytes.length ? hex(l.addr) : '' }),
        h('span.dim', { style: { width: '64px', flex: 'none' }, text: l.bytes.slice(0, 4).map(b => b.toString(16).padStart(2, '0')).join(' ') }),
        h('span', { style: { whiteSpace: 'pre', flex: '1', overflow: 'hidden', textOverflow: 'ellipsis' }, html: highlightSrc(l.text) })));
    }
    this.out.innerHTML = '';
    this.out.append(total ? frag : h('div.empty', { text: T('ничего не найдено') }));
    if (li >= 0) { const r = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row')) || 21; this.out.scrollTop = Math.max(0, (li - top - 8) * r); }
    const btn = (txt, t, title) => h('button', { type: 'button', text: txt, 'data-top': String(t), title, disabled: t < 0 || t > maxTop || t === top ? true : null });
    this.foot.innerHTML = T("<span>строки <b>{0}–{1}</b> из <b>{2}</b>{3}</span><span class=\"dim\">щелчок по строке с байтами — перейти в дизасемблер</span><span class=\"grow\"></span>", (total ? top + 1 : 0), (top + rows.length), (total), (q ? T(' (фильтр)') : ''));
    this.foot.append(btn('⇠', top - W, T('Ранее')), btn('⇢', top + W, T('Далее')));
    this.foot.classList.toggle('hidden', !total);
  }
}
export function highlightSrc(text) {
  const i = text.indexOf(';');
  const code = i >= 0 ? text.slice(0, i) : text, cmt = i >= 0 ? text.slice(i) : '';
  let out = escH(code).replace(/^\s*([.\w@$]+):?/m, m => `<span class="t-lbl">${m}</span>`).replace(/\b([a-z]{2,6})\b(?=\s|$)/ig, m => /^(ld|push|pop|call|ret|jp|jr|djnz|inc|dec|add|adc|sub|sbc|and|xor|or|cp|rst|db|dw|ds|org|proc|endp|macro|endm|if|endif|else|repeat|endrepeat|ldir|ldi|ex|exx|in|out|hal|ei|di|bit|res|set|rlc|rrc|sla|sra|srl|rl|rr|rra|rla|rrca|rlca|cpl|neg|daa|scf|ccf|im|outi|ini|oti|otir|inir|ind|indr|outd|otdr|cpi|cpd|cpir|cpdr|equ|set|device|page|mapping|savebin|savenex|savecode|savesna|output|display|assert|align|include|incbin|module|endmodule|struct|ends|dup|edup|export|label)$/i.test(m) ? `<span class="t-mn">${m}</span>` : m);
  return out + (cmt ? `<span class="cmt-s">${escH(cmt)}</span>` : '');
}
