import { T, getLang } from '../../i18n.js';
// ИИ-ассистент: провайдер/модель, разбор функции и всей программы, обзор программы, просмотр и принятие предложений.
import { S, P, settings, saveSettings, h, on, emit, physName, toast, logicalAddr, icon, download } from '../core.js';
import { AI, aiModels, aiAnalyze, aiAnalyzeAll, aiOverview, aiAccept, aiAcceptAll, aiReject, aiStop, aiStats, aiFmtT, aiMarkCodeAndAnalyze } from '../ai.js';
import { overviewMarkdown } from '../../aicore.js';
import { View } from '../view.js';
import { WM } from '../wm.js';
import { gotoPhys } from './lists.js';

const PROVIDERS = [['ollama', 'Ollama (локально)'], ['lmstudio', 'LM Studio (локально)'], ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['openrouter', 'OpenRouter'], ['zai', 'Z.AI']];
const LOCAL = new Set(['ollama', 'lmstudio']);
const CODER = /coder|code|deepseek-coder|qwen.*coder|starcoder|codellama|codegemma|codestral/i;      // семьи, обученные на коде
const CODER_CMD = 'ollama pull qwen2.5-coder:7b';
const escH = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const cursorPhys = () => { const d = WM.ofType('disasm').find(v => v.d && v.d.sel); return d ? d.d.sel.phys : S.pcPhys; };

export class AiView extends View {
  static TYPE = 'ai'; static get TITLE() { return T('ИИ-ассистент'); } static ICON = 'sparkles'; static INK = 'var(--ai)'; static SINGLE = true;
  static SIZE = { w: 660, h: 520 };
  constructor(params) { super(params); this.models = []; this.lastR = null; this.tab = 'fn'; }
  get subtitle() { return AI.busy ? `${AI.done}/${AI.total}` : (P.ann.aiPending() ? T("ожидают: {0}", (P.ann.aiPending())) : ''); }
  init() {
    const a = settings.ai;
    this.bar = h('div.view-toolbar'), this.bar2 = h('div.view-toolbar');
    this.prog = h('div.progress', { style: { height: '3px' } }, h('i', { style: { width: '0%' } }));
    this.status = h('div.hint', { style: { padding: '3px 8px' } });
    this.tip = h('div.hint.ai-tip', { style: { padding: '0 8px 3px' } });
    this.tabs = h('div.ai-tabs');
    this.card = h('div', { style: { flex: '1.1', minHeight: '0', overflow: 'auto' } });
    this.logEl = h('div.ai-log', { style: { flex: '1', minHeight: '0', overflow: 'auto' } });
    this.body.append(this.bar, this.bar2, this.prog, this.status, this.tip, this.tabs, this.card, this.logEl);
    // провайдер
    this.pSel = h('select', { onchange: () => { a.provider = this.pSel.value; saveSettings(); this.loadModels(); } }, ...PROVIDERS.map(([v, t]) => h('option', { value: v, text: T(t) })));
    this.pSel.value = a.provider;
    this.base = h('input', { type: 'text', placeholder: T('URL API (по умолчанию — стандартный)'), style: { width: '210px' }, value: a.baseUrl || '', spellcheck: 'false',
      onchange: () => { a.baseUrl = this.base.value.trim(); saveSettings(); this.loadModels(); } });
    this.key = h('input', { type: 'password', placeholder: T('ключ API (для облака)'), style: { width: '140px' }, value: a.key || '', spellcheck: 'false',
      onchange: () => { a.key = this.key.value.trim(); saveSettings(); this.loadModels(); } });
    this.mSel = h('select', { style: { maxWidth: '240px' }, onchange: () => { a.model = this.mSel.value; saveSettings(); this.progress(); } });
    this.bar.append(h('span.hint', { text: T('ИИ') }), this.pSel, this.base, this.key, this.mSel, h('button', { type: 'button', html: icon('refresh-cw', 13) + T('<span>модели</span>'), title: T('Обновить список моделей'), on: { click: () => this.loadModels() } }));
    // модель с размышлением (Qwen3, DeepSeek-R1…): по умолчанию думает минуты перед ответом; включаем только по желанию
    this.bThink = h('button', { type: 'button', text: T('Размышление'), title: T('Разрешить модели рассуждать перед ответом (Qwen3, DeepSeek-R1…): дольше, иногда подробнее — ход виден в строке состояния'), on: { click: () => { a.think = !a.think; saveSettings(); this.progress(); } } });
    this.bStop = h('button', { type: 'button', text: T('■ Стоп'), class: 'danger', on: { click: () => aiStop() } });
    this.bAll = h('button', { type: 'button', text: T('✓ Принять всё'), on: { click: () => aiAcceptAll() } });
    this.bar2.append(
      h('button', { type: 'button', html: icon('sparkles', 13) + T('<span>Разобрать функцию под курсором</span>'), class: 'pri', title: T('Функция, где стоит курсор дизасемблера (Ctrl+I)'), on: { click: () => emit('ai-analyze', cursorPhys()) } }),
      h('button', { type: 'button', text: T('Банк PC'), title: T('Разобрать все функции банка, где сейчас PC'), on: { click: () => aiAnalyzeAll({ pages: [S.page] }) } }),
      h('button', { type: 'button', text: T('Всю программу'), title: T('Разобрать весь найденный код во всех банках (сначала вызываемые), затем составить обзор программы. Уже разобранное пропускается — после «Стоп» продолжит с того же места'), on: { click: () => aiAnalyzeAll({}) } }),
      this.bThink, this.bStop, h('span.grow'), this.bAll,
    );
    // запросы «разобрать/принять/отклонить» централизованы в app.js (работают и при закрытом окне)
    this._offs = [
      on('ai-progress', () => this.progress()), on('ai-stream', () => this.progress()), on('ai-log', () => this.renderLog()), on('ai-result', r => { this.tab = 'fn'; this.showResult(r); }), on('ai-overview', () => { this.tab = 'overview'; this.renderTabs(); this.renderCard(); }),
      on('ann', () => { this.progress(); this.renderTabs(); this.renderCard(); }),
      on('ai-provider', () => { this.pSel.value = settings.ai.provider; this.loadModels(); }),
    ];
    if (P.ann.ai.overview) this.tab = 'overview';
    this.progress(); this.renderLog(); this.renderTabs(); this.loadModels();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.progress(); this.renderLog(); this.renderTabs(); this.renderCard(); }
  // разбор функции под курсором: с любым адресом — если кода там нет, предложит отметить его как код
  async run(phys) {
    if (phys === undefined || phys === null || !(phys >= 0)) { toast(T('поставьте курсор на инструкцию внутри функции')); return; }
    if (!settings.ai.model) { WM.open('ai'); try { await this.loadModels(); } catch { /* уже показано */ } if (!settings.ai.model) toast(T('выберите модель ИИ в окне «ИИ-ассистент»'), 'err'); return; }
    if (AI.busy) { toast(T('ИИ уже работает — дождитесь окончания или нажмите «Стоп»'), 'err'); return; }
    AI.busy = true; AI.on = true; AI.stop = false; AI.total = 1; AI.done = 0; AI.current = null; AI.phase = 'fn'; AI.part = 0; AI.t0 = Date.now(); AI.tokens = 0; AI.elapsed = 0;
    emit('ai-progress', AI);
    try { await aiAnalyze(phys); }
    catch (e) { this.failToast(e, phys); }
    finally { AI.busy = false; AI.on = false; AI.phase = 'fn'; emit('ai-progress', AI); }
  }
  failToast(e, phys) {
    if (e.aborted) return;
    if (e.noCode === undefined) { toast(T('ИИ: ') + e.message, 'err'); return; }
    // адрес не распознан как код: одна кнопка — отметить как код (обзор пойдёт дальше от него) и разобрать
    const t = toast(T('по адресу {0} нет распознанного кода — ИИ нечего разбирать', (physName(e.noCode))), 'err', 45000);
    t.classList.add('act');
    t.append(h('button', { type: 'button', text: T('Отметить как код и разобрать'), class: 'pri', on: { click: async () => { t.remove(); try { await aiMarkCodeAndAnalyze(e.noCode); } catch (x) { toast(T('ИИ: ') + x.message, 'err'); } } } }));
  }
  async loadModels() {
    const a = settings.ai;
    this.mSel.innerHTML = '';
    this.mSel.append(h('option', { value: '', text: '…' }));
    try {
      const r = await aiModels();
      this.models = r.models || [];
      this.mSel.innerHTML = '';
      if (!this.models.length) this.mSel.append(h('option', { value: '', text: r.error ? T('провайдер недоступен') : T('нет моделей') }));
      for (const m of this.models) this.mSel.append(h('option', { value: m.id, text: m.id + (m.size ? ' (' + (m.size / 1e9).toFixed(1) + T(' ГБ)') : '') }));
      // модель по умолчанию: из «кодовых» семей — самая лёгкая (быстрее отвечает), затем прочие, визуальные (llava/vl) — последними
      const rank = m => (/llava|[-.]vl|vision|clip|embed|minilm/i.test(m.id) ? 2 : CODER.test(m.id) ? 0 : 1);
      if (!a.model || !this.models.some(m => m.id === a.model)) {
        const sorted = [...this.models].sort((x, y) => rank(x) - rank(y) || (x.size || 0) - (y.size || 0));
        a.model = sorted.length ? sorted[0].id : ''; saveSettings();
      }
      this.mSel.value = a.model;
      this.privacy();
      if (!this.models.length && r.error) this.status.textContent = T('провайдер недоступен: ') + r.error;
    } catch (e) { this.status.textContent = T('не получить список моделей: ') + e.message; }
  }
  privacy() {
    this.status.textContent = this.models.length ? T("моделей: {0}", (this.models.length)) : T('провайдер недоступен — проверьте URL/ключ или запустите Ollama');
    this.status.textContent += LOCAL.has(settings.ai.provider) ? T(' · данные не покидают компьютер') : T(' · листинг функции отправляется облачному провайдеру');
    this.modelTip();
  }
  // подсказка о модели: маленькой модели общего назначения предлагаем кодовую, модели с размышлением — включить его
  modelTip() {
    const a = settings.ai;
    this.tip.innerHTML = '';
    if (a.provider !== 'ollama' || !a.model || CODER.test(a.model) || a.tipOff) return;
    const m = this.models.find(x => x.id === a.model) || {};
    const off = T('<span class="ai-tip-x" title="больше не показывать">✕</span>');
    if (m.thinking && !a.think) this.tip.innerHTML = T('Модель умеет размышлять: включите «Размышление» — будет рассуждать перед ответом; дольше, иногда подробнее') + off;
    else if (!m.thinking && (m.size || 0) < 12e9) this.tip.innerHTML = T('Для разбора кода точнее кодовая модель, например: <code>{0}</code>', (CODER_CMD)) + off;   // большая модель общего назначения уже сильнее маленькой кодовой
    const x = this.tip.querySelector('.ai-tip-x');
    if (x) x.onclick = () => { a.tipOff = true; saveSettings(); this.tip.innerHTML = ''; };
  }
  progress() {
    if (!this.visible) return;
    const a = settings.ai;
    this.prog.firstElementChild.style.width = AI.busy ? (100 * AI.done / Math.max(1, AI.total)) + '%' : '0%';
    this.prog.style.opacity = AI.busy ? '1' : '0';
    this.bStop.disabled = !AI.busy;
    const pend = P.ann.aiPending(), total = P.ann.aiCount();
    this.bAll.textContent = T("✓ Принять всё ({0})", (pend)); this.bAll.disabled = !pend;
    // переключатель размышления — только для модели, которая это умеет (capabilities из Ollama)
    const thinks = !!(this.models.find(m => m.id === a.model) || {}).thinking;
    this.bThink.style.display = thinks ? '' : 'none';
    this.bThink.classList.toggle('on', !!a.think);
    if (AI.busy) {
      const st = aiStats();
      const what = AI.phase === 'overview' ? T('обзор программы') : (AI.current ? escH(AI.current.name || physName(AI.current.entry)) + (AI.phase === 'part' ? T(' · часть {0}', (AI.part + 1)) : '') : '…');
      // ход текущего запроса: модель с размышлением долго молчит — показываем, что она думает, а не зависла
      const sr = AI.stream;
      const live = !sr ? '' : sr.think && !sr.out ? T(' · размышляет: {0}', (aiFmtT(sr.elapsed))) : sr.out ? T(' · отвечает: {0} ток.', (sr.out)) : T(' · готовится: {0}', (aiFmtT(sr.elapsed)));   // модель грузится или читает запрос
      this.status.innerHTML = T("работает: <b>{0}</b> / <b>{1}</b> · {2}{3}{4}{5}", (AI.done), (AI.total), (what), (live), (st.eta > 1500 ? ' · ' + T('осталось ≈ {0}', (aiFmtT(st.eta))) : ''), (st.tps ? ' · ' + T('{0} ток/с', (st.tps)) : ''));
    } else {
      this.status.innerHTML = T("функций с разбором ИИ: <b>{0}</b> · ждут решения: <b>{1}</b>", (total), (pend)) + (AI.stopped ? ' · ' + T('разбор остановлен — «Всю программу» продолжит с неразобранного') : '');
      this.modelTip();
    }
    WM.tickTitles();
  }
  renderLog() {
    if (!this.visible) return;
    const L = this.logEl;
    const stick = L.scrollHeight - L.scrollTop - L.clientHeight < 12;
    L.innerHTML = '';
    for (const l of AI.log.slice(-300)) {
      const row = h('div.l.' + l.kind + (l.phys !== undefined ? ' link' : ''), { text: `${l.t}  ${l.text}` });
      if (l.phys !== undefined) { row.title = T('перейти: {0}', (physName(l.phys))); row.onclick = () => gotoPhys(l.phys); }
      L.append(row);
    }
    if (stick || AI.busy) L.scrollTop = L.scrollHeight;
  }
  renderTabs() {                                                 // без проверки visible: init() идёт до показа окна
    this.tabs.innerHTML = '';
    if (!P.ann.ai.overview) { this.tabs.style.display = 'none'; this.tab = 'fn'; return; }
    this.tabs.style.display = '';
    // обзор пришёл с проектом, а карточки функции ещё не было — показываем его, пока пользователь не выбрал вкладку сам
    if (!this.userTab && !this.lastR) this.tab = 'overview';
    const mk = (id, text) => h('button.tab' + (this.tab === id ? '.on' : ''), { type: 'button', text, on: { click: () => { this.userTab = true; this.tab = id; this.renderTabs(); this.renderCard(); } } });
    this.tabs.append(mk('overview', T('Обзор программы')), mk('fn', T('Функция')));
  }
  showResult(r) { this.lastR = r; if (this.visible) this.renderCard(); }
  // карточка одна на обе вкладки: содержимое сменилось — показываем его с начала
  scrollTop(key) { if (this.cardKey !== key) { this.cardKey = key; this.card.scrollTop = 0; } }
  renderCard() {
    if (!this.visible) return;
    if (this.tab === 'overview' && P.ann.ai.overview) return this.renderOverview();
    const C = this.card;
    const { phys, rec } = this.lastR || {};
    this.scrollTop('fn:' + phys);                             // другая функция — карточка с начала, та же (перерисовка после «принять») — прокрутка сохраняется
    C.innerHTML = '';
    const cur = phys !== undefined ? P.ann.fnInfo(phys) : null;
    if (!rec || !cur) { C.append(h('div.empty', { text: T('Разобранная ИИ функция появится здесь: имя, описание, комментарии и переменные. Предложения можно принять (тогда они станут метками и комментариями проекта) или отклонить. Начните с «Разобрать функцию под курсором» или «Всю программу» — тогда по окончании появится и обзор программы.') })); return; }
    const addrOf = p => physName(p) + ' → $' + logicalAddr(p >> 14, p & 0x3FFF).toString(16).padStart(4, '0');
    const kind = cur.kind === 'block' ? T('код вне подпрограмм') : cur.kind === 'part' ? T('вход в середину функции') : '';
    C.append(h('div.fn-card', {},
      h('h4', {}, h('span', { text: rec.name }), h('span.where', { text: physName(phys) + ' · ' + (rec.model || '') + (kind ? ' · ' + kind : '') }), h('span.badge.ai', { text: cur.accepted ? T('принято') : T('предложение') })),
      h('div.sum.ai', { text: (rec.title ? rec.title + '. ' : '') + (rec.summary || '') }),
      rec.notes ? h('div.sum.ai', { text: T('Части: ') + rec.notes }) : null,
      rec.proto ? h('div.proto', { text: rec.proto }) : null,
      rec.comments && rec.comments.length ? h('div.feat', { html: T('<b>комментарии:</b><br>') + rec.comments.map(([p, t]) => `${escH(addrOf(p))}  <span style="color:var(--text)">${escH(t)}</span>`).join('<br>') }) : null,
      rec.vars && rec.vars.length ? h('div.feat', { html: T('<b>переменные:</b> ') + rec.vars.map(v => `<span class="chip">${escH(v.name)} ${escH(addrOf(v.phys))} ${escH(v.type)}${v.size > 1 ? '[' + v.size + ']' : ''}</span>`).join(' ') }) : null,
      rec.callees && rec.callees.length ? h('div.feat', { text: T('вызовы: ') + rec.callees.join('; ') }) : null,
      h('div.view-toolbar', { style: { paddingLeft: '0' } },
        h('button', { type: 'button', text: T('→ Дизасемблер'), on: { click: () => gotoPhys(phys) } }),
        !cur.accepted ? h('button', { type: 'button', text: T('✓ Принять'), class: 'pri', title: T('Имя станет меткой, комментарии и переменные — частью проекта'), on: { click: () => aiAccept(phys) } }) : h('span.badge.ok', { text: T('принято — имя стало меткой') }),
        h('button', { type: 'button', html: icon('refresh-cw', 13) + T('<span>Переспросить</span>'), on: { click: () => this.run(phys) } }),
        h('button', { type: 'button', text: T('✗ Отклонить'), class: 'danger', on: { click: () => { aiReject(phys); this.lastR = null; this.renderCard(); } } }),
      )));
  }
  // обзор программы: связный текст от ИИ по всем разобранным частям; сохраняется в файл проекта
  renderOverview() {
    const C = this.card, o = P.ann.ai.overview;
    this.scrollTop(o);                                        // новый обзор — с начала (кнопка «Составить заново» прокручивает карточку вниз)
    C.innerHTML = '';
    const md = () => overviewMarkdown(o, { name: S.snapName || (S.loadedInfo && S.loadedInfo.name), machine: S.profile ? S.profile.name : '', hasAy: !!(S.profile && S.profile.hasAy) });
    C.append(h('div.fn-card.ai-ov', {},
      h('h4', {}, h('span', { text: o.title || T('Обзор программы') }), h('span.where', { text: (o.model || '') + (o.time ? ' · ' + new Date(o.time).toLocaleString(getLang() === 'ru' ? 'ru-RU' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '') + (o.units ? ' · ' + T('частей: {0}', (o.units)) : '') }), h('span.badge.ai', { text: T('обзор') })),
      h('div.sum.ai', { text: o.text || '' }),
      o.parts && o.parts.length ? h('div.feat', { html: T('<b>части программы:</b><br>') + o.parts.map(p => `${escH(p.name)} — ${escH(p.role)}`).join('<br>') }) : null,
      h('div.view-toolbar', { style: { paddingLeft: '0' } },
        h('button', { type: 'button', text: T('Сохранить .md'), title: T('Обзор файлом Markdown — рядом со снимком'), on: { click: () => download((S.snapName || 'program').replace(/\.[a-z0-9]+$/i, '') + '.overview.md', md(), 'text/markdown') } }),
        h('button', { type: 'button', html: icon('refresh-cw', 13) + T('<span>Составить заново</span>'), title: T('Новый обзор по всем разобранным функциям'), on: { click: () => aiOverview() } }),
        h('button', { type: 'button', text: T('✗ Удалить'), class: 'danger', on: { click: () => { P.ann.ai.overview = null; P.ann.touch(); P.push(); P.markDirty(); emit('ann', P.ann.rev); } } }),
      )));
  }
  menu() {
    return [
      { label: T('Разобрать функцию под курсором'), on: () => emit('ai-analyze', cursorPhys()) },
      { label: T('Разобрать всю программу'), on: () => aiAnalyzeAll({}) },
      { label: T('Составить обзор программы'), on: () => aiOverview() },
      { sep: true },
      { label: T("Принять всё ({0})", (P.ann.aiPending())), on: () => aiAcceptAll() },
      { label: T('Очистить журнал'), on: () => { AI.log = []; this.renderLog(); } },
    ];
  }
}
