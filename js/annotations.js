import { T } from './i18n.js';
// Аннотации программы: метки, комментарии, пометки код/данные, функции (имя, описание, прототип,
// комментарии по строкам, переменные) и именованные переменные. Источники: пользователь (user),
// эвристика (heur, не сохраняется) и ИИ (ai, сохраняется; предлагается к принятию).
// Сериализация — компактный JSON (файл <снапшот>.zxdbg.json в проекте).
import { PAGE, PAGE_SHIFT } from './consts.js';

export const ANN_FORMAT = 'zxdbg-annotations/1';

// CRC32 (IEEE) — отпечаток снапшота, чтобы заметить, что файл изменился после аннотирования
export function crc32(u8) {
  let c, crc = 0xFFFFFFFF;
  for (let n = 0; n < u8.length; n++) {
    c = (crc ^ u8[n]) & 0xFF;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// допустимое имя метки: буква/._@? впереди, дальше буквы, цифры, . _ @ ?
export function validLabel(name) {
  const s = String(name || '').trim();
  return /^[A-Za-z_.@?][\w.@?$]*$/.test(s) && !/^\d/.test(s) ? s : null;
}

export class Annotations {
  constructor() {
    this.format = ANN_FORMAT;
    this.target = null;                       // { name, size, hash }
    this.labels = new Map();                  // phys → имя (пользователь)
    this.comments = new Map();                // phys → текст (пользователь)
    this.code = new Set();
    this.data = new Set();
    this.vars = new Map();                    // phys → { name, type, size, comment, src }
    this.functions = new Map();               // phys входа → запись функции (см. FunctionInfo)
    this.ai = { provider: '', model: '', runs: 0, updated: '', overview: null };      // overview — обзор программы от ИИ {title, text, parts, model, time}
    this.rejected = new Set();                // phys функций, разбор которых пользователь отверг (не предлагать снова)
    this.rev = 0;                             // счётчик изменений (для UI)
  }
  clone() {
    const a = new Annotations();
    a.target = this.target ? { ...this.target } : null;
    a.labels = new Map(this.labels); a.comments = new Map(this.comments);
    a.code = new Set(this.code); a.data = new Set(this.data);
    a.vars = new Map([...this.vars].map(([k, v]) => [k, { ...v }]));
    a.functions = new Map([...this.functions].map(([k, v]) => [k, cloneFn(v)]));
    a.ai = { ...this.ai }; a.rejected = new Set(this.rejected);
    return a;
  }
  touch() { this.rev++; return this; }

  // ---------- метки / комментарии / типы ----------
  setLabel(phys, name) { const v = validLabel(name); if (!v) throw new Error(T('недопустимое имя метки')); this.labels.set(phys, v); return this.touch(); }
  removeLabel(phys) { this.labels.delete(phys); return this.touch(); }
  // переименовать везде: метка + имя функции + переменные
  rename(oldName, newName) {
    const v = validLabel(newName); if (!v) throw new Error(T('недопустимое имя метки'));
    const ol = oldName.toLowerCase();
    for (const [p, n] of this.labels) if (n.toLowerCase() === ol) this.labels.set(p, v);
    for (const [p, f] of this.functions) if ((f.name || '').toLowerCase() === ol) f.name = v;
    for (const [p, x] of this.vars) if ((x.name || '').toLowerCase() === ol) x.name = v;
    return this.touch();
  }
  setComment(phys, text) { const t = String(text || '').replace(/\s+/g, ' ').trim(); if (t) this.comments.set(phys, t); else this.comments.delete(phys); return this.touch(); }
  removeComment(phys) { this.comments.delete(phys); return this.touch(); }
  markCode(phys) { this.data.delete(phys); this.code.add(phys); return this.touch(); }
  markData(phys) { this.code.delete(phys); this.data.add(phys); return this.touch(); }
  unmark(phys) { this.code.delete(phys); this.data.delete(phys); return this.touch(); }
  setVar(phys, info) { this.vars.set(phys, { type: 'byte', size: 1, src: 'user', ...info }); return this.touch(); }
  removeVar(phys) { this.vars.delete(phys); return this.touch(); }

  // ---------- функции ----------
  // запись о функции от ИИ/пользователя; merge: сохраняет принятое ранее
  setFunction(phys, info) {
    const prev = this.functions.get(phys);
    const rec = { entry: phys, source: info.source || 'ai', time: info.time || Date.now(), model: info.model || '', accepted: !!(prev && prev.accepted), ...info, entry: phys };
    this.functions.set(phys, rec);
    return this.touch();
  }
  removeFunction(phys) { this.functions.delete(phys); return this.touch(); }
  // имя функции (ИИ/пользователь) или null
  fnName(phys) { const f = this.functions.get(phys); return f && f.name ? f.name : null; }
  fnInfo(phys) { return this.functions.get(phys) || null; }

  // принять предложение ИИ по функции: имя → метка, комментарии → комментарии, переменные → vars
  acceptAi(phys) {
    const f = this.functions.get(phys);
    if (!f) return false;
    if (f.name && validLabel(f.name)) this.labels.set(phys, f.name);
    for (const [p, t] of f.comments || []) if (!this.comments.has(p)) this.comments.set(p, t);
    for (const v of f.vars || []) if (v.name && validLabel(v.name)) this.vars.set(v.phys, { name: v.name, type: v.type || 'byte', size: v.size || 1, comment: v.comment || '', src: 'ai' });
    for (const [p, n] of f.labels || []) if (validLabel(n) && !this.labels.has(p)) this.labels.set(p, n);   // входы в середину кода и цели переходов
    f.accepted = true;
    return this.touch(), true;
  }
  rejectAi(phys) { this.functions.delete(phys); this.rejected.add(phys); return this.touch(); }
  aiCount() { let n = 0; for (const f of this.functions.values()) if (f.source === 'ai') n++; return n; }
  aiPending() { let n = 0; for (const f of this.functions.values()) if (f.source === 'ai' && !f.accepted) n++; return n; }

  // ---------- сериализация ----------
  toObject() {
    const sortMap = m => [...m].sort((a, b) => a[0] - b[0]);
    return {
      format: ANN_FORMAT, target: this.target ? { ...this.target } : null,
      labels: sortMap(this.labels), comments: sortMap(this.comments),
      code: [...this.code].sort((a, b) => a - b), data: [...this.data].sort((a, b) => a - b),
      vars: sortMap(this.vars).map(([p, v]) => [p, [v.name, v.type || 'byte', v.size || 1, v.comment || '', v.src || 'user']]),
      functions: Object.fromEntries([...this.functions].map(([p, f]) => [p, serializeFn(f)])),
      ai: { ...this.ai }, rejected: [...this.rejected].sort((a, b) => a - b),
    };
  }
  toJSON() { return JSON.stringify(this.toObject(), null, 1); }
  static fromObject(o) {
    const a = new Annotations();
    if (!o || typeof o !== 'object') return a;
    if (o.format && o.format !== ANN_FORMAT) throw new Error(T('неизвестный формат аннотаций: ') + o.format);
    a.target = o.target || null;
    a.labels = new Map((o.labels || []).filter(x => Array.isArray(x) && typeof x[1] === 'string').map(([p, n]) => [p | 0, n]));
    a.comments = new Map((o.comments || []).filter(x => Array.isArray(x)).map(([p, t]) => [p | 0, String(t)]));
    a.code = new Set((o.code || []).map(p => p | 0)); a.data = new Set((o.data || []).map(p => p | 0));
    a.vars = new Map((o.vars || []).map(([p, v]) => [p | 0, Array.isArray(v) ? { name: v[0], type: v[1], size: v[2], comment: v[3], src: v[4] } : { src: 'user', ...v }]));
    a.functions = new Map(Object.entries(o.functions || {}).map(([p, f]) => [+p, deserializeFn(f, +p)]));
    a.ai = { provider: '', model: '', runs: 0, updated: '', ...(o.ai || {}) };
    a.rejected = new Set(o.rejected || []);
    return a;
  }
  static parse(text) { return Annotations.fromObject(JSON.parse(text)); }

  // слияние: другие аннотации поверх (other побеждает при конфликте меток; наборы объединяются)
  merge(other, { overwrite = true } = {}) {
    for (const [p, n] of other.labels) if (overwrite || !this.labels.has(p)) this.labels.set(p, n);
    for (const [p, t] of other.comments) if (overwrite || !this.comments.has(p)) this.comments.set(p, t);
    for (const p of other.code) this.markCode(p);
    for (const p of other.data) this.markData(p);
    for (const [p, v] of other.vars) if (!this.vars.has(p) || overwrite) this.vars.set(p, { ...v });
    for (const [p, f] of other.functions) {
      const mine = this.functions.get(p);
      if (!mine || overwrite || mine.source === 'heur' || (!mine.accepted && f.accepted)) this.functions.set(p, cloneFn(f));
      else if (!mine.accepted && f.accepted) mine.accepted = true;
    }
    for (const p of other.rejected) this.rejected.add(p);
    if (other.ai.model && (!this.ai.model || overwrite)) this.ai = { ...other.ai, overview: this.ai.overview || other.ai.overview };
    else if (other.ai.overview && !this.ai.overview) this.ai.overview = other.ai.overview;
    return this.touch();
  }
  stats() {
    let aiC = 0, aiV = 0;
    for (const f of this.functions.values()) { aiC += (f.comments || []).length; aiV += (f.vars || []).length; }
    return { labels: this.labels.size, comments: this.comments.size, code: this.code.size, data: this.data.size, vars: this.vars.size, functions: this.functions.size, aiLines: aiC, aiVars: aiV };
  }
}

function serializeFn(f) {
  const o = { name: f.name || '', source: f.source || 'ai' };
  if (f.title) o.title = f.title;
  if (f.kind) o.kind = f.kind;                        // sub — подпрограмма, block — код вне подпрограмм, part — вход в середину
  if (f.summary) o.summary = f.summary;
  if (f.proto) o.proto = f.proto;
  if (f.notes) o.notes = f.notes;
  if (f.inputs && Object.keys(f.inputs).length) o.inputs = f.inputs;
  if (f.outputs && Object.keys(f.outputs).length) o.outputs = f.outputs;
  if (f.comments && f.comments.length) o.comments = f.comments;
  if (f.labels && f.labels.length) o.labels = f.labels;   // [[phys, имя], ...] — входы в середину кода, цели переходов
  if (f.vars && f.vars.length) o.vars = f.vars.map(v => [v.phys, v.name || '', v.type || 'byte', v.size || 1, v.comment || '']);
  if (f.callees && f.callees.length) o.callees = f.callees;
  if (f.accepted) o.accepted = true;
  if (f.model) o.model = f.model;
  if (f.time) o.time = f.time;
  return o;
}
function deserializeFn(o, entry) {
  const f = { entry, name: o.name || '', source: o.source || 'ai', kind: o.kind || '', title: o.title || '', summary: o.summary || '', proto: o.proto || '', notes: o.notes || '',
    inputs: o.inputs || {}, outputs: o.outputs || {}, comments: (o.comments || []).map(c => Array.isArray(c) ? c : [c.addr, c.text]),
    vars: (o.vars || []).map(v => Array.isArray(v) ? { phys: v[0], name: v[1], type: v[2], size: v[3], comment: v[4] } : v),
    labels: (o.labels || []).filter(l => Array.isArray(l) && l.length === 2).map(l => [l[0] | 0, String(l[1])]),
    callees: o.callees || [], accepted: !!o.accepted, model: o.model || '', time: o.time || 0 };
  // comments: [[phys, текст], ...]
  return f;
}
function cloneFn(f) { return JSON.parse(JSON.stringify(f)); }

// phys → "bank:addr"/"ROM:addr" для текстовых протоколов
export const physText = (phys, romBase) => { const pg = phys >> PAGE_SHIFT, off = phys & (PAGE - 1); return (pg >= romBase ? 'ROM' + (pg - romBase) : 'bank' + pg) + ':$' + off.toString(16).padStart(4, '0'); };
