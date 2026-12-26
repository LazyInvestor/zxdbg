import { T } from '../i18n.js';
// view.js — базовый класс вида (содержимого окна). Конкретные виды — в views/*.js.
import { h } from './core.js';

let VID = 0;
export class View {
  static TYPE = 'view';
  static get TITLE() { return T('Окно'); }
  static ICON = 'square';
  static INK = null;                 // цвет черты вкладки (тема); null — акцент
  static SINGLE = false;             // один экземпляр на приложение
  static FLOAT = false;              // открывается плавающим окном, а не в доке (меню «Окно»); в док его можно перетащить
  static DEFAULTS = {};              // параметры по умолчанию
  static SIZE = { w: 460, h: 320 };  // размер плавающего окна по умолчанию

  constructor(params) {
    this.id = ++VID;
    this.params = { ...this.constructor.DEFAULTS, ...(params || {}) };
    this.alive = true;
    this.visible = false;
    this.el = h('div.view', { 'data-id': this.id });
    this.body = h('div.view-body');
    this.foot = h('div.view-foot');
    this.el.append(this.body, this.foot);
    this.el.tabIndex = -1;
  }
  get type() { return this.constructor.TYPE; }
  get title() { const s = this.subtitle; return this.constructor.TITLE + (s ? ' · ' + s : ''); }
  get subtitle() { return ''; }
  // вызывается один раз после вставки в DOM
  init() {}
  // обновление по событиям: 'state' | 'frame' | 'analysis' | 'load' | 'ann' | 'settings' …
  refresh(what, data) {}
  show() { this.visible = true; }
  hide() { this.visible = false; }
  focus() { const f = this.el.querySelector('[tabindex="0"], input, .list, .disasm, canvas'); if (f) f.focus({ preventScroll: true }); }
  destroy() { this.alive = false; }
  // пункты меню «⋮» в заголовке окна (переопределяется)
  menu() { return []; }
  setFoot(html) { this.foot.innerHTML = html; this.foot.classList.toggle('hidden', !html); }
  // перерисовка при изменении размера контейнера
  resized() {}
}
export function watchResize(view, fn) {
  const ro = new ResizeObserver(() => { if (view.visible) fn(); });
  ro.observe(view.body);
  view._ro = ro;
  return () => ro.disconnect();
}
