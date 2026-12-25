// GRIDIRON LAB - element builder and reusable widgets (docs/UI_GUIDE.md section 5).
//
// Every widget returns a small controller: { el, ...methods }. Append `el`; call the methods from your panel's
// update(). Widgets never touch the store: pass callbacks. All interactive parts are real <button> / <input> /
// <select> elements with labels, visible focus rings and >= 40 px touch targets (see styles.css .gl-btn, .gl-field).
//
//   h(tag, props, ...children)      element builder
//   button, iconButton, toggle, chip, select, slider, stepper, numberInput, textInput, segmented, tabs, section,
//   table, progress, toast, modal, confirm, menu, field (label wrapper), emptyState

import { icon } from './icons.js';

let uid = 0;

function nextId(prefix) {
  uid += 1;
  return `gl-${prefix}-${uid}`;
}

/**
 * h('div', { class: 'a b', text: 'hi', title, dataset: { gl: 'x' }, attrs: { role: 'tab' }, style: { width: '4px' },
 *            on: { click: fn }, hidden: bool, disabled: bool }, child, 'text', [more children], null)
 * Any other prop is assigned as a DOM property. Children: Node | string | number | array | null/false (skipped).
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    const keys = Object.keys(props);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = props[k];
      if (v === undefined || v === null) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'attrs') {
        const ak = Object.keys(v);
        for (let j = 0; j < ak.length; j++) if (v[ak[j]] !== null && v[ak[j]] !== undefined && v[ak[j]] !== false) el.setAttribute(ak[j], String(v[ak[j]]));
      } else if (k === 'style') Object.assign(el.style, v);
      else if (k === 'on') {
        const ek = Object.keys(v);
        for (let j = 0; j < ek.length; j++) el.addEventListener(ek[j], v[ek[j]]);
      } else el[k] = v;
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (typeof c === 'string' || typeof c === 'number') el.appendChild(document.createTextNode(String(c)));
    else el.appendChild(c);
  }
}

/** Remove every child of an element. */
export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/** Set textContent only when it changed (cheap to call from update()). */
export function setText(el, text) {
  const t = text === null || text === undefined ? '' : String(text);
  if (el.textContent !== t) el.textContent = t;
}

// ---------------------------------------------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------------------------------------------

/**
 * button({ label, icon, variant: 'default' | 'primary' | 'ghost' | 'danger', size: 'sm' | 'md', title, onClick,
 *          dataset, pressed (makes it a toggle button with aria-pressed) }) -> { el, setLabel, setDisabled, setPressed, setIcon }
 */
export function button(opts) {
  const o = opts || {};
  const labelEl = o.label !== undefined && o.label !== null ? h('span', { class: 'gl-btn__label', text: o.label }) : null;
  let iconEl = o.icon ? icon(o.icon, o.iconSize) : null;
  const el = h('button', {
    class: `gl-btn gl-btn--${o.variant || 'default'}${o.size === 'sm' ? ' gl-btn--sm' : ''}${!labelEl ? ' gl-btn--icon' : ''}${o.class ? ` ${o.class}` : ''}`,
    type: 'button',
    title: o.title,
    dataset: o.dataset,
    attrs: { 'aria-label': !labelEl ? (o.ariaLabel || o.title) : o.ariaLabel },
  }, iconEl, labelEl);
  if (typeof o.onClick === 'function') el.addEventListener('click', (ev) => o.onClick(ev));
  if (o.disabled) el.disabled = true;
  const api = {
    el,
    setLabel(text) {
      if (labelEl) setText(labelEl, text);
    },
    setDisabled(v) {
      el.disabled = !!v;
    },
    setPressed(v) {
      el.setAttribute('aria-pressed', v ? 'true' : 'false');
      el.classList.toggle('is-active', !!v);
    },
    setIcon(name) {
      const next = icon(name, o.iconSize);
      if (iconEl) el.replaceChild(next, iconEl);
      else el.insertBefore(next, el.firstChild);
      iconEl = next;
    },
    setTitle(text) {
      el.title = text;
      if (!labelEl) el.setAttribute('aria-label', text);
    },
  };
  if (typeof o.pressed === 'boolean') api.setPressed(o.pressed);
  return api;
}

/** Icon-only button (40 x 40 hit area). */
export function iconButton(name, title, onClick, opts) {
  return button({ ...(opts || {}), icon: name, title, onClick });
}

/** chip({ label, pressed, onChange(bool), dataset }) - pill toggle (overlay chips, filters). */
export function chip(opts) {
  const o = opts || {};
  let on = !!o.pressed;
  const el = h('button', { class: 'gl-chip', type: 'button', text: o.label, title: o.title, dataset: o.dataset, attrs: { 'aria-pressed': on ? 'true' : 'false' } });
  el.classList.toggle('is-active', on);
  el.addEventListener('click', () => {
    if (typeof o.onChange === 'function') o.onChange(!on);
  });
  return {
    el,
    set(v) {
      on = !!v;
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      el.classList.toggle('is-active', on);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Form controls
// ---------------------------------------------------------------------------------------------------------------

/** field(label, control, { hint, inline }) - a labelled row; returns the wrapper element. */
export function field(label, control, opts) {
  const o = opts || {};
  const id = control.id || (control.id = nextId('f'));
  return h('div', { class: `gl-field${o.inline ? ' gl-field--inline' : ''}${o.class ? ` ${o.class}` : ''}` },
    h('label', { class: 'gl-field__label', htmlFor: id, text: label }),
    control,
    o.hint ? h('div', { class: 'gl-field__hint', text: o.hint }) : null);
}

/**
 * toggle({ label, value, onChange(bool), title }) -> { el, set(bool) } - an accessible switch (role="switch").
 */
export function toggle(opts) {
  const o = opts || {};
  let on = !!o.value;
  const btn = h('button', { class: 'gl-switch', type: 'button', title: o.title, dataset: o.dataset, attrs: { role: 'switch', 'aria-checked': on ? 'true' : 'false' } },
    o.icon ? h('span', { class: 'gl-switch__icon' }, icon(o.icon, 16)) : null,
    h('span', { class: 'gl-switch__track' }, h('span', { class: 'gl-switch__thumb' })),
    o.label ? h('span', { class: 'gl-switch__label', text: o.label }) : null);
  if (o.label && o.title) btn.setAttribute('aria-label', `${o.label}: ${o.title}`);
  if (!o.label && o.title) btn.setAttribute('aria-label', o.title);
  btn.addEventListener('click', () => {
    if (typeof o.onChange === 'function') o.onChange(!on);
  });
  return {
    el: btn,
    set(v) {
      on = !!v;
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    },
  };
}

function fillOptions(sel, options) {
  clear(sel);
  let group = null;
  let groupEl = null;
  for (let i = 0; i < options.length; i++) {
    const op = typeof options[i] === 'object' ? options[i] : { value: options[i], label: String(options[i]) };
    const optEl = h('option', { value: String(op.value), text: op.label === undefined ? String(op.value) : op.label, disabled: !!op.disabled });
    if (op.group) {
      if (op.group !== group) {
        group = op.group;
        groupEl = h('optgroup', { label: op.group });
        sel.appendChild(groupEl);
      }
      groupEl.appendChild(optEl);
    } else {
      group = null;
      sel.appendChild(optEl);
    }
  }
}

/**
 * select({ label, options: [{ value, label, group?, disabled? }] | [values], value, onChange(value), compact, title })
 * -> { el (labelled wrapper), input (the <select>), set(value), setOptions(options, value?) }
 */
export function select(opts) {
  const o = opts || {};
  const id = nextId('sel');
  const input = h('select', { class: 'gl-select', id, title: o.title, dataset: o.dataset });
  fillOptions(input, o.options || []);
  if (o.value !== undefined && o.value !== null) input.value = String(o.value);
  input.addEventListener('change', () => {
    if (typeof o.onChange === 'function') o.onChange(input.value);
  });
  const el = h('div', { class: `gl-field${o.compact ? ' gl-field--compact' : ''}${o.class ? ` ${o.class}` : ''}` },
    o.label ? h('label', { class: 'gl-field__label', htmlFor: id, text: o.label }) : null, input);
  if (!o.label && o.title) input.setAttribute('aria-label', o.title);
  return {
    el,
    input,
    set(v) {
      const s = String(v);
      if (input.value !== s) input.value = s;
    },
    setOptions(options, v) {
      const keep = v === undefined ? input.value : String(v);
      fillOptions(input, options);
      input.value = keep;
    },
  };
}

function clampNum(v, min, max) {
  let x = v;
  if (Number.isFinite(min) && x < min) x = min;
  if (Number.isFinite(max) && x > max) x = max;
  return x;
}

function decimalsOf(step) {
  const s = String(step);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

/**
 * slider({ label, min, max, step, value, unit, onInput(v) (while dragging), onChange(v) (committed) })
 * -> { el, set(v), setDisabled } - a range input paired with a numeric input; both stay in sync.
 */
/** Sideways finger travel (CSS px) before a touch on a slider starts changing its value. */
export const SLIDER_DRAG_PX = 8;

export function slider(opts) {
  const o = opts || {};
  const id = nextId('rng');
  const step = Number.isFinite(o.step) ? o.step : 1;
  const dec = decimalsOf(step);
  const range = h('input', { class: 'gl-range', type: 'range', id, min: String(o.min), max: String(o.max), step: String(step), dataset: o.dataset });
  const number = h('input', {
    class: 'gl-input gl-input--num', type: 'number', min: String(o.min), max: String(o.max), step: String(step),
    attrs: { 'aria-label': `${o.label || 'value'} (number)`, inputmode: 'decimal' },
  });
  const show = (v) => {
    range.value = String(v);
    number.value = Number(v).toFixed(dec);
  };
  show(Number.isFinite(o.value) ? o.value : o.min);
  const read = (src) => {
    const v = Number(src.value);
    return Number.isFinite(v) ? clampNum(v, o.min, o.max) : null;
  };
  // Touch guard: sliders are nearly as wide as a phone sheet, so a finger that starts a vertical scroll on one must
  // not change it. A touch changes the value only once it has moved SLIDER_DRAG_PX sideways (and more sideways than
  // vertically); a tap or a vertical swipe leaves the value where it was. Mouse and keyboard are unaffected.
  let touch = null; // { x, y, value, mode: '' | 'drag' | 'scroll' }
  let blockUntil = 0;
  let lastGood = Number(range.value);
  const revert = () => {
    if (!touch) return;
    range.value = String(touch.value);
    number.value = Number(touch.value).toFixed(dec);
  };
  const guarded = () => (touch !== null && touch.mode !== 'drag') || (blockUntil > 0 && Date.now() < blockUntil);
  range.addEventListener('touchstart', (ev) => {
    const t = ev.touches && ev.touches[0];
    if (!t) return;
    touch = { x: t.clientX, y: t.clientY, value: Number(range.value), mode: '' };
    blockUntil = 0;
  }, { passive: true });
  range.addEventListener('touchmove', (ev) => {
    const t = ev.touches && ev.touches[0];
    if (!touch || !t || touch.mode) return;
    const dx = Math.abs(t.clientX - touch.x);
    const dy = Math.abs(t.clientY - touch.y);
    if (dx >= SLIDER_DRAG_PX && dx > dy) touch.mode = 'drag';
    else if (dy >= SLIDER_DRAG_PX) {
      touch.mode = 'scroll';
      revert();
    }
  }, { passive: true });
  const endTouch = () => {
    if (!touch) return;
    if (touch.mode !== 'drag') {
      revert();
      lastGood = touch.value;
      blockUntil = Date.now() + 400; // the browser's own input / change for this touch arrive after touchend
    }
    touch = null;
  };
  range.addEventListener('touchend', endTouch, { passive: true });
  range.addEventListener('touchcancel', endTouch, { passive: true });
  range.addEventListener('input', () => {
    if (guarded()) {
      range.value = String(touch ? touch.value : lastGood);
      return;
    }
    const v = read(range);
    if (v === null) return;
    lastGood = v;
    number.value = v.toFixed(dec);
    if (typeof o.onInput === 'function') o.onInput(v);
  });
  range.addEventListener('change', () => {
    if (guarded()) {
      range.value = String(touch ? touch.value : lastGood);
      return;
    }
    const v = read(range);
    if (v !== null) lastGood = v;
    if (v !== null && typeof o.onChange === 'function') o.onChange(v);
  });
  number.addEventListener('change', () => {
    const v = read(number);
    if (v === null) return;
    show(v);
    if (typeof o.onInput === 'function') o.onInput(v);
    if (typeof o.onChange === 'function') o.onChange(v);
  });
  const el = h('div', { class: 'gl-field gl-slider' },
    h('label', { class: 'gl-field__label', htmlFor: id, text: o.label || '' }),
    h('div', { class: 'gl-slider__row' }, range, number, o.unit ? h('span', { class: 'gl-slider__unit', text: o.unit }) : null));
  return {
    el,
    set(v) {
      if (document.activeElement === range || document.activeElement === number) return; // never fight the user's hand
      if (Number.isFinite(v)) {
        show(v);
        lastGood = Number(v);
      }
    },
    setDisabled(d) {
      range.disabled = !!d;
      number.disabled = !!d;
    },
  };
}

/**
 * stepper({ label, value, min, max, step, format(v), onChange(v) }) -> { el, set(v) } - minus / value / plus.
 */
export function stepper(opts) {
  const o = opts || {};
  const step = Number.isFinite(o.step) ? o.step : 1;
  let value = Number.isFinite(o.value) ? o.value : 0;
  const fmtV = typeof o.format === 'function' ? o.format : (v) => String(v);
  const out = h('output', { class: 'gl-stepper__value', text: fmtV(value) });
  const change = (d) => {
    const v = clampNum(Math.round((value + d) / step) * step, o.min, o.max);
    if (v !== value && typeof o.onChange === 'function') o.onChange(v);
  };
  const dec = button({ icon: 'minus', title: `Decrease ${o.label || 'value'}`, onClick: () => change(-step), variant: 'ghost' });
  const inc = button({ icon: 'plus', title: `Increase ${o.label || 'value'}`, onClick: () => change(step), variant: 'ghost' });
  const el = h('div', { class: 'gl-field gl-field--inline' },
    o.label ? h('span', { class: 'gl-field__label', text: o.label }) : null,
    h('div', { class: 'gl-stepper', attrs: { role: 'group', 'aria-label': o.label } }, dec.el, out, inc.el));
  return {
    el,
    set(v) {
      value = v;
      setText(out, fmtV(v));
      dec.setDisabled(Number.isFinite(o.min) && v <= o.min);
      inc.setDisabled(Number.isFinite(o.max) && v >= o.max);
    },
  };
}

/** numberInput({ label, value, min, max, step, onChange(v), compact }) -> { el, input, set } */
export function numberInput(opts) {
  const o = opts || {};
  const id = nextId('num');
  const input = h('input', {
    class: 'gl-input gl-input--num', type: 'number', id, title: o.title, dataset: o.dataset,
    attrs: { min: o.min, max: o.max, step: o.step === undefined ? 1 : o.step, inputmode: 'numeric' },
  });
  if (o.value !== undefined) input.value = String(o.value);
  // The field must never show a number that is not the value in use: while the user is typing it is left alone, but
  // once he commits (Enter / change) or leaves the field, what the owner actually stored is written back - clamped,
  // rounded, or unchanged when the text was not a number.
  let typing = false;
  let current = o.value !== undefined ? o.value : '';
  input.addEventListener('input', () => { typing = true; });
  input.addEventListener('change', () => {
    typing = false;
    const v = input.value.trim() === '' ? NaN : Number(input.value);
    if (Number.isFinite(v) && typeof o.onChange === 'function') {
      const c = clampNum(v, o.min, o.max);
      current = c;
      o.onChange(c);
    }
    if (input.value !== String(current)) input.value = String(current);
  });
  input.addEventListener('blur', () => {
    typing = false;
    if (input.value !== String(current)) input.value = String(current);
  });
  const el = h('div', { class: `gl-field${o.compact ? ' gl-field--compact' : ''}` },
    o.label ? h('label', { class: 'gl-field__label', htmlFor: id, text: o.label }) : null, input);
  if (!o.label && o.title) input.setAttribute('aria-label', o.title);
  return {
    el,
    input,
    set(v) {
      current = v;
      if (!(document.activeElement === input && typing) && input.value !== String(v)) input.value = String(v);
    },
  };
}

/** textInput({ label, value, placeholder, onChange(text), compact }) -> { el, input, set } */
export function textInput(opts) {
  const o = opts || {};
  const id = nextId('txt');
  const input = h('input', { class: 'gl-input', type: 'text', id, placeholder: o.placeholder || '', title: o.title, dataset: o.dataset, attrs: { autocomplete: 'off', spellcheck: 'false' } });
  if (o.value !== undefined) input.value = String(o.value);
  input.addEventListener('change', () => {
    if (typeof o.onChange === 'function') o.onChange(input.value);
  });
  const el = h('div', { class: `gl-field${o.compact ? ' gl-field--compact' : ''}` },
    o.label ? h('label', { class: 'gl-field__label', htmlFor: id, text: o.label }) : null, input);
  if (!o.label && o.title) input.setAttribute('aria-label', o.title);
  return {
    el,
    input,
    set(v) {
      if (document.activeElement !== input && input.value !== String(v)) input.value = String(v);
    },
  };
}

/**
 * segmented({ label, options: [{ value, label, icon?, title? }], value, onChange(value) }) -> { el, set(value) }
 * A radio group rendered as joined buttons (arrow keys move between options).
 */
export function segmented(opts) {
  const o = opts || {};
  let value = o.value;
  const btns = [];
  const group = h('div', { class: `gl-seg${o.class ? ` ${o.class}` : ''}`, attrs: { role: 'radiogroup', 'aria-label': o.label } });
  const paint = () => {
    for (let i = 0; i < btns.length; i++) {
      const on = String(btns[i].value) === String(value);
      btns[i].el.setAttribute('aria-checked', on ? 'true' : 'false');
      btns[i].el.classList.toggle('is-active', on);
      btns[i].el.tabIndex = on || (value === undefined && i === 0) ? 0 : -1;
    }
  };
  (o.options || []).forEach((op, i) => {
    const el = h('button', { class: 'gl-seg__btn', type: 'button', title: op.title, dataset: op.dataset, attrs: { role: 'radio' } },
      op.icon ? icon(op.icon, 16) : null, op.label !== undefined ? h('span', { text: op.label }) : null);
    if (op.label === undefined && op.title) el.setAttribute('aria-label', op.title);
    el.addEventListener('click', () => {
      if (typeof o.onChange === 'function') o.onChange(op.value);
    });
    el.addEventListener('keydown', (ev) => {
      const d = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      ev.preventDefault();
      const n = btns[(i + d + btns.length) % btns.length];
      n.el.focus();
      if (typeof o.onChange === 'function') o.onChange(n.value);
    });
    btns.push({ el, value: op.value });
    group.appendChild(el);
  });
  paint();
  return {
    el: group,
    set(v) {
      value = v;
      paint();
    },
  };
}

/**
 * tabs({ items: [{ id, label, icon? }], value, onChange(id), label }) -> { el, set(id), setItems(items, id) }
 * A tab strip (role="tablist"); the caller shows / hides the matching content.
 */
/** Scroll a sideways-scrolling tab strip so its current tab is fully in view (no-op when the strip does not scroll). */
export function revealActiveTab(strip) {
  if (!strip || strip.scrollWidth <= strip.clientWidth + 1) return;
  const on = strip.querySelector('.gl-tab.is-active');
  if (!on) return;
  const sr = strip.getBoundingClientRect();
  const r = on.getBoundingClientRect();
  if (r.left < sr.left) strip.scrollLeft -= sr.left - r.left + 8;
  else if (r.right > sr.right) strip.scrollLeft += r.right - sr.right + 8;
}

export function tabs(opts) {
  const o = opts || {};
  let value = o.value;
  let btns = [];
  const el = h('div', { class: `gl-tabs${o.class ? ` ${o.class}` : ''}`, attrs: { role: 'tablist', 'aria-label': o.label } });
  const paint = () => {
    for (let i = 0; i < btns.length; i++) {
      const on = btns[i].id === value;
      btns[i].el.setAttribute('aria-selected', on ? 'true' : 'false');
      btns[i].el.classList.toggle('is-active', on);
      btns[i].el.tabIndex = on ? 0 : -1;
    }
  };
  const build = (items) => {
    clear(el);
    btns = [];
    (items || []).forEach((it, i) => {
      const b = h('button', { class: 'gl-tab', type: 'button', dataset: { tab: it.id }, attrs: { role: 'tab' } },
        it.icon ? icon(it.icon, 15) : null, h('span', { text: it.label }));
      b.addEventListener('click', () => {
        if (typeof o.onChange === 'function') o.onChange(it.id);
      });
      b.addEventListener('keydown', (ev) => {
        const d = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        ev.preventDefault();
        const n = btns[(i + d + btns.length) % btns.length];
        n.el.focus();
        if (typeof o.onChange === 'function') o.onChange(n.id);
      });
      btns.push({ id: it.id, el: b });
      el.appendChild(b);
    });
    paint();
  };
  build(o.items);
  return {
    el,
    set(id) {
      value = id;
      paint();
    },
    setItems(items, id) {
      if (id !== undefined) value = id;
      build(items);
    },
  };
}

/**
 * section({ title, open (default true), badge, onToggle(open) }, ...children) -> { el, body, setOpen, setBadge, setTitle }
 * A collapsible group with a real <button> header (aria-expanded).
 */
export function section(opts, ...children) {
  const o = opts || {};
  let open = o.open !== false;
  const bodyId = nextId('sec');
  const badge = h('span', { class: 'gl-section__badge', text: o.badge || '' });
  const titleEl = h('span', { class: 'gl-section__title', text: o.title || '' });
  const head = h('button', { class: 'gl-section__head', type: 'button', attrs: { 'aria-expanded': open ? 'true' : 'false', 'aria-controls': bodyId } },
    icon('chevronDown', 14), titleEl, badge);
  const body = h('div', { class: 'gl-section__body', id: bodyId }, ...children);
  const el = h('section', { class: `gl-section${open ? '' : ' is-collapsed'}${o.class ? ` ${o.class}` : ''}` }, head, body);
  const setOpen = (v) => {
    open = !!v;
    el.classList.toggle('is-collapsed', !open);
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    body.hidden = !open;
  };
  setOpen(open);
  head.addEventListener('click', () => {
    setOpen(!open);
    if (typeof o.onToggle === 'function') o.onToggle(open);
  });
  return {
    el,
    body,
    setOpen,
    setBadge(text) {
      setText(badge, text);
    },
    setTitle(text) {
      setText(titleEl, text);
    },
  };
}

/**
 * table({ columns: [{ key, label, align: 'left' | 'right' | 'center', width, format(value, row) -> string | Node }],
 *         rows, rowKey(row), onRowClick(row), dense, caption }) -> { el, setRows(rows), setActive(key) }
 * Rows are focusable (Enter / Space activates) when onRowClick is given.
 */
export function table(opts) {
  const o = opts || {};
  const cols = o.columns || [];
  const keyOf = typeof o.rowKey === 'function' ? o.rowKey : (r, i) => String(i);
  const tbody = h('tbody');
  const el = h('div', { class: `gl-table-wrap${o.class ? ` ${o.class}` : ''}` },
    h('table', { class: `gl-table${o.dense ? ' gl-table--dense' : ''}` },
      o.caption ? h('caption', { class: 'gl-sr', text: o.caption }) : null,
      h('thead', null, h('tr', null, cols.map((c) => h('th', { text: c.label || '', class: c.align ? `is-${c.align}` : '', style: c.width ? { width: c.width } : null, attrs: { scope: 'col' } })))),
      tbody));
  let active = null;
  let trs = [];
  const paintActive = () => {
    for (let i = 0; i < trs.length; i++) trs[i].el.classList.toggle('is-active', trs[i].key === active);
  };
  const setRows = (rows) => {
    clear(tbody);
    trs = [];
    (rows || []).forEach((row, i) => {
      const key = keyOf(row, i);
      const tr = h('tr', { dataset: { key } }, cols.map((c) => {
        const raw = row[c.key];
        const v = typeof c.format === 'function' ? c.format(raw, row) : raw;
        return h('td', { class: c.align ? `is-${c.align}` : '' }, v === null || v === undefined ? '' : v);
      }));
      if (typeof o.onRowClick === 'function') {
        tr.tabIndex = 0;
        tr.classList.add('is-clickable');
        tr.addEventListener('click', () => o.onRowClick(row));
        tr.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            o.onRowClick(row);
          }
        });
      }
      trs.push({ key, el: tr });
      tbody.appendChild(tr);
    });
    paintActive();
  };
  setRows(o.rows);
  return {
    el,
    setRows,
    setActive(key) {
      active = key === null || key === undefined ? null : String(key);
      paintActive();
    },
  };
}

/** progress({ label, value (0..1) }) -> { el, set(value, label?) } */
export function progress(opts) {
  const o = opts || {};
  const bar = h('div', { class: 'gl-progress__bar' });
  const label = h('div', { class: 'gl-progress__label', text: o.label || '' });
  const track = h('div', { class: 'gl-progress__track', attrs: { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': o.label || 'Progress' } }, bar);
  const el = h('div', { class: 'gl-progress' }, track, label);
  const set = (v, text) => {
    const k = Math.max(0, Math.min(1, Number(v) || 0));
    bar.style.width = `${(k * 100).toFixed(1)}%`;
    track.setAttribute('aria-valuenow', String(Math.round(k * 100)));
    if (text !== undefined) setText(label, text);
  };
  set(o.value || 0);
  return { el, set };
}

/** emptyState('Nothing here yet', 'Run the play to see...') -> element */
export function emptyState(title, hint) {
  return h('div', { class: 'gl-empty' }, h('div', { class: 'gl-empty__title', text: title }), hint ? h('div', { class: 'gl-empty__hint', text: hint }) : null);
}

// ---------------------------------------------------------------------------------------------------------------
// Transient surfaces: toast, modal, menu
// ---------------------------------------------------------------------------------------------------------------

// Android Back (and the browser's back button): an open sheet, menu or dialog closes instead of the app being left.
// Every transient surface registers its close function here while it is open. ONE history entry (the "guard") is
// kept above the page while anything is open; Back pops it, and the top surface is closed. The guard is never removed
// by calling history.back() from code - that call is asynchronous and races with the next pushState, which can walk
// the page out of its own history - so after everything was closed by hand one Back press is absorbed by the stale
// guard and does nothing.
const backStack = [];
let backArmed = false;
let backBound = false;
function armBack() {
  if (backArmed) return;
  try {
    window.history.pushState({ glBack: true }, '');
    backArmed = true;
  } catch (err) {
    backArmed = false;
  }
}
function bindBack() {
  if (backBound) return true;
  if (typeof window === 'undefined' || !window.history || typeof window.history.pushState !== 'function') return false;
  window.addEventListener('popstate', () => {
    backArmed = false;
    const top = backStack.pop();
    if (top) {
      top.released = true;
      try { top.close(); } catch (err) { /* a broken close must not break navigation */ }
    }
    if (backStack.length > 0) armBack();
  });
  backBound = true;
  return true;
}

/**
 * holdBack(closeFn) -> release(). Call when a transient surface opens; call release() when it closes for any other
 * reason. While held, the system Back gesture calls closeFn instead of leaving the page. Works from file://.
 */
export function holdBack(closeFn) {
  if (!bindBack()) return () => {};
  const entry = { close: closeFn, released: false };
  backStack.push(entry);
  armBack();
  return () => {
    if (entry.released) return;
    entry.released = true;
    const i = backStack.indexOf(entry);
    if (i >= 0) backStack.splice(i, 1);
  };
}

/** True on the phone layout (layout.js mirrors it on <html class="gl-mobile">): dialogs and menus size for touch. */
export function isTouchLayout() {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('gl-mobile');
}

function layer(id, cls) {
  let el = document.getElementById(id);
  if (!el) {
    el = h('div', { id, class: cls });
    (document.getElementById('app') || document.body).appendChild(el);
  }
  return el;
}

/** Most toasts shown at the same time. */
export const TOAST_MAX = 2;

/** toast('Saved', { kind: 'info' | 'good' | 'bad', ms: 2600 }) -> dismiss() */
export function toast(message, opts) {
  const o = opts || {};
  const host = layer('gl-toasts', 'gl-toasts');
  host.setAttribute('role', 'status');
  host.setAttribute('aria-live', 'polite');
  const el = h('div', { class: `gl-toast gl-toast--${o.kind || 'info'}`, text: message });
  // at most TOAST_MAX on screen: the oldest make room at once (four stacked toasts used to cover the controls)
  while (host.children.length >= TOAST_MAX) host.removeChild(host.firstChild);
  host.appendChild(el);
  let done = false;
  const dismiss = () => {
    if (done) return;
    done = true;
    el.classList.add('is-leaving');
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 180);
  };
  setTimeout(dismiss, o.ms || 2600);
  // (toasts never take taps: they sit over live controls, so they let every press through and leave on their own)
  return dismiss;
}

/**
 * modal({ title, body: Node | string, actions: [{ label, variant, value, autofocus }], onClose(value), wide })
 * -> { el, close(value) }. Escape and the backdrop close with value null; focus is trapped and restored.
 */
export function modal(opts) {
  const o = opts || {};
  const host = layer('gl-modals', 'gl-modals');
  const prevFocus = document.activeElement;
  const titleId = nextId('mt');
  let closed = false;
  const footer = h('div', { class: 'gl-modal__foot' });
  const dialog = h('div', { class: `gl-modal${o.wide ? ' gl-modal--wide' : ''}`, tabIndex: -1, attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId } },
    h('div', { class: 'gl-modal__head' }, h('h2', { id: titleId, class: 'gl-modal__title', text: o.title || '' })),
    h('div', { class: 'gl-modal__body' }, typeof o.body === 'string' ? h('p', { text: o.body }) : o.body || null),
    footer);
  const backdrop = h('div', { class: 'gl-modal-backdrop' }, dialog);
  let releaseBack = null;
  const close = (value) => {
    if (closed) return;
    closed = true;
    if (releaseBack) releaseBack();
    document.removeEventListener('keydown', onKey, true);
    if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
    if (typeof o.onClose === 'function') o.onClose(value === undefined ? null : value);
  };
  function onKey(ev) {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      close(null);
    } else if (ev.key === 'Tab') {
      const f = dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (f.length === 0) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (ev.shiftKey && document.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && document.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
    }
  }
  let focusEl = null;
  const acts = o.actions && o.actions.length ? o.actions : [{ label: 'Close', value: null }];
  acts.forEach((a) => {
    const b = button({ label: a.label, variant: a.variant || 'default', onClick: () => close(a.value) });
    if (a.autofocus) focusEl = b.el;
    footer.appendChild(b.el);
  });
  backdrop.addEventListener('pointerdown', (ev) => {
    if (ev.target === backdrop) close(null);
  });
  document.addEventListener('keydown', onKey, true);
  host.appendChild(backdrop);
  (focusEl || dialog).focus();
  releaseBack = holdBack(() => close(null));
  return { el: dialog, close };
}

/** confirm('Reset the play?', { title, okLabel, cancelLabel, danger }) -> Promise<boolean> */
export function confirm(message, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    modal({
      title: o.title || 'Are you sure?',
      body: message,
      actions: [
        { label: o.cancelLabel || 'Cancel', value: false },
        { label: o.okLabel || 'OK', value: true, variant: o.danger ? 'danger' : 'primary', autofocus: true },
      ],
      onClose: (v) => resolve(v === true),
    });
  });
}

/**
 * menu({ items: [{ label, icon?, checked?, disabled?, danger?, onSelect() } | 'separator'], anchor: Element | { x, y },
 *        label, onClose }) -> { el, close() }
 * A small popup menu (role="menu"): arrow keys move, Enter selects, Escape / outside press closes.
 */
export function menu(opts) {
  const o = opts || {};
  const host = layer('gl-menus', 'gl-menus');
  const prevFocus = document.activeElement;
  let closed = false;
  const el = h('div', { class: 'gl-menu', attrs: { role: 'menu', 'aria-label': o.label || 'Menu' } });
  const btns = [];
  let releaseBack = null;
  const close = () => {
    if (closed) return;
    closed = true;
    if (releaseBack) releaseBack();
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    if (el.parentNode) el.parentNode.removeChild(el);
    if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) prevFocus.focus();
    if (typeof o.onClose === 'function') o.onClose();
  };
  function onDown(ev) {
    if (!el.contains(ev.target)) close();
  }
  function onKey(ev) {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      ev.preventDefault();
      close();
      return;
    }
    const d = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (!d || btns.length === 0) return;
    ev.preventDefault();
    const i = btns.indexOf(document.activeElement);
    btns[(i + d + btns.length) % btns.length].focus();
  }
  (o.items || []).forEach((it) => {
    if (it === 'separator' || !it) {
      el.appendChild(h('div', { class: 'gl-menu__sep', attrs: { role: 'separator' } }));
      return;
    }
    const b = h('button', {
      class: `gl-menu__item${it.danger ? ' is-danger' : ''}${it.checked ? ' is-checked' : ''}`, type: 'button', disabled: !!it.disabled, dataset: it.dataset,
      attrs: { role: it.checked === undefined ? 'menuitem' : 'menuitemcheckbox', 'aria-checked': it.checked === undefined ? null : it.checked ? 'true' : 'false' },
    }, it.icon ? icon(it.icon, 16) : h('span', { class: 'gl-menu__gap' }), h('span', { class: 'gl-menu__label', text: it.label }),
    it.checked ? icon('check', 14) : null, it.hint ? h('span', { class: 'gl-menu__hint', text: it.hint }) : null);
    b.addEventListener('click', () => {
      close();
      if (typeof it.onSelect === 'function') it.onSelect();
    });
    btns.push(b);
    el.appendChild(b);
  });
  host.appendChild(el);
  // Position: below-left of an anchor element, or at a point; always kept inside the viewport.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const r = el.getBoundingClientRect();
  let x;
  let y;
  if (o.anchor && typeof o.anchor.getBoundingClientRect === 'function') {
    const a = o.anchor.getBoundingClientRect();
    x = a.right - r.width;
    y = a.bottom + 4;
    if (y + r.height > vh - 8) y = a.top - r.height - 4;
  } else {
    x = o.anchor ? o.anchor.x : 0;
    y = o.anchor ? o.anchor.y : 0;
  }
  el.style.left = `${Math.max(8, Math.min(x, vw - r.width - 8))}px`;
  el.style.top = `${Math.max(8, Math.min(y, vh - r.height - 8))}px`;
  setTimeout(() => {
    if (closed) return;
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  if (btns.length) btns[0].focus();
  releaseBack = holdBack(close);
  return { el, close };
}

/** ctx.w for panels: every widget under one object. */
export const widgets = Object.freeze({
  h, clear, setText, button, iconButton, chip, field, toggle, select, slider, stepper, numberInput, textInput, segmented, tabs, section,
  table, progress, emptyState, toast, modal, confirm, menu, holdBack, isTouchLayout,
});
