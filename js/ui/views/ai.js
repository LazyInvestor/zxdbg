import { T } from '../../i18n.js';
// ИИ-ассистент: провайдер/модель, разбор функции и всей программы, просмотр и принятие предложений.
import { S, P, settings, saveSettings, h, on, emit, physName, toast, logicalAddr , icon } from '../core.js';
import { AI, aiModels, aiAnalyze, aiAnalyzeAll, aiAccept, aiAcceptAll, aiReject } from '../ai.js';
import { View } from '../view.js';
import { WM } from '../wm.js';
import { gotoPhys } from './lists.js';

const PROVIDERS = [['ollama', 'Ollama (локально)'], ['lmstudio', 'LM Studio (локально)'], ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['openrouter', 'OpenRouter'], ['zai', 'Z.AI']];
const LOCAL = new Set(['ollama', 'lmstudio']);
const escH = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const cursorPhys = () => { const d = WM.ofType('disasm').find(v => v.d && v.d.sel); return d ? d.d.sel.phys : S.pcPhys; };

export class AiView extends View {
  static TYPE = 'ai'; static get TITLE() { return T('ИИ-ассистент'); } static ICON = 'sparkles'; static INK = 'var(--ai)'; static SINGLE = true;
  static SIZE = { w: 660, h: 480 };
  constructor(params) { super(params); this.models = []; this.lastR = null; }
  get subtitle() { return AI.busy ? `${AI.done}/${AI.total}` : (P.ann.aiPending() ? T("ожидают: {0}", (P.ann.aiPending())) : ''); }
  init() {
    const a = settings.ai;
    this.bar = h('div.view-toolbar'), this.bar2 = h('div.view-toolbar');
    this.prog = h('div.progress', { style: { height: '3px' } }, h('i', { style: { width: '0%' } }));
    this.status = h('div.hint', { style: { padding: '3px 8px' } });
    this.card = h('div', { style: { flex: '1.1', minHeight: '0', overflow: 'auto' } });
    this.logEl = h('div.ai-log', { style: { flex: '1', minHeight: '0', overflow: 'auto' } });
    this.body.append(this.bar, this.bar2, this.prog, this.status, this.card, this.logEl);
    // провайдер
    this.pSel = h('select', { onchange: () => { a.provider = this.pSel.value; saveSettings(); this.loadModels(); } }, ...PROVIDERS.map(([v, t]) => h('option', { value: v, text: T(t) })));
    this.pSel.value = a.provider;
    this.base = h('input', { type: 'text', placeholder: T('URL API (по умолчанию — стандартный)'), style: { width: '210px' }, value: a.baseUrl || '', spellcheck: 'false',
      onchange: () => { a.baseUrl = this.base.value.trim(); saveSettings(); this.loadModels(); } });
    this.key = h('input', { type: 'password', placeholder: T('ключ API (для облака)'), style: { width: '140px' }, value: a.key || '', spellcheck: 'false',
      onchange: () => { a.key = this.key.value.trim(); saveSettings(); this.loadModels(); } });
    this.mSel = h('select', { style: { maxWidth: '240px' }, onchange: () => { a.model = this.mSel.value; saveSettings(); } });
    this.bar.append(h('span.hint', { text: T('ИИ') }), this.pSel, this.base, this.key, this.mSel, h('button', { type: 'button', html: icon('refresh-cw', 13) + T('<span>модели</span>'), title: T('Обновить список моделей'), on: { click: () => this.loadModels() } }));
    this.bStop = h('button', { type: 'button', text: T('■ Стоп'), class: 'danger', on: { click: () => { AI.stop = true; } } });
    this.bAll = h('button', { type: 'button', text: T('✓ Принять всё'), on: { click: () => aiAcceptAll() } });
    this.bar2.append(
      h('button', { type: 'button', html: icon('sparkles', 13) + T('<span>Разобрать функцию под курсором</span>'), class: 'pri', title: T('Функция, где стоит курсор дизасемблера (Ctrl+I)'), on: { click: () => emit('ai-analyze', cursorPhys()) } }),
      h('button', { type: 'button', text: T('Банк PC'), title: T('Разобрать все функции банка, где сейчас PC'), on: { click: () => aiAnalyzeAll({ pages: [S.page] }) } }),
      h('button', { type: 'button', text: T('Всю программу'), title: T('Разобрать все найденные функции (сначала вызываемые)'), on: { click: () => aiAnalyzeAll({}) } }),
      this.bStop, h('span.grow'), this.bAll,
    );
    // запросы «разобрать/принять/отклонить» централизованы в app.js (работают и при закрытом окне)
    this._offs = [
      on('ai-progress', () => this.progress()), on('ai-log', () => this.renderLog()), on('ai-result', r => this.showResult(r)), on('ann', () => { this.progress(); this.renderCard(); }),
      on('ai-provider', () => { this.pSel.value = settings.ai.provider; this.loadModels(); }),
    ];
    this.progress(); this.renderLog(); this.loadModels();
  }
  destroy() { for (const f of this._offs || []) f(); }
  show() { this.visible = true; this.progress(); this.renderLog(); this.renderCard(); }
  async run(phys) {
    if (phys === undefined || phys === null || phys < 0) { toast(T('поставьте курсор на инструкцию внутри функции')); return; }
    if (!settings.ai.model) { WM.open('ai'); try { await this.loadModels(); } catch { /* уже показано */ } if (!settings.ai.model) toast(T('выберите модель ИИ в окне «ИИ-ассистент»'), 'err'); return; }
    try { await aiAnalyze(phys); } catch (e) { toast(T('ИИ: ') + e.message, 'err'); }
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
      // модель по умолчанию: не визуальная (llava/vl), из «кодовых» семей — самая лёгкая (быстрее отвечает)
      const rank = m => (/llava|[-.]vl|vision|clip|embed|minilm/i.test(m.id) ? 2 : /coder|code|deepseek|qwen|glm|llama|mistral|gemma|phi/i.test(m.id) ? 0 : 1);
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
  }
  progress() {
    if (!this.visible) return;
    this.prog.firstElementChild.style.width = AI.busy ? (100 * AI.done / Math.max(1, AI.total)) + '%' : '0%';
    this.prog.style.opacity = AI.busy ? '1' : '0';
    this.bStop.disabled = !AI.busy;
    const pend = P.ann.aiPending(), total = P.ann.aiCount();
    this.bAll.textContent = T("✓ Принять всё ({0})", (pend)); this.bAll.disabled = !pend;
    if (AI.busy) this.status.innerHTML = T("работает: <b>{0}</b> / <b>{1}</b>{2}", (AI.done), (AI.total), (AI.current ? ' · ' + escH(AI.current.name || physName(AI.current.entry)) : ''));
    else this.status.innerHTML = T("функций с разбором ИИ: <b>{0}</b> · ждут решения: <b>{1}</b>", (total), (pend));
    WM.tickTitles();
  }
  renderLog() {
    if (!this.visible) return;
    const L = this.logEl;
    const stick = L.scrollHeight - L.scrollTop - L.clientHeight < 12;
    L.innerHTML = '';
    for (const l of AI.log.slice(-300)) L.append(h('div.l.' + l.kind, { text: `${l.t}  ${l.text}` }));
    if (stick || AI.busy) L.scrollTop = L.scrollHeight;
  }
  showResult(r) { this.lastR = r; if (this.visible) this.renderCard(); }
  renderCard() {
    const C = this.card;
    C.innerHTML = '';
    const { phys, rec } = this.lastR || {};
    const cur = phys !== undefined ? P.ann.fnInfo(phys) : null;
    if (!rec || !cur) { C.append(h('div.empty', { text: T('Разобранная ИИ функция появится здесь: имя, описание, комментарии и переменные. Предложения можно принять (тогда они станут метками и комментариями проекта) или отклонить. Начните с «Разобрать функцию под курсором».') })); return; }
    const addrOf = p => physName(p) + ' → $' + logicalAddr(p >> 14, p & 0x3FFF).toString(16).padStart(4, '0');
    C.append(h('div.fn-card', {},
      h('h4', {}, h('span', { text: rec.name }), h('span.where', { text: physName(phys) + ' · ' + (rec.model || '') }), h('span.badge.ai', { text: cur.accepted ? T('принято') : T('предложение') })),
      h('div.sum.ai', { text: (rec.title ? rec.title + '. ' : '') + (rec.summary || '') }),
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
  menu() {
    return [
      { label: T('Разобрать функцию под курсором'), on: () => emit('ai-analyze', cursorPhys()) },
      { label: T('Разобрать всю программу'), on: () => aiAnalyzeAll({}) },
      { sep: true },
      { label: T("Принять всё ({0})", (P.ann.aiPending())), on: () => aiAcceptAll() },
      { label: T('Очистить журнал'), on: () => { AI.log = []; this.renderLog(); } },
    ];
  }
}
