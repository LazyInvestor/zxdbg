import { T } from '../i18n.js';
// wm.js — оконный менеджер: докер (вкладки, бинарные сплиты, разделители) и плавающие окна
// (перетаскивание за заголовок, изменение размера, прозрачность, «поверх всех», привязка к краям).
// Модель раскладки: {type:'split', dir:'h'|'v', sizes:[доли], children:[узел, узел]} | {type:'group', items:[view], active:view}.
import { h, $, on, emit, showMenu, icon } from './core.js';
import { View } from './view.js';

const GAP = 2;                                        // зазор между панелями
let VID = 0, zTop = 60;
// закреплённое поверх («Поверх всех окон») окно всегда выше обычных: те получают zTop, закреплённые — zTop + PIN_Z.
// #floats — свой контекст наложения (z-index 40), так что меню и модальные окна остаются выше любых плавающих.
const PIN_Z = 10000;
const zOf = (v, raise) => String((raise ? ++zTop : zTop) + (v.params.top ? PIN_Z : 0));

export const WM = {
  types: new Map(),
  views: new Map(),
  tree: null,
  floats: [],
  focused: null,
  dockEl: null,
  floatsEl: null,
  root: null,
  saveTimer: null,
};

export function registerView(cls) { WM.types.set(cls.TYPE, cls); }

// ---------- создание/закрытие ----------
WM.create = function (type, params) {
  const cls = WM.types.get(type);
  if (!cls) throw new Error(T('неизвестный вид ') + type);
  const v = new cls(params);
  WM.views.set(v.id, v);
  return v;
};
// открыть вид. target: {float:true, rect} | {pane, index} | null (в активную панель новой вкладкой)
WM.open = function (type, params = {}, target = null) {
  const cls = WM.types.get(type);
  if (!cls) { console.warn(T('нет вида'), type); return null; }
  if (cls.SINGLE) {
    const ex = [...WM.views.values()].find(v => v.alive && v.type === type);
    if (ex) { if (params && ex.navigate) ex.navigate(params); WM.focus(ex); WM.tabTitle(ex); return ex; }
  }
  const v = WM.create(type, params);
  if (target && target.float) WM.addFloat(v, target.rect);
  else {
    const pane = (target && target.pane) || WM.focusedPane() || WM.rootGroup();
    WM.addTo(pane, v, target && target.index);
    WM.activate(v);
  }
  WM.focus(v);
  emit('open', v);
  WM.saveSoon();
  return v;
};
WM.close = function (v) {
  if (!v || !v.alive) return;
  try { v.destroy(); } catch (e) { console.error(e); }
  v.alive = false;
  if (v._ro) { v._ro.disconnect(); v._ro = null; }
  WM.views.delete(v.id);
  if (v.fwin) WM.removeFloat(v); else WM.removeFromTree(v);
  emit('close', v);
  WM.saveSoon();
};
WM.closeOthers = function (keep) { for (const v of [...WM.views.values()]) if (v.alive && v !== keep && v.pane === keep.pane) WM.close(v); };

// ---------- дерево ----------
WM.makeGroup = function () {
  const el = h('div.pane', {}, h('div.tabs', {}, h('button.add', { type: 'button', html: icon('plus', 14), title: T('Открыть окно') })), h('div.pane-body'));
  const g = { type: 'group', items: [], active: null, el };
  el.__node = g;
  const add = el.firstElementChild.lastElementChild;
  add.addEventListener('pointerdown', e => e.stopPropagation());
  add.addEventListener('click', e => { e.stopPropagation(); WM.focusPane(g); emit('pane-add', g); });
  el.addEventListener('pointerdown', () => WM.focusPane(g), true);
  return g;
};
WM.makeSplit = function (dir, sizes = [0.5, 0.5]) {
  const el = h('div.split-node', { style: { position: 'absolute' } });
  const sp = h('div.splitter ' + (dir === 'h' ? 'h' : 'v'));
  el.append(sp);
  const node = { type: 'split', dir, sizes: sizes.slice(), children: [null, null], el, splitter: sp };
  sp.addEventListener('pointerdown', e => splitterDown(e, node));
  return node;
};
WM.rootGroup = function () {
  if (!WM.tree) { WM.tree = WM.makeGroup(); WM.dockEl.append(WM.tree.el); WM.layoutAll(); }
  return WM.tree.type === 'group' ? WM.tree : WM.allGroups()[0];
};
WM.allGroups = function (node = WM.tree, out = []) { if (!node) return out; if (node.type === 'group') out.push(node); else { WM.allGroups(node.children[0], out); WM.allGroups(node.children[1], out); } return out; };
WM.parentOf = function (node, cur = WM.tree, parent = null) {
  if (!cur ||cur === node) return cur === node ? parent : null;
  if (cur.type !== 'split') return null;
  return WM.parentOf(node, cur.children[0], cur) || WM.parentOf(node, cur.children[1], cur);
};
WM.addTo = function (pane, v, index) {
  v.pane = pane;
  const i = index === undefined || index === null ? pane.items.length : Math.max(0, Math.min(index, pane.items.length));
  pane.items.splice(i, 0, v);
  const tab = h('div.tab', { 'data-id': v.id }, h('span.ic', { html: icon(v.constructor.ICON, 13) }), h('span.t'), h('span.x', { html: icon('x', 11), title: T('Закрыть') }));
  v.tabEl = tab;
  const tabs = pane.el.firstElementChild;
  tabs.insertBefore(tab, tabs.lastElementChild);
  if (v.constructor.INK) tab.style.setProperty('--ink', v.constructor.INK);
  tab.addEventListener('pointerdown', e => tabPointerDown(e, v, tab));
  tab.addEventListener('click', e => { if (e.target.closest('.x')) { WM.close(v); return; } WM.activate(v); WM.focus(v, true); });
  tab.addEventListener('auxclick', e => { if (e.button === 1) WM.close(v); });
  tab.addEventListener('contextmenu', e => {
    e.preventDefault(); WM.activate(v);
    const vm = v.menu() || [];
    showMenu([...vm, vm.length ? { sep: true } : null,
      { label: T('Плавающее окно'), key: T('перетащить на панель инструментов'), on: () => WM.floatify(v) },
      { label: T('Закрыть'), danger: true, on: () => WM.close(v) },
      { label: T('Закрыть остальные в панели'), on: () => WM.closeOthers(v) }], e.clientX, e.clientY);
  });
  WM.tabTitle(v);
  pane.el.querySelector('.pane-body').append(v.el);
  if (!v.inited) { v.inited = true; v.init(); }
  if (!v._ro) { v._ro = new ResizeObserver(() => { if (v.visible) v.resized(); }); v._ro.observe(v.body); }
  return i;
};
WM.tabTitle = function (v) {
  if (!v.alive) return;
  const s = v.title;
  if (v.tabEl) { const t = v.tabEl.querySelector('.t'); if (t.textContent !== s) { t.textContent = s; v.tabEl.title = s; } }
  if (v.fwin) { const ft = v.fwin.querySelector('.fwin-head .t'); if (ft && ft.textContent !== s) { ft.textContent = s; v.fwin.title = s; } }
};
WM.activate = function (v) {
  const pane = v.pane;
  if (!pane) return;
  pane.active = v;
  WM.showActive(pane);
};
WM.showActive = function (pane) {
  for (const it of pane.items) {
    const on = it === pane.active;
    it.el.classList.toggle('hidden', !on);
    if (on && !it.visible) { it.visible = true; it.show(); it.resized(); }
    else if (!on && it.visible) { it.visible = false; it.hide(); }
    it.tabEl.classList.toggle('on', on);
  }
};
WM.focusPane = function (pane) {
  if (!pane) return;
  for (const p of WM.allGroups()) p.el.classList.toggle('focus', p === pane);
  for (const f of WM.floats) f.fwin.classList.remove('focus');
  const prev = WM.focused;
  WM.focused = pane.active || null;
  WM.showActive(pane);
  if (WM.focused !== prev) emit('focus', WM.focused);
};
WM.focusedPane = function () {
  if (WM.focused && !WM.focused.fwin) return WM.focused.pane;
  const g = WM.allGroups().find(p => p.el.classList.contains('focus'));
  return g || WM.allGroups()[0] || null;
};
WM.removeFromTree = function (v) {
  const pane = v.pane;
  if (!pane) return;
  v.el.remove(); v.tabEl.remove(); v.pane = null; v.visible = false;
  const i = pane.items.indexOf(v);
  if (i >= 0) pane.items.splice(i, 1);
  if (pane.active === v) pane.active = pane.items[Math.min(i, pane.items.length - 1)] || null;
  if (WM.focused === v) WM.focused = pane.active;
  if (!pane.items.length) WM.collapse(pane); else WM.showActive(pane);
};
WM.collapse = function (pane) {
  if (pane === WM.tree) { WM.showActive(pane); return; }
  const parent = WM.parentOf(pane);
  if (!parent) { pane.el.remove(); return; }
  const other = parent.children[0] === pane ? parent.children[1] : parent.children[0];
  const gp = WM.parentOf(parent);
  if (gp) gp.children[gp.children.indexOf(parent)] = other; else WM.tree = other;
  const holder = parent.el.parentElement;
  parent.el.remove(); pane.el.remove();
  holder.append(other.el);
  WM.layoutAll();
};
// обернуть панель panel в новый сплит; panel занимает children[before ? 1 : 0], соседнее место остаётся null
WM.splitAround = function (pane, dir, sizes = [0.5, 0.5], before = false) {
  const node = WM.makeSplit(dir, sizes);
  const parent = WM.parentOf(pane);
  if (parent) parent.children[parent.children.indexOf(pane)] = node; else WM.tree = node;
  const holder = pane.el.parentElement;
  holder.append(node.el);
  node.el.append(pane.el);
  node.children[before ? 1 : 0] = pane;
  return node;
};
// новая пустая панель рядом с pane в сторону dir ('l'|'r'|'t'|'b')
WM.splitFor = function (pane, dir) {
  const horizontal = dir === 'l' || dir === 'r';
  const before = dir === 'l' || dir === 't';
  const node = WM.splitAround(pane, horizontal ? 'h' : 'v', [0.5, 0.5], before);
  const g = WM.makeGroup();
  node.children[before ? 0 : 1] = g;
  node.el.insertBefore(g.el, node.splitter);
  return g;
};

// ---------- раскладка ----------
WM.layoutAll = function () {
  if (!WM.dockEl || !WM.tree) return;
  const r = WM.dockEl.getBoundingClientRect();
  layout(WM.tree, 0, 0, r.width, r.height);
  for (const f of WM.floats) clampFloat(f);
};
// x, y — относительно родительского узла (корня — относительно #dock)
// x, y — относительно родительского узла (корня — относительно #dock)
function layout(node, x, y, w, h) {
  node.rect = { x, y, w, h };
  Object.assign(node.el.style, { left: x + 'px', top: y + 'px', width: Math.max(0, w) + 'px', height: Math.max(0, h) + 'px' });
  if (node.type !== 'split') return;
  const [a, b] = node.children;
  const main = (node.dir === 'h' ? w : h) - GAP;
  const f = Math.max(0.08, Math.min(0.92, node.sizes[0] || 0.5));
  node.sizes = [f, 1 - f];
  const sa = Math.round(main * f), sb = main - sa;
  if (node.dir === 'h') { layout(a, 0, 0, sa, h); layout(b, sa + GAP, 0, sb, h); }     // дети — в координатах родителя
  else { layout(a, 0, 0, w, sa); layout(b, 0, sa + GAP, w, sb); }
  const o = sa + GAP / 2;
  if (node.dir === 'h') Object.assign(node.splitter.style, { left: o + 'px', top: '0px', width: GAP + 4 + 'px', height: h + 'px' });
  else Object.assign(node.splitter.style, { top: o + 'px', left: '0px', height: GAP + 4 + 'px', width: w + 'px' });
}
function splitterDown(e, node) {
  e.preventDefault();
  const start = node.dir === 'h' ? e.clientX : e.clientY;
  const total = (node.dir === 'h' ? node.rect.w : node.rect.h) - GAP;
  const f0 = node.sizes[0];
  const sp = node.splitter;
  sp.classList.add('drag');
  document.body.classList.add('resizing');
  document.body.style.cursor = node.dir === 'h' ? 'col-resize' : 'row-resize';
  const move = ev => {
    const d = (node.dir === 'h' ? ev.clientX : ev.clientY) - start;
    node.sizes = [f0 + d / total];
    layout(node, node.rect.x, node.rect.y, node.rect.w, node.rect.h);
  };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); sp.classList.remove('drag'); document.body.classList.remove('resizing'); document.body.style.cursor = ''; WM.saveSoon(); };
  addEventListener('pointermove', move); addEventListener('pointerup', up);
}

// ---------- перетаскивание вкладок ----------
function tabPointerDown(e, v, tab) {
  if (e.button !== 0 || e.target.closest('.x')) return;
  e.preventDefault();
  const sx = e.clientX, sy = e.clientY;
  let ghost = null, zone = null, preview = null, target = null, cur = { clientX: sx, clientY: sy };
  const start = () => {
    ghost = h('div.drag-ghost', {}, h('div.tab', {}, h('span.ic', { html: icon(v.constructor.ICON, 13) }), h('span.t', { text: v.title })));
    document.body.append(ghost);
    document.body.classList.add('dragging');
    zone = h('div.drop-zone'); preview = h('div.snap-preview.hidden');
    WM.root.append(preview);
  };
  const move = ev => {
    cur = ev;
    if (!ghost) { if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return; start(); }
    ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px';
    target = dropTarget(ev.clientX, ev.clientY, v);
    if (zone.parentElement) zone.remove();
    preview.classList.add('hidden');
    if (!target) return;
    if (target.kind === 'float') {
      preview.classList.remove('hidden');
      const r = WM.root;
      if (target.snap === 'top') setRect(preview, 0, 0, r.clientWidth, r.clientHeight);
      else if (target.snap === 'left') setRect(preview, 0, 0, r.clientWidth / 2, r.clientHeight);
      else if (target.snap === 'right') setRect(preview, r.clientWidth / 2, 0, r.clientWidth / 2, r.clientHeight);
      return;
    }
    const body = target.pane.el.querySelector('.pane-body');
    body.append(zone);
    zone.classList.add('on');
    const w = body.clientWidth, hh = body.clientHeight, e2 = 0.32, m = 6;
    const R = { tab: [m, m, w - 2 * m, hh - 2 * m], l: [0, 0, w * e2, hh], r: [w - w * e2, 0, w * e2, hh], t: [0, 0, w, hh * e2], b: [0, hh - hh * e2, w, hh * e2] }[target.zone];
    Object.assign(zone.style, { left: R[0] + 'px', top: R[1] + 'px', width: R[2] + 'px', height: R[3] + 'px', opacity: target.zone === 'tab' ? .55 : 1 });
  };
  const up = () => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up);
    document.body.classList.remove('dragging');
    if (zone) zone.remove();
    if (preview) preview.remove();
    if (!ghost) { WM.activate(v); WM.focus(v); return; }
    ghost.remove();
    if (!target) return;
    if (target.kind === 'float') {
      if (v.fwin) { v.fwin.style.left = Math.max(0, cur.clientX - 70) + 'px'; v.fwin.style.top = Math.max(0, cur.clientY - 14) + 'px'; if (target.snap) WM.snapTo(v, target.snap); }
      else { WM.removeFromTree(v); WM.addFloat(v, { x: cur.clientX - 70, y: cur.clientY - 14, w: v.constructor.SIZE.w, h: v.constructor.SIZE.h }, target.snap); }
    } else {
      const v2 = v.fwin ? WM.unfloat(v, false) : v;
      if (target.zone === 'tab') { if (v2.pane !== target.pane) { WM.removeFromTree(v2); WM.addTo(target.pane, v2); } }
      else { const g = WM.splitFor(target.pane, target.zone); WM.removeFromTree(v2); WM.addTo(g, v2); }
      WM.activate(v2);
    }
    WM.layoutAll(); WM.focus(v); WM.saveSoon();
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up);
}
function setRect(el, x, y, w, h) { Object.assign(el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' }); }
function dropTarget(x, y, v) {
  const el = document.elementFromPoint(x, y);
  if (el && el.closest && el.closest('#toolbar, #statusbar')) return { kind: 'float', snap: null };     // бросили на панель инструментов → плавающее окно
  const fwin = el && el.closest ? el.closest('.fwin') : null;
  if (fwin && fwin !== v.fwin) return { kind: 'float', snap: null };
  const win = el && el.closest ? el.closest('.pane') : null;
  if (win && win.__node) {
    const r = win.querySelector('.pane-body').getBoundingClientRect();
    const dx = (x - r.left) / r.width, dy = (y - r.top) / r.height, e2 = 0.3;
    return { kind: 'dock', pane: win.__node, zone: dx < e2 ? 'l' : dx > 1 - e2 ? 'r' : dy < e2 ? 't' : dy > 1 - e2 ? 'b' : 'tab' };
  }
  const r = WM.root.getBoundingClientRect();
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
  const snap = y - r.top < 12 ? 'top' : x - r.left < 12 ? 'left' : r.right - x < 12 ? 'right' : null;
  return { kind: 'float', snap };
}

// ---------- плавающие окна ----------
WM.addFloat = function (v, rect = {}, snap = null) {
  const fw = v.constructor.SIZE, r = WM.root.getBoundingClientRect();
  let { x, y, w, h: hh } = rect;
  w = Math.max(200, Math.min(w || fw.w, r.width - 20)); hh = Math.max(120, Math.min(hh || fw.h, r.height - 20));
  x = Math.max(0, Math.min(x !== undefined ? x : 40 + (WM.floats.length % 6) * 30, r.width - w)); y = Math.max(0, Math.min(y !== undefined ? y : 30 + (WM.floats.length % 6) * 26, r.height - hh));
  const fwin = h('div.fwin', { style: { left: x + 'px', top: y + 'px', width: w + 'px', height: hh + 'px', zIndex: String(++zTop) } });
  const head = h('div.fwin-head', {}, h('span.ic', { html: icon(v.constructor.ICON, 13) }), h('span.t', { text: v.title }));
  const btn = (ic, title) => { const b = h('button', { type: 'button', html: icon(ic, 13), title }); head.append(b); return b; };
  const bOp = btn('contrast', T('Прозрачность окна')), bTop = btn('pin', T('Поверх всех окон')), bMax = btn('maximize-2', T('Развернуть (двойной щелчок по заголовку)')), bDock = btn('panels-top-left', T('Вернуть в док')), bX = btn('x', T('Закрыть'));
  const body = h('div.fwin-body');
  fwin.append(head, body);
  for (const c of ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']) { const rh = h('div.res.' + c); body.append(rh); rh.addEventListener('pointerdown', e => resizeDown(e, v, fwin, c)); }
  body.append(v.el);
  v.fwin = fwin; v.fbody = body; v.pane = null;
  WM.floatsEl.append(fwin);
  WM.floats.push(v);
  if (!v.inited) { v.inited = true; v.init(); }
  if (!v._ro) { v._ro = new ResizeObserver(() => { if (v.visible) v.resized(); }); v._ro.observe(v.body); }
  v.visible = true; v.show(); v.resized();
  fwin.style.setProperty('--op', v.params.op !== undefined ? v.params.op : 'var(--op-global, 1)');
  bOp.classList.toggle('on', v.params.op !== undefined && v.params.op < 1);
  bTop.classList.toggle('on', !!v.params.top);
  fwin.classList.toggle('top', !!v.params.top);
  fwin.style.zIndex = zOf(v, false);
  const opPop = () => {
    const pop = h('div.op-pop', {}, h('span', { text: T('прозрачность') }));
    const rng = h('input', { type: 'range', min: 0.3, max: 1, step: 0.05, value: v.params.op === undefined ? 1 : v.params.op, on: { input: () => { v.params.op = +rng.value; fwin.style.setProperty('--op', rng.value); bOp.classList.toggle('on', v.params.op < 1); } } });
    pop.append(rng); fwin.append(pop);
    setTimeout(() => addEventListener('pointerdown', function cl(e) { if (!pop.contains(e.target)) { pop.remove(); removeEventListener('pointerdown', cl, true); WM.saveSoon(); } }, true), 0);
  };
  bOp.onclick = opPop;
  bTop.onclick = () => { v.params.top = !v.params.top; fwin.classList.toggle('top', v.params.top); bTop.classList.toggle('on', v.params.top); fwin.style.zIndex = zOf(v, true); WM.saveSoon(); };
  bMax.onclick = () => WM.toggleMax(v);
  bDock.onclick = () => { WM.unfloat(v, true); WM.focus(v); WM.saveSoon(); };
  bX.onclick = () => WM.close(v);
  head.addEventListener('pointerdown', e => {
    if (e.target.tagName === 'BUTTON' || e.button !== 0) return;
    WM.focus(v);
    headDrag(e, v, fwin);
  });
  head.addEventListener('contextmenu', e => { e.preventDefault(); WM.focus(v); showMenu([...v.menu(), { sep: true }, { label: T('Прозрачность…'), on: opPop }, { label: v.params.top ? T('Не поверх всех') : T('Поверх всех окон'), on: () => bTop.onclick() }, { label: T('В док'), on: () => { WM.unfloat(v, true); WM.focus(v); WM.saveSoon(); } }, { label: T('Закрыть'), danger: true, on: () => WM.close(v) }], e.clientX, e.clientY); });
  head.addEventListener('dblclick', e => { if (e.target.tagName !== 'BUTTON') WM.toggleMax(v); });
  if (snap) WM.snapTo(v, snap);
  return v;
};
WM.focus = function (v, focusEl = false) {
  if (!v || !v.alive) return;
  const prev = WM.focused;
  if (v.fwin) {
    v.fwin.style.zIndex = zOf(v, true);
    for (const f of WM.floats) f.fwin.classList.toggle('focus', f === v);
    for (const p of WM.allGroups()) p.el.classList.remove('focus');
    WM.focused = v;
  } else if (v.pane) {
    WM.activate(v);
    for (const p of WM.allGroups()) p.el.classList.toggle('focus', p === v.pane);
    for (const f of WM.floats) f.fwin.classList.remove('focus');
    WM.focused = v;
  }
  if (prev !== v) emit('focus', v);
  if (focusEl && !v.el.contains(document.activeElement)) v.focus();
};
WM.removeFloat = function (v) {
  v.el.remove(); v.fwin.remove(); v.fwin = null; v.pane = null; v.visible = false;
  WM.floats = WM.floats.filter(f => f !== v);
  if (WM.focused === v) WM.focused = null;
};
// сделать из вкладки плавающее окно (на месте, где она была)
WM.floatify = function (v) {
  if (!v || v.fwin || !v.alive) return v;
  const r = v.el.getBoundingClientRect(), fw = v.constructor.SIZE;
  const wr = WM.root.getBoundingClientRect();
  WM.removeFromTree(v);
  WM.addFloat(v, { x: Math.max(0, r.left - wr.left + 40), y: Math.max(0, r.top - wr.top + 30), w: clampN(fw.w, 260, Math.max(260, r.width)), h: clampN(fw.h, 160, Math.max(160, r.height)) });
  WM.focus(v); WM.saveSoon();
  return v;
};
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
WM.unfloat = function (v, dock = true) {
  v.fwin.remove();
  WM.floats = WM.floats.filter(f => f !== v);
  v.fwin = null; v.visible = false;
  if (dock) { const pane = WM.focusedPane() || WM.rootGroup(); WM.addTo(pane, v); WM.activate(v); WM.layoutAll(); }
  return v;
};
// содержимому не хватает места (экранная клавиатура): плавающее окно вырастает до минимума w × h и, если нужно, сдвигается,
// чтобы поместиться в рабочем поле; меньше не становится
WM.grow = function (v, w, h) {
  const f = v.fwin; if (!f || v.maxRect) return;
  const r = WM.root, W = Math.max(f.offsetWidth, Math.min(w, r.clientWidth)), H = Math.max(f.offsetHeight, Math.min(h, r.clientHeight));
  const x = Math.max(0, Math.min(f.offsetLeft, r.clientWidth - W)), y = Math.max(0, Math.min(f.offsetTop, r.clientHeight - H));
  if (W === f.offsetWidth && H === f.offsetHeight && x === f.offsetLeft && y === f.offsetTop) return;
  setRect(f, x, y, W, H); v.resized(); WM.saveSoon();
};
// то же для закреплённой панели: делители на пути от корня сдвигаются так, чтобы панель получила не меньше w × h — насколько
// позволяют соседние панели (им оставляется минимум) и пределы делителя 8–92 %
WM.fit = function (v, w, h) {
  const g = v.pane; if (!g || !WM.tree) return;
  const path = [];
  (function find(n, acc) { if (n === g) { path.push(...acc); return true; } if (n.type !== 'split') return false; return find(n.children[0], [...acc, [n, 0]]) || find(n.children[1], [...acc, [n, 1]]); })(WM.tree, []);
  if (!path.length) return;
  WM.layoutAll();
  // сколько пикселей нужно узлу вдоль направления: нужной панели — w или h, соседней — 60, разветвлению вдоль направления — сумма детей, поперёк — максимум
  const need = (n, dir) => n === g ? (dir === 'h' ? w : h) : n.type !== 'split' ? 60
    : n.dir === dir ? need(n.children[0], dir) + need(n.children[1], dir) + GAP : Math.max(need(n.children[0], dir), need(n.children[1], dir));
  for (const [n, i] of path) {
    const main = (n.dir === 'h' ? n.rect.w : n.rect.h) - GAP, cur = n.children[i].rect[n.dir === 'h' ? 'w' : 'h'], want = need(n.children[i], n.dir);
    if (want > cur) { const f = Math.max(0.08, Math.min(0.92, want / main)); n.sizes = i === 0 ? [f, 1 - f] : [1 - f, f]; }
  }
  WM.layoutAll(); WM.saveSoon();
};
WM.toggleMax = function (v) {
  const f = v.fwin; if (!f) return;
  if (!v.maxRect) {
    v.maxRect = { x: f.offsetLeft, y: f.offsetTop, w: f.offsetWidth, h: f.offsetHeight };
    f.classList.add('max');
    setRect(f, 0, 0, WM.root.clientWidth, WM.root.clientHeight);
  } else { f.classList.remove('max'); setRect(f, v.maxRect.x, v.maxRect.y, v.maxRect.w, v.maxRect.h); v.maxRect = null; }
  v.resized();
};
WM.snapTo = function (v, snap) {
  const f = v.fwin; if (!f) return;
  if (!v.maxRect) v.maxRect = { x: f.offsetLeft, y: f.offsetTop, w: f.offsetWidth, h: f.offsetHeight };
  const r = WM.root;
  f.classList.toggle('max', snap === 'top');
  if (snap === 'top') setRect(f, 0, 0, r.clientWidth, r.clientHeight);
  else if (snap === 'left') setRect(f, 0, 0, r.clientWidth / 2 - 1, r.clientHeight);
  else if (snap === 'right') setRect(f, r.clientWidth / 2 + 1, 0, r.clientWidth / 2 - 1, r.clientHeight);
  v.resized();
};
function clampFloat(v) {
  const f = v.fwin; if (!f || v.maxRect) return;
  const r = WM.root;
  if (f.offsetLeft > r.clientWidth - 60) f.style.left = Math.max(0, r.clientWidth - 60) + 'px';
  if (f.offsetTop > r.clientHeight - 30) f.style.top = Math.max(0, r.clientHeight - 30) + 'px';
}
function headDrag(e, v, fwin) {
  let sx = e.clientX, sy = e.clientY, ox = fwin.offsetLeft, oy = fwin.offsetTop;
  let preview = null, snap = null;
  const move = ev => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (!preview && Math.hypot(dx, dy) < 3) return;
    if (!preview) {
      preview = h('div.snap-preview.hidden'); WM.root.append(preview);
      document.body.classList.add('resizing');
      if (v.maxRect) {
        // развёрнутое окно при перетаскивании восстанавливает размер под курсором — и отсчёт сдвига ведём уже от нового положения
        fwin.classList.remove('max'); setRect(fwin, v.maxRect.w > 300 ? ev.clientX - v.maxRect.w / 2 : v.maxRect.x, v.maxRect.y, v.maxRect.w, v.maxRect.h); v.maxRect = null; v.resized();
        sx = ev.clientX; sy = ev.clientY; ox = fwin.offsetLeft; oy = fwin.offsetTop;
        return;
      }
    }
    fwin.style.left = ox + dx + 'px'; fwin.style.top = oy + dy + 'px';
    const wx = ox + dx + fwin.offsetWidth / 2, wy = oy + dy;
    snap = wy < 6 ? 'top' : wx < 6 ? 'left' : wx > WM.root.clientWidth - 6 ? 'right' : null;
    preview.classList.toggle('hidden', !snap);
    const r = WM.root;
    if (snap === 'top') setRect(preview, 0, 0, r.clientWidth, r.clientHeight); else if (snap === 'left') setRect(preview, 0, 0, r.clientWidth / 2, r.clientHeight); else if (snap === 'right') setRect(preview, r.clientWidth / 2, 0, r.clientWidth / 2, r.clientHeight);
  };
  const up = () => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); document.body.classList.remove('resizing');
    if (preview) preview.remove();
    if (snap) WM.snapTo(v, snap);
    clampFloat(v); WM.saveSoon();
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up);
}
function resizeDown(e, v, fwin, dir) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  WM.focus(v);
  if (v.maxRect) return;
  const sx = e.clientX, sy = e.clientY, r0 = { x: fwin.offsetLeft, y: fwin.offsetTop, w: fwin.offsetWidth, h: fwin.offsetHeight };
  document.body.classList.add('resizing');
  document.body.style.cursor = getComputedStyle(e.currentTarget).cursor;
  const move = ev => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    let { x, y, w, h } = r0;
    if (dir.includes('e')) w = Math.max(200, r0.w + dx);
    if (dir.includes('s')) h = Math.max(100, r0.h + dy);
    if (dir.includes('w')) { w = Math.max(200, r0.w - dx); x = r0.x + (r0.w - w); }
    if (dir.includes('n')) { h = Math.max(100, r0.h - dy); y = Math.max(0, r0.y + (r0.h - h)); }
    setRect(fwin, x, y, w, h);
  };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); document.body.classList.remove('resizing'); document.body.style.cursor = ''; v.resized(); WM.saveSoon(); };
  addEventListener('pointermove', move); addEventListener('pointerup', up);
}

// ---------- вещание событий видам ----------
// события отладчика видам, которые подписываются через refresh() (остальные подписываются сами через on())
WM.broadcast = function (what, data) {
  for (const v of WM.views.values()) if (v.alive && v.visible && v.refresh !== View.prototype.refresh) { try { v.refresh(what, data); } catch (e) { console.error(v.type, e); } }
};
WM.tickTitles = function () { for (const v of WM.views.values()) WM.tabTitle(v); };
WM.each = function (fn) { for (const v of WM.views.values()) if (v.alive) fn(v); };
WM.ofType = function (type) { return [...WM.views.values()].filter(v => v.alive && v.type === type); };
WM.active = function () { return WM.focused && WM.focused.alive ? WM.focused : null; };
WM.globalOpacity = function (op) {
  WM.dockEl.style.setProperty('--op', op); WM.floatsEl.style.setProperty('--op', op); WM.floatsEl.style.setProperty('--op-global', op);
};

// ---------- сохранение/восстановление ----------
WM.saveSoon = function () { clearTimeout(WM.saveTimer); WM.saveTimer = setTimeout(() => WM.save(), 500); };
WM.spec = function () {                                             // текущая раскладка как описание для restore
  const ser = n => n.type === 'group' ? { type: 'group', items: n.items.map(v => ({ type: v.type, params: { ...v.params } })), active: Math.max(0, n.items.indexOf(n.active)) } : { type: 'split', dir: n.dir, sizes: n.sizes, children: n.children.map(ser) };
  return { tree: WM.tree ? ser(WM.tree) : null, floats: WM.floats.map(v => ({ type: v.type, params: { ...v.params }, rect: v.maxRect || { x: v.fwin.offsetLeft, y: v.fwin.offsetTop, w: v.fwin.offsetWidth, h: v.fwin.offsetHeight }, max: !!v.maxRect })),
  };
};
WM.save = function () {
  try { localStorage.setItem('zxdbg.layout', JSON.stringify(WM.spec())); } catch { /* квота */ }
};

WM.clear = function () {
  for (const v of [...WM.views.values()]) { try { v.destroy(); } catch { /* вид уже мёртв */ } if (v._ro) v._ro.disconnect(); }
  WM.views.clear(); WM.floats = []; WM.focused = null;
  if (WM.tree) { WM.tree.el.remove(); WM.tree = null; }
  WM.floatsEl.innerHTML = ''; WM.dockEl.innerHTML = '';
};
// убрать из раскладки неизвестные виды, дубли одиночных видов и пустые узлы; null — раскладка непригодна
function prune(n, used) {
  if (!n || typeof n !== 'object') return null;
  if (n.type === 'split') {
    if (n.dir !== 'h' && n.dir !== 'v') return null;
    const kids = (Array.isArray(n.children) ? n.children : []).map(c => prune(c, used)).filter(Boolean);
    if (!kids.length) return null;
    if (kids.length === 1) return kids[0];
    const rest = kids.length === 2 ? kids[1] : { type: 'split', dir: n.dir, sizes: [0.5, 0.5], children: kids.slice(1) };
    return { type: 'split', dir: n.dir, sizes: validSizes(n.sizes), children: [kids[0], rest] };
  }
  if (n.type !== 'group' || !Array.isArray(n.items)) return null;
  const items = n.items.filter(it => {
    if (!it || !WM.types.has(it.type)) return false;
    if (WM.types.get(it.type).SINGLE) { if (used.has(it.type)) return false; used.add(it.type); }
    return true;
  });
  return items.length ? { type: 'group', items, active: Math.max(0, Math.min(n.active || 0, items.length - 1)) } : null;
}
const validSizes = s => Array.isArray(s) && s.length === 2 && s.every(x => typeof x === 'number' && isFinite(x)) ? s : [0.5, 0.5];
WM.restore = function (spec) {
  const src = spec && typeof spec === 'object' ? spec : {};
  const used = new Set();
  const tree = prune(src.tree, used);
  if (!tree) { if (src !== PRESETS.debug) return WM.restore(PRESETS.debug); return; }
  const floats = (Array.isArray(src.floats) ? src.floats : []).filter(f => {
    if (!f || !WM.types.has(f.type) || !f.rect || typeof f.rect !== 'object') return false;
    if (WM.types.get(f.type).SINGLE) { if (used.has(f.type)) return false; used.add(f.type); }
    return true;
  });
  WM.clear();
  const build = n => {
    if (n.type === 'split') { const node = WM.makeSplit(n.dir, n.sizes); node.children = n.children.map(c => { const k = build(c); node.el.insertBefore(k.el, node.splitter); return k; }); return node; }
    const g = WM.makeGroup();
    for (const it of n.items) WM.addTo(g, WM.create(it.type, it.params));
    g.active = g.items[Math.min(n.active || 0, g.items.length - 1)] || null;
    return g;
  };
  WM.tree = build(tree);
  WM.dockEl.append(WM.tree.el);
  WM.layoutAll();
  for (const f of floats) {
    try { const v = WM.create(f.type, f.params); WM.addFloat(v, f.rect); if (f.max) WM.toggleMax(v); } catch (e) { console.warn(T('плавающее окно не восстановлено'), f.type, e); }
  }
  for (const g of WM.allGroups()) WM.showActive(g);
  const g0 = WM.allGroups()[0];
  if (g0) { if (g0.active) WM.activate(g0.active); WM.focusPane(g0); }
  emit('layout-restored', spec);
  WM.saveSoon();
};
// структура раскладки без размеров: так узнаём сохранённую встроенную раскладку, которую пользователь не менял
// children/items в сохранённой раскладке могут оказаться чем угодно (строка, число): без проверки массива
// shape() бросал TypeError в WM.load — до prune() — и приложение запускалось с пустым доком
const arr = x => Array.isArray(x) ? x : [];
const shape = n => !n || typeof n !== 'object' ? '' : n.type === 'split' ? `${n.dir}(${arr(n.children).map(shape).join(',')})`
  : n.type === 'group' ? `[${arr(n.items).map(it => it && it.type).join(',')}]` : '';
const OLD_DEBUG = ['h([disasm],v([screen],v(h([regs],[stack,dump]),[console,bps,watches])))'];      // «Отладка» до карточек A/F
WM.load = function () {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('zxdbg.layout') || 'null'); } catch { saved = null; }
  // нетронутая прежняя «Отладка» заменяется новой: в старой окну регистров не хватало места для карточек A и F
  if (saved && saved.tree && !(saved.floats && saved.floats.length) && OLD_DEBUG.includes(shape(saved.tree))) saved = PRESETS.debug;
  WM.restore(saved && saved.tree ? saved : PRESETS.debug);
};

// ---------- раскладки ----------
export const PRESETS = {
  debug: { name: 'Отладка', tree: { type: 'split', dir: 'h', sizes: [0.55, 0.45], children: [
    { type: 'split', dir: 'v', sizes: [0.76, 0.24], children: [
      { type: 'group', items: [{ type: 'disasm' }], active: 0 },
      { type: 'group', items: [{ type: 'console' }, { type: 'bps' }, { type: 'watches' }], active: 0 }] },
    { type: 'split', dir: 'v', sizes: [0.33, 0.67], children: [
      { type: 'group', items: [{ type: 'screen' }], active: 0 },
      { type: 'split', dir: 'h', sizes: [0.55, 0.45], children: [
        { type: 'group', items: [{ type: 'regs' }], active: 0 },
        { type: 'group', items: [{ type: 'stack' }, { type: 'dump' }], active: 0 }] }] } ] }, floats: [] },
  disasm: { name: 'Дизасемблер', tree: { type: 'split', dir: 'h', sizes: [0.62, 0.38], children: [
    { type: 'group', items: [{ type: 'disasm' }], active: 0 },
    { type: 'split', dir: 'v', sizes: [0.5, 0.5], children: [
      { type: 'group', items: [{ type: 'functions' }, { type: 'decompile' }], active: 0 },
      { type: 'group', items: [{ type: 'ai' }, { type: 'source' }], active: 0 } ] } ] }, floats: [] },
  audit: { name: 'Аудит', tree: { type: 'split', dir: 'h', sizes: [0.36, 0.64], children: [
    { type: 'group', items: [{ type: 'disasm' }], active: 0 },
    { type: 'split', dir: 'h', sizes: [0.5, 0.5], children: [
      { type: 'split', dir: 'v', sizes: [0.5, 0.5], children: [{ type: 'group', items: [{ type: 'hot' }], active: 0 }, { type: 'group', items: [{ type: 'map' }, { type: 'trace' }], active: 0 }] },
      { type: 'split', dir: 'v', sizes: [0.5, 0.5], children: [{ type: 'group', items: [{ type: 'dump' }], active: 0 }, { type: 'group', items: [{ type: 'search' }, { type: 'history' }], active: 0 }] } ] } ] }, floats: [] },
};
WM.preset = function (name) { WM.restore(PRESETS[name] || PRESETS.debug); };

// ---------- инициализация ----------
WM.init = function (root) {
  WM.root = root;
  WM.dockEl = $('#dock'); WM.floatsEl = $('#floats');
  addEventListener('resize', () => WM.layoutAll());
};
