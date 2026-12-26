// GRIDIRON LAB - shared chart helpers for the Phase 3 panels (docs/UI_GUIDE.md section 9.5).
//
// Three canvas charts, all dark-theme, device-pixel-ratio aware, resize-safe (ResizeObserver) and with a tooltip that
// works on mouse hover, on touch tap / drag and from the keyboard (focus the chart, arrow keys):
//
//   lineChart(opts)  -> { el, canvas, set(data), redraw(), destroy() }       values over a continuous x (time, yards)
//   barChart(opts)   -> { el, canvas, set(data), redraw(), destroy() }       values per category (grouped / stacked)
//   heatGrid(opts)   -> { el, canvas, set(data), select(row, col), redraw(), destroy() }   rows x columns matrix
//
// Append `chart.el` (a <div class="gl-chart">) to your panel and call `chart.set(data)` whenever the numbers change;
// call `chart.destroy()` from your panel's destroy(). A chart only DISPLAYS numbers you computed from recordings,
// results or batch rows - it never produces or smooths data. Give `set(null)` / empty data to show the empty text.
//
// The pure math underneath is exported and unit-tested without a DOM (tests/ui/charts.test.js):
//   niceNum, niceTicks, linearScale, bandScale, extent, formatTick, nearestIndex, truncateToWidth, mixHex,
//   sequentialColor, divergingColor, inkOn, chartColor, CHART_COLORS, plotMargins.
//
// Colour rules (so every panel reads the same):
//   * CHART_COLORS are 8 categorical colours in a FIXED order, checked for colour-blind separation on the dark
//     surface. Series i gets chartColor(i); past 8 everything is the neutral "other" grey - never invent a 9th hue.
//     Colour follows the entity: give a series an explicit `color` if filtering could change its index.
//   * Magnitude -> sequentialColor(t) (one blue hue, dark = low). Signed values -> divergingColor(t) (blue below,
//     neutral grey at the centre, red above). Good / bad outcome tones stay reserved for outcomes (--gl-good, --gl-bad).
//   * Text is always drawn in the text tokens, never in a series colour.

import { h } from './widgets.js';

// ---------------------------------------------------------------------------------------------------------------
// Pure math
// ---------------------------------------------------------------------------------------------------------------

/** Categorical series colours, fixed order (blue, orange, aqua, yellow, magenta, green, violet, red). */
export const CHART_COLORS = Object.freeze(['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263']);
/** Colour of every series past the eighth ("other"). */
export const CHART_OTHER_COLOR = '#7b8794';

/** Colour of series `i` (0-based). Never cycles: i >= 8 is the neutral "other" grey. */
export function chartColor(i) {
  return i >= 0 && i < CHART_COLORS.length ? CHART_COLORS[i] : CHART_OTHER_COLOR;
}

/** A "nice" number (1, 2, 5 x 10^k) near `range`; `round` picks the nearest instead of the next one up. */
export function niceNum(range, round) {
  if (!(range > 0) || !Number.isFinite(range)) return 1;
  const exp = Math.floor(Math.log10(range));
  const f = range / Math.pow(10, exp);
  let nf;
  if (round) nf = f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10;
  else nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nf * Math.pow(10, exp);
}

function cleanFloat(v, step) {
  const digits = Math.max(0, -Math.floor(Math.log10(step)) + 2);
  return digits > 15 ? v : Number(v.toFixed(digits));
}

/**
 * Axis ticks for the data range [min, max] with about `count` intervals (default 5).
 * -> { min, max, step, ticks }   min / max are the range rounded OUT to whole steps (the axis domain);
 * ticks are the multiples of step from min to max. A flat or invalid range is widened so there are always >= 2 ticks.
 * opts.integer: never use a step below 1 (counts).
 */
export function niceTicks(min, max, count, opts) {
  let lo = Number.isFinite(min) ? min : 0;
  let hi = Number.isFinite(max) ? max : lo + 1;
  if (lo > hi) { const t = lo; lo = hi; hi = t; }
  if (lo === hi) {
    if (lo === 0) hi = 1;
    else if (lo > 0) { lo = 0; } // a single positive value reads best against zero
    else { hi = 0; }
  }
  const n = Math.max(1, Math.floor(count > 0 ? count : 5));
  let step = niceNum(niceNum(hi - lo, false) / n, true);
  if (opts && opts.integer && step < 1) step = 1;
  const nmin = cleanFloat(Math.floor(lo / step + 1e-9) * step, step);
  const nmax = cleanFloat(Math.ceil(hi / step - 1e-9) * step, step);
  const ticks = [];
  const steps = Math.round((nmax - nmin) / step);
  for (let i = 0; i <= steps; i++) ticks.push(cleanFloat(nmin + i * step, step));
  return { min: nmin, max: nmax, step, ticks };
}

/** Ticks INSIDE [min, max] (the domain is kept exactly; used for an x axis that must not grow). */
export function ticksWithin(min, max, count) {
  const t = niceTicks(min, max, count);
  const out = [];
  for (let i = 0; i < t.ticks.length; i++) if (t.ticks[i] >= min - 1e-9 && t.ticks[i] <= max + 1e-9) out.push(t.ticks[i]);
  return { step: t.step, ticks: out };
}

/**
 * Linear map of a data domain onto a pixel range. scale(v) -> px, scale.invert(px) -> v.
 * A zero-width domain maps everything to the middle of the range. opts.clamp limits the output to the range.
 */
export function linearScale(d0, d1, r0, r1, opts) {
  const span = d1 - d0;
  const clamp = !!(opts && opts.clamp);
  const lo = Math.min(r0, r1);
  const hi = Math.max(r0, r1);
  const scale = (v) => {
    if (span === 0) return (r0 + r1) / 2;
    const px = r0 + ((v - d0) / span) * (r1 - r0);
    return clamp ? Math.min(hi, Math.max(lo, px)) : px;
  };
  scale.invert = (px) => (r1 === r0 ? d0 : d0 + ((px - r0) / (r1 - r0)) * span);
  scale.domain = [d0, d1];
  scale.range = [r0, r1];
  return scale;
}

/**
 * `count` equal bands across [r0, r1]. padding (0..0.9, default 0.2) is the share of each step left empty.
 * -> { step, bandwidth, start(i), center(i), index(px) }   index is -1 outside the range or when count is 0.
 */
export function bandScale(count, r0, r1, padding) {
  const n = Math.max(0, Math.floor(count));
  const pad = Math.min(0.9, Math.max(0, padding === undefined ? 0.2 : padding));
  const step = n > 0 ? (r1 - r0) / n : 0;
  const bandwidth = Math.abs(step) * (1 - pad);
  const start = (i) => r0 + step * i + (step * pad) / 2 - (step < 0 ? bandwidth : 0);
  return {
    count: n,
    step,
    bandwidth,
    start,
    center: (i) => r0 + step * (i + 0.5),
    index: (px) => {
      if (n === 0 || step === 0) return -1;
      const i = Math.floor((px - r0) / step);
      return i >= 0 && i < n ? i : -1;
    },
  };
}

/** [min, max] of the finite numbers in `values` (optionally through `accessor`), or null when there are none. */
export function extent(values, accessor) {
  let lo = Infinity;
  let hi = -Infinity;
  const list = values || [];
  for (let i = 0; i < list.length; i++) {
    const v = accessor ? accessor(list[i], i) : list[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : null;
}

/** A tick label with just enough decimals for `step` (0.25 -> two decimals, 5 -> none). Uses a real minus sign. */
export function formatTick(v, step) {
  if (!Number.isFinite(v)) return '';
  const s = Math.abs(step) > 0 && Number.isFinite(step) ? Math.abs(step) : 1;
  let digits = 0; // the fewest decimals that write `step` exactly (0.25 -> 2, 0.1 -> 1, 5 -> 0), at most 6
  while (digits < 6 && Math.abs(s * Math.pow(10, digits) - Math.round(s * Math.pow(10, digits))) > 1e-6) digits++;
  let text = Math.abs(v).toFixed(digits);
  if (Number(text) === 0) return digits > 0 ? (0).toFixed(digits) : '0';
  if (Math.abs(v) >= 10000) text = Math.round(Math.abs(v)).toLocaleString('en-US');
  return (v < 0 ? '\u2212' : '') + text;
}

/** Index of the entry of the ascending array `xs` nearest to `x` (-1 for an empty array). */
export function nearestIndex(xs, x) {
  const n = xs ? xs.length : 0;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid; else hi = mid;
  }
  return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
}

/** Shorten `text` with an ellipsis until measure(text) <= maxWidth. `measure` is e.g. (s) => ctx.measureText(s).width. */
export function truncateToWidth(text, maxWidth, measure) {
  const s = String(text === null || text === undefined ? '' : text);
  if (maxWidth <= 0) return '';
  if (measure(s) <= maxWidth) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(`${s.slice(0, mid)}\u2026`) <= maxWidth) lo = mid; else hi = mid - 1;
  }
  return lo > 0 ? `${s.slice(0, lo).replace(/\s+$/, '')}\u2026` : '';
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return [0, 0, 0];
  let s = m[1];
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  const n = parseInt(s, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Mix two hex colours: t = 0 gives a, t = 1 gives b (t is clamped). */
export function mixHex(a, b, t) {
  const k = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  const p = hexToRgb(a);
  const q = hexToRgb(b);
  return rgbToHex(p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k);
}

function rampColor(stops, t) {
  const k = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(k));
  return mixHex(stops[i], stops[i + 1], k - i);
}

const SEQ_STOPS = Object.freeze(['#16283d', '#0f4a96', '#1b64be', '#338ced', '#84b9f3', '#cce3fd']);
const DIV_STOPS = Object.freeze(['#84b9f3', '#338ced', '#1c4a7e', '#303841', '#8a3a3f', '#eb6263', '#f6a3a3']);

/** Sequential colour for a magnitude t in 0..1: one blue hue, near the panel colour at 0, light at 1. */
export function sequentialColor(t) {
  return rampColor(SEQ_STOPS, t);
}

/** Diverging colour for t in 0..1: blue at 0, neutral grey at 0.5, red at 1. */
export function divergingColor(t) {
  return rampColor(DIV_STOPS, t);
}

/** Readable text colour (dark or light ink) on top of the fill `hex`. */
export function inkOn(hex) {
  const c = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return lum > 0.3 ? '#0b0f14' : '#e6edf3';
}

/**
 * Plot rectangle inside a width x height canvas.
 * opts = { yTickWidth (widest value label, px), xLabel: bool, yLabel: bool, topLabels: bool }
 * -> { left, right, top, bottom, width, height }   (left/top = offsets of the plot, width/height = its size, >= 10)
 */
export function plotMargins(width, height, opts) {
  const o = opts || {};
  const left = Math.ceil((o.yTickWidth || 0) + 10 + (o.yLabel ? 16 : 0));
  const right = 12;
  const top = o.topLabels ? 22 : 10;
  const bottom = 22 + (o.xLabel ? 16 : 0);
  return { left, right, top, bottom, width: Math.max(10, width - left - right), height: Math.max(10, height - top - bottom) };
}

// ---------------------------------------------------------------------------------------------------------------
// DOM plumbing shared by the three charts
// ---------------------------------------------------------------------------------------------------------------

const THEME_FALLBACK = Object.freeze({
  surface: '#10161d', surface2: '#161e27', border: '#232d39', borderStrong: '#33414f', fg: '#e6edf3', fg2: '#b4c0cc',
  muted: '#8494a4', faint: '#5d6b79', accent: '#35d0ba',
  font: 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif',
});
const THEME_VARS = Object.freeze({
  surface: '--gl-surface', surface2: '--gl-surface-2', border: '--gl-border', borderStrong: '--gl-border-strong',
  fg: '--gl-fg', fg2: '--gl-fg-2', muted: '--gl-muted', faint: '--gl-faint', accent: '--gl-accent', font: '--gl-font',
});

function readTheme(el) {
  const out = { ...THEME_FALLBACK };
  if (typeof getComputedStyle !== 'function' || !el || !el.isConnected) return out;
  const cs = getComputedStyle(el);
  for (const key of Object.keys(THEME_VARS)) {
    const v = cs.getPropertyValue(THEME_VARS[key]).trim();
    if (v) out[key] = v;
  }
  return out;
}

function roundedBar(ctx, x, y, w, hgt, r, end) {
  // `end` = the DATA end that gets the rounded corners: 'top' | 'bottom' | 'left' | 'right'. The baseline end stays square.
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(hgt) / 2));
  const tl = end === 'top' || end === 'left' ? rr : 0;
  const tr = end === 'top' || end === 'right' ? rr : 0;
  const br = end === 'bottom' || end === 'right' ? rr : 0;
  const bl = end === 'bottom' || end === 'left' ? rr : 0;
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.arcTo(x + w, y, x + w, y + tr, tr);
  ctx.lineTo(x + w, y + hgt - br);
  ctx.arcTo(x + w, y + hgt, x + w - br, y + hgt, br);
  ctx.lineTo(x + bl, y + hgt);
  ctx.arcTo(x, y + hgt, x, y + hgt - bl, bl);
  ctx.lineTo(x, y + tl);
  ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}

/**
 * Wrapper + canvas + legend + tooltip + empty text, sized to the wrapper width and redrawn on resize.
 * impl = { draw(g), hit(x, y) -> key | null, tip(key) -> { title, rows: [{ color?, label, value }] , x, y } | null,
 *          keys() -> [key] (keyboard order), height(width) -> css px }
 * g = { ctx, width, height, theme, active (the hovered / tapped key or null) }
 */
function createChartBase(opts, impl) {
  const o = opts || {};
  const titleEl = o.title ? h('div', { class: 'gl-chart__title', text: o.title }) : null;
  const legendEl = h('ul', { class: 'gl-chart__legend', hidden: true });
  const canvas = h('canvas', { class: 'gl-chart__canvas', tabIndex: 0, attrs: { role: 'img', 'aria-label': o.ariaLabel || o.title || 'Chart' } });
  if (o.gl) canvas.dataset.gl = o.gl;
  const tipEl = h('div', { class: 'gl-chart__tip', hidden: true, attrs: { role: 'status' } });
  const emptyEl = h('div', { class: 'gl-chart__empty', hidden: true, text: o.emptyText || 'No data yet.' });
  const plot = h('div', { class: 'gl-chart__plot', style: { position: 'relative' } }, canvas, emptyEl, tipEl);
  const el = h('div', { class: `gl-chart${o.class ? ` ${o.class}` : ''}` }, titleEl, legendEl, plot);

  let width = 0;
  let height = 0;
  let active = null;
  let frame = 0;
  let destroyed = false;
  let theme = null;
  let empty = true;
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
  const caf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout;

  function paint() {
    frame = 0;
    if (destroyed) return;
    const cssW = Math.floor(plot.clientWidth);
    if (cssW <= 0) return; // not laid out yet (hidden tab): the ResizeObserver calls again when it is
    theme = readTheme(el);
    const cssH = Math.max(40, Math.round(impl.height(cssW)));
    const dpr = Math.min(3, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    if (cssW !== width || cssH !== height || canvas.width !== Math.round(cssW * dpr)) {
      width = cssW;
      height = cssH;
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      canvas.style.height = `${cssH}px`;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    emptyEl.hidden = !empty;
    if (empty) {
      hideTip();
      return;
    }
    // (12 px on the phone layout - html.gl-mobile - where 11 px canvas text was under the readable minimum)
    ctx.font = `${typeof document !== 'undefined' && document.documentElement.classList.contains('gl-mobile') ? 12 : 11}px ${theme.font}`;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    impl.draw({ ctx, width, height, theme, active });
    if (active !== null) showTip(active);
  }

  function redraw() {
    if (!frame && !destroyed) frame = raf(paint);
  }

  function hideTip() {
    tipEl.hidden = true;
  }

  function showTip(key) {
    const tip = impl.tip(key);
    if (!tip) { hideTip(); return; }
    tipEl.textContent = '';
    if (tip.title) tipEl.appendChild(h('span', { class: 'gl-chart__tip-title', text: tip.title }));
    for (const row of tip.rows || []) {
      tipEl.appendChild(h('span', { class: 'gl-chart__tip-row' },
        row.color ? h('span', { class: 'gl-chart__swatch', style: { background: row.color } }) : null,
        h('span', { text: row.label }),
        h('b', { text: row.value })));
    }
    tipEl.hidden = false;
    const tw = tipEl.offsetWidth;
    const th = tipEl.offsetHeight;
    let x = tip.x - tw / 2;
    x = Math.max(2, Math.min(width - tw - 2, x));
    let y = tip.y - th - 10;
    if (y < 0) y = Math.min(Math.max(0, height - th), tip.y + 14);
    tipEl.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function setActive(key) {
    if (key === active) return;
    active = key;
    if (key === null) hideTip();
    redraw();
    if (typeof o.onHover === 'function') o.onHover(key === null ? null : impl.describe ? impl.describe(key) : key);
  }

  function localPoint(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  const onMove = (ev) => {
    if (empty) return;
    const p = localPoint(ev);
    setActive(impl.hit(p.x, p.y));
  };
  const onLeave = (ev) => {
    if (ev.pointerType === 'mouse') setActive(null);
  };
  const onClick = (ev) => {
    if (empty) return;
    const p = localPoint(ev);
    const key = impl.hit(p.x, p.y);
    setActive(key);
    if (key !== null && typeof impl.select === 'function') impl.select(key);
  };
  const onDocDown = (ev) => {
    if (active !== null && !el.contains(ev.target)) setActive(null);
  };
  const onKey = (ev) => {
    if (empty) return;
    const keys = impl.keys();
    if (!keys.length) return;
    let i = keys.indexOf(active);
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') i = i < 0 ? 0 : Math.min(keys.length - 1, i + 1);
    else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') i = i < 0 ? keys.length - 1 : Math.max(0, i - 1);
    else if (ev.key === 'Home') i = 0;
    else if (ev.key === 'End') i = keys.length - 1;
    else if (ev.key === 'Escape') { setActive(null); return; }
    else if ((ev.key === 'Enter' || ev.key === ' ') && active !== null && typeof impl.select === 'function') { impl.select(active); ev.preventDefault(); return; }
    else return;
    ev.preventDefault();
    setActive(keys[i]);
  };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerdown', onMove);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('click', onClick);
  canvas.addEventListener('keydown', onKey);
  canvas.addEventListener('blur', () => setActive(null));
  if (typeof document !== 'undefined') document.addEventListener('pointerdown', onDocDown, true);

  let observer = null;
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(redraw);
    observer.observe(plot);
  } else if (typeof window !== 'undefined') {
    window.addEventListener('resize', redraw);
  }

  return {
    el,
    canvas,
    redraw,
    /** [{ name, color }] -> the HTML legend above the plot (hidden for fewer than two entries). */
    setLegend(items) {
      legendEl.textContent = '';
      const list = items || [];
      legendEl.hidden = list.length < 2;
      for (const it of list) {
        legendEl.appendChild(h('li', null, h('span', { class: 'gl-chart__swatch', style: { background: it.color } }), h('span', { text: it.name })));
      }
    },
    setEmpty(isEmpty, text) {
      empty = !!isEmpty;
      if (text) emptyEl.textContent = text;
      active = null;
      redraw();
    },
    setLabel(text) {
      if (text) canvas.setAttribute('aria-label', text);
    },
    getActive: () => active,
    setActive,
    destroy() {
      destroyed = true;
      if (frame) caf(frame);
      if (observer) observer.disconnect();
      else if (typeof window !== 'undefined') window.removeEventListener('resize', redraw);
      if (typeof document !== 'undefined') document.removeEventListener('pointerdown', onDocDown, true);
      if (el.parentNode) el.parentNode.removeChild(el);
    },
  };
}

function drawValueAxis(g, m, ticks, scale, fmtValue, horizontal) {
  const { ctx, theme } = g;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.muted;
  for (let i = 0; i < ticks.ticks.length; i++) {
    const v = ticks.ticks[i];
    const p = Math.round(scale(v)) + 0.5;
    ctx.strokeStyle = v === 0 ? theme.borderStrong : theme.border;
    ctx.beginPath();
    if (horizontal) { ctx.moveTo(p, m.top); ctx.lineTo(p, m.top + m.height); } else { ctx.moveTo(m.left, p); ctx.lineTo(m.left + m.width, p); }
    ctx.stroke();
    if (horizontal) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(fmtValue(v, ticks.step), p, m.top + m.height + 6);
    } else {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(fmtValue(v, ticks.step), m.left - 6, p);
    }
  }
}

function drawAxisTitles(g, m, xLabel, yLabel) {
  const { ctx, theme, height } = g;
  ctx.fillStyle = theme.muted;
  if (xLabel) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(xLabel, m.left + m.width / 2, height - 2);
  }
  if (yLabel) {
    ctx.save();
    ctx.translate(10, m.top + m.height / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();
  }
}

function widestLabel(ctx, labels) {
  let wMax = 0;
  for (let i = 0; i < labels.length; i++) wMax = Math.max(wMax, ctx.measureText(labels[i]).width);
  return wMax;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// ---------------------------------------------------------------------------------------------------------------
// Line chart
// ---------------------------------------------------------------------------------------------------------------

/**
 * lineChart({ title?, height? (css px, default 180), xLabel?, yLabel?, xFormat?(v, step), yFormat?(v, step),
 *             yMin?, yMax?, yZero? (include 0 on the y axis), xMin?, xMax?, emptyText?, ariaLabel?, gl? (data-gl of
 *             the canvas), onHover?({ x, index } | null) })
 * chart.set({ series: [{ name, color?, points: [{ x, y }] }],          y may be null = a gap in the line
 *             markers?: [{ x, label?, color? }],                       vertical reference lines (e.g. the throw)
 *             xLabel?, yLabel?, yMin?, yMax?, xMin?, xMax? })          per-data overrides of the options
 * Points must be in ascending x. The tooltip shows every series' value at the x nearest to the pointer.
 */
export function lineChart(opts) {
  const o = opts || {};
  let data = null;
  let series = [];
  let xs = [];       // sorted union of x values
  let geom = null;   // { m, sx, sy }
  const fx = (v, step) => (o.xFormat ? o.xFormat(v, step) : formatTick(v, step));
  const fy = (v, step) => (o.yFormat ? o.yFormat(v, step) : formatTick(v, step));
  const pick = (key) => (data && data[key] !== undefined ? data[key] : o[key]);

  function valueAt(s, x) {
    const pts = s.points;
    for (let i = 0; i < pts.length; i++) if (pts[i].x === x) return pts[i].y;
    return null;
  }

  const base = createChartBase(o, {
    height: () => o.height || 180,
    keys: () => xs.map((_, i) => i),
    describe: (i) => ({ index: i, x: xs[i] }),
    hit(px, py) {
      if (!geom || !xs.length) return null;
      const { m, sx } = geom;
      if (px < m.left - 12 || px > m.left + m.width + 12 || py < 0) return null;
      return nearestIndex(xs, sx.invert(px));
    },
    tip(i) {
      if (!geom || i === null || i < 0 || i >= xs.length) return null;
      const x = xs[i];
      const rows = [];
      let top = Infinity;
      for (const s of series) {
        const y = valueAt(s, x);
        if (!isNum(y)) continue;
        rows.push({ color: s.color, label: s.name, value: fy(y, geom.yStep / 10) });
        top = Math.min(top, geom.sy(y));
      }
      if (!rows.length) return null;
      const xl = pick('xLabel');
      return { title: `${xl ? `${xl}: ` : ''}${fx(x, geom.xStep / 10)}`, rows, x: geom.sx(x), y: top };
    },
    draw(g) {
      const { ctx, theme, width, height } = g;
      const xe = extent(xs);
      let ye = null;
      for (const s of series) {
        const e = extent(s.points, (p) => p.y);
        if (e) ye = ye ? [Math.min(ye[0], e[0]), Math.max(ye[1], e[1])] : e;
      }
      if (!xe || !ye) return;
      let y0 = isNum(pick('yMin')) ? pick('yMin') : ye[0];
      let y1 = isNum(pick('yMax')) ? pick('yMax') : ye[1];
      if (o.yZero) { y0 = Math.min(0, y0); y1 = Math.max(0, y1); }
      const yt = niceTicks(y0, y1, Math.max(2, Math.floor(height / 44)));
      if (isNum(pick('yMin'))) yt.min = pick('yMin');
      if (isNum(pick('yMax'))) yt.max = pick('yMax');
      yt.ticks = yt.ticks.filter((t) => t >= yt.min - 1e-9 && t <= yt.max + 1e-9);
      const x0 = isNum(pick('xMin')) ? pick('xMin') : xe[0];
      const x1 = isNum(pick('xMax')) ? pick('xMax') : xe[1];
      const yTickWidth = widestLabel(ctx, yt.ticks.map((t) => fy(t, yt.step)));
      const m = plotMargins(width, height, { yTickWidth, xLabel: !!pick('xLabel'), yLabel: !!pick('yLabel'), topLabels: !!(data.markers && data.markers.length) });
      const sx = linearScale(x0, x1 === x0 ? x0 + 1 : x1, m.left, m.left + m.width);
      const sy = linearScale(yt.min, yt.max, m.top + m.height, m.top);
      const xt = ticksWithin(sx.domain[0], sx.domain[1], Math.max(2, Math.floor(m.width / 64)));
      geom = { m, sx, sy, xStep: xt.step, yStep: yt.step };

      drawValueAxis(g, m, yt, sy, fy, false);
      ctx.fillStyle = theme.muted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const t of xt.ticks) ctx.fillText(fx(t, xt.step), sx(t), m.top + m.height + 6);
      drawAxisTitles(g, m, pick('xLabel'), pick('yLabel'));

      // reference lines
      for (const mk of data.markers || []) {
        if (!isNum(mk.x) || mk.x < sx.domain[0] || mk.x > sx.domain[1]) continue;
        const px = Math.round(sx(mk.x)) + 0.5;
        ctx.strokeStyle = mk.color || theme.faint;
        ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(px, m.top); ctx.lineTo(px, m.top + m.height); ctx.stroke();
        ctx.setLineDash([]);
        if (mk.label) {
          ctx.fillStyle = theme.fg2;
          ctx.textBaseline = 'bottom';
          const tw = ctx.measureText(mk.label).width;
          ctx.textAlign = 'center';
          ctx.fillText(mk.label, Math.max(m.left + tw / 2, Math.min(m.left + m.width - tw / 2, px)), m.top - 4);
        }
      }

      // crosshair under the lines
      const act = g.active;
      if (act !== null && act >= 0 && act < xs.length) {
        const px = Math.round(sx(xs[act])) + 0.5;
        ctx.strokeStyle = theme.borderStrong;
        ctx.beginPath(); ctx.moveTo(px, m.top); ctx.lineTo(px, m.top + m.height); ctx.stroke();
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(m.left - 4, m.top - 4, m.width + 8, m.height + 8);
      ctx.clip();
      for (const s of series) {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        let pen = false;
        let count = 0;
        for (const p of s.points) {
          if (!isNum(p.x) || !isNum(p.y)) { pen = false; continue; }
          const px = sx(p.x);
          const py = sy(p.y);
          if (pen) ctx.lineTo(px, py); else ctx.moveTo(px, py);
          pen = true;
          count++;
        }
        ctx.stroke();
        if (count <= 24) {
          ctx.fillStyle = s.color;
          for (const p of s.points) {
            if (!isNum(p.x) || !isNum(p.y)) continue;
            ctx.beginPath(); ctx.arc(sx(p.x), sy(p.y), 2.5, 0, Math.PI * 2); ctx.fill();
          }
        }
      }
      if (act !== null && act >= 0 && act < xs.length) {
        for (const s of series) {
          const y = valueAt(s, xs[act]);
          if (!isNum(y)) continue;
          ctx.fillStyle = s.color;
          ctx.strokeStyle = theme.surface;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(sx(xs[act]), sy(y), 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
      }
      ctx.restore();
    },
  });

  function set(next) {
    data = next && Array.isArray(next.series) ? next : null;
    series = [];
    const seen = new Set();
    if (data) {
      data.series.forEach((s, i) => {
        const points = Array.isArray(s.points) ? s.points : [];
        series.push({ name: s.name || `Series ${i + 1}`, color: s.color || chartColor(i), points });
        for (const p of points) if (p && isNum(p.x) && isNum(p.y)) seen.add(p.x);
      });
    }
    xs = [...seen].sort((a, b) => a - b);
    geom = null;
    base.setLegend(series.map((s) => ({ name: s.name, color: s.color })));
    base.setEmpty(xs.length === 0);
  }

  set(null);
  return { el: base.el, canvas: base.canvas, set, redraw: base.redraw, destroy: base.destroy };
}

// ---------------------------------------------------------------------------------------------------------------
// Bar chart
// ---------------------------------------------------------------------------------------------------------------

/**
 * barChart({ title?, height? (default 180; horizontal charts grow with the number of categories instead),
 *            horizontal? (bars grow to the right, category names on the left - best for long names on a phone),
 *            stacked?, valueLabel? (axis title of the value axis), categoryLabel?, format?(v, step),
 *            valueLabels? (print the value at the end of each bar; default: on for a single series),
 *            min?, max? (value-axis limits; 0 is always included), barHeight? (horizontal row height, default 26),
 *            emptyText?, ariaLabel?, gl?, onSelect?({ index, category }) (click / tap / Enter on a category) })
 * chart.set({ categories: ['Z', 'X', ...],
 *             series: [{ name, color?, values: [n, ...], colors?: [per-bar colour] }] })   values[i] null = no bar
 * Bars always start at zero. Negative values are drawn below / left of the zero line.
 */
export function barChart(opts) {
  const o = opts || {};
  let cats = [];
  let series = [];
  let geom = null;
  const f = (v, step) => (o.format ? o.format(v, step) : formatTick(v, step));
  const rowH = o.barHeight || 26;

  function totals(i) {
    let pos = 0;
    let neg = 0;
    for (const s of series) {
      const v = s.values[i];
      if (!isNum(v)) continue;
      if (v >= 0) pos += v; else neg += v;
    }
    return [neg, pos];
  }

  const base = createChartBase(o, {
    height: () => (o.horizontal ? Math.max(60, cats.length * rowH * (o.stacked ? 1 : Math.max(1, series.length * 0.7)) + 34 + (o.valueLabel ? 16 : 0)) : (o.height || 180)),
    keys: () => cats.map((_, i) => i),
    describe: (i) => ({ index: i, category: cats[i] }),
    select(i) {
      if (typeof o.onSelect === 'function') o.onSelect({ index: i, category: cats[i] });
    },
    hit(px, py) {
      if (!geom) return null;
      const i = geom.band.index(o.horizontal ? py : px);
      return i < 0 ? null : i;
    },
    tip(i) {
      if (!geom || i === null || i < 0 || i >= cats.length) return null;
      const rows = [];
      for (const s of series) {
        const v = s.values[i];
        if (isNum(v)) rows.push({ color: (s.colors && s.colors[i]) || s.color, label: s.name, value: f(v, geom.step / 10) });
      }
      if (!rows.length) return null;
      const c = geom.band.center(i);
      return o.horizontal ? { title: cats[i], rows, x: geom.m.left + geom.m.width / 2, y: c - geom.band.bandwidth / 2 }
        : { title: cats[i], rows, x: c, y: geom.top[i] };
    },
    draw(g) {
      const { ctx, theme, width, height } = g;
      const horizontal = !!o.horizontal;
      let lo = 0;
      let hi = 0;
      for (let i = 0; i < cats.length; i++) {
        if (o.stacked) { const t = totals(i); lo = Math.min(lo, t[0]); hi = Math.max(hi, t[1]); } else {
          for (const s of series) if (isNum(s.values[i])) { lo = Math.min(lo, s.values[i]); hi = Math.max(hi, s.values[i]); }
        }
      }
      if (isNum(o.min)) lo = Math.min(lo, o.min);
      if (isNum(o.max)) hi = Math.max(hi, o.max);
      const showValues = o.valueLabels !== undefined ? !!o.valueLabels : series.length === 1;
      let m;
      let ticks;
      let sv;
      let band;
      if (horizontal) {
        const labelW = Math.min(width * 0.38, widestLabel(ctx, cats) + 4);
        m = { left: Math.ceil(labelW + 8), top: 6, width: 0, height: 0 };
        m.width = Math.max(10, width - m.left - (showValues ? 44 : 14));
        m.height = Math.max(10, height - m.top - 22 - (o.valueLabel ? 16 : 0));
        ticks = niceTicks(lo, hi, Math.max(2, Math.floor(m.width / 56)));
        sv = linearScale(ticks.min, ticks.max, m.left, m.left + m.width);
        band = bandScale(cats.length, m.top, m.top + m.height, 0.28);
      } else {
        ticks = niceTicks(lo, hi, Math.max(2, Math.floor(height / 44)));
        const yTickWidth = widestLabel(ctx, ticks.ticks.map((t) => f(t, ticks.step)));
        m = plotMargins(width, height, { yTickWidth, xLabel: !!o.categoryLabel, yLabel: !!o.valueLabel, topLabels: showValues });
        sv = linearScale(ticks.min, ticks.max, m.top + m.height, m.top);
        band = bandScale(cats.length, m.left, m.left + m.width, 0.28);
      }
      const top = [];
      geom = { m, band, step: ticks.step, top };

      // highlight the active category
      if (g.active !== null && g.active >= 0 && g.active < cats.length) {
        ctx.fillStyle = theme.surface2;
        const s0 = band.center(g.active) - Math.abs(band.step) / 2;
        if (horizontal) ctx.fillRect(m.left, s0, m.width, Math.abs(band.step)); else ctx.fillRect(s0, m.top, Math.abs(band.step), m.height);
      }
      drawValueAxis(g, m, ticks, sv, f, horizontal);
      if (horizontal) drawAxisTitles(g, m, o.valueLabel, null); else drawAxisTitles(g, m, o.categoryLabel, o.valueLabel);

      const zero = sv(0);
      const groups = o.stacked ? 1 : Math.max(1, series.length);
      const gap = groups > 1 ? 2 : 0;
      const bw = Math.max(1, (band.bandwidth - gap * (groups - 1)) / groups);
      for (let i = 0; i < cats.length; i++) {
        let accPos = 0;
        let accNeg = 0;
        let dataEnd = zero;
        for (let k = 0; k < series.length; k++) {
          const s = series[k];
          const v = s.values[i];
          if (!isNum(v)) continue;
          const from = o.stacked ? (v >= 0 ? accPos : accNeg) : 0;
          const to = from + v;
          if (o.stacked) { if (v >= 0) accPos = to; else accNeg = to; }
          const a = sv(from);
          const b = sv(to);
          const off = band.start(i) + (o.stacked ? 0 : k * (bw + gap));
          ctx.fillStyle = (s.colors && s.colors[i]) || s.color;
          const isLast = !o.stacked || k === series.length - 1 || !series.slice(k + 1).some((n) => isNum(n.values[i]) && (n.values[i] >= 0) === (v >= 0));
          const r = isLast ? 4 : 0;
          if (horizontal) {
            const x = Math.min(a, b) + (o.stacked && from !== 0 ? 1 : 0);
            const wd = Math.max(v === 0 ? 0 : 1, Math.abs(b - a) - (o.stacked && from !== 0 ? 1 : 0));
            roundedBar(ctx, x, off, wd, bw, r, v >= 0 ? 'right' : 'left');
          } else {
            const y = Math.min(a, b);
            const hg = Math.max(v === 0 ? 0 : 1, Math.abs(b - a) - (o.stacked && from !== 0 ? 1 : 0));
            roundedBar(ctx, off, y, bw, hg, r, v >= 0 ? 'top' : 'bottom');
          }
          ctx.fill();
          if (horizontal) dataEnd = v >= 0 ? Math.max(dataEnd, b) : dataEnd; else dataEnd = Math.min(dataEnd, Math.min(a, b));
          if (showValues && !o.stacked) {
            ctx.fillStyle = theme.fg2;
            if (horizontal) {
              ctx.textAlign = v >= 0 ? 'left' : 'right';
              ctx.textBaseline = 'middle';
              ctx.fillText(f(v, ticks.step / 10), b + (v >= 0 ? 5 : -5), off + bw / 2);
            } else if (bw >= ctx.measureText(f(v, ticks.step / 10)).width - 6 || groups === 1) {
              ctx.textAlign = 'center';
              ctx.textBaseline = v >= 0 ? 'bottom' : 'top';
              ctx.fillText(f(v, ticks.step / 10), off + bw / 2, b + (v >= 0 ? -3 : 3));
            }
          }
        }
        top.push(dataEnd);
      }

      // category labels
      ctx.fillStyle = theme.fg2;
      const measure = (s) => ctx.measureText(s).width;
      if (horizontal) {
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < cats.length; i++) ctx.fillText(truncateToWidth(cats[i], m.left - 8, measure), m.left - 8, band.center(i));
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const every = Math.max(1, Math.ceil(26 / Math.max(1, Math.abs(band.step))));
        for (let i = 0; i < cats.length; i += every) {
          ctx.fillText(truncateToWidth(cats[i], Math.abs(band.step) * every - 4, measure), band.center(i), m.top + m.height + 6);
        }
      }
    },
  });

  function set(next) {
    cats = next && Array.isArray(next.categories) ? next.categories.map((c) => String(c)) : [];
    series = [];
    if (next && Array.isArray(next.series)) {
      next.series.forEach((s, i) => series.push({ name: s.name || `Series ${i + 1}`, color: s.color || chartColor(i), colors: s.colors || null, values: Array.isArray(s.values) ? s.values : [] }));
    }
    geom = null;
    let any = false;
    for (const s of series) for (let i = 0; i < cats.length; i++) if (isNum(s.values[i])) any = true;
    base.setLegend(series.map((s) => ({ name: s.name, color: s.color })));
    base.setEmpty(!any);
  }

  set(null);
  return { el: base.el, canvas: base.canvas, set, redraw: base.redraw, destroy: base.destroy };
}

// ---------------------------------------------------------------------------------------------------------------
// Heat grid
// ---------------------------------------------------------------------------------------------------------------

/**
 * heatGrid({ title?, cellHeight? (default 34 css px), scale?: 'sequential' (default) | 'diverging',
 *            min?, max?, center? (diverging mid-point, default 0), format?(v) -> text printed in the cell and tooltip,
 *            showValues? (default true), valueLabel? (what the number is, for the tooltip, e.g. 'Completion %'),
 *            emptyText?, ariaLabel?, gl?, onSelect?({ row, col, rowLabel, colLabel, value }) })
 * chart.set({ rows: ['Cover 1', ...], cols: ['Mesh', ...], values: [[n, ...], ...] })     values[r][c] null = empty cell
 * chart.select(row, col) marks a cell (pass -1, -1 to clear). The canvas height follows the number of rows.
 * Colour is never the only carrier: every cell prints its value when it fits, and the tooltip always has it.
 */
export function heatGrid(opts) {
  const o = opts || {};
  let rows = [];
  let cols = [];
  let values = [];
  let geom = null;
  let range = [0, 1];
  let selected = null;
  const cellH = o.cellHeight || 34;
  const f = (v) => (o.format ? o.format(v) : formatTick(v, Math.abs(range[1] - range[0]) / 100 || 1));
  const val = (r, c) => (values[r] && isNum(values[r][c]) ? values[r][c] : null);

  function colorOf(v) {
    if (o.scale === 'diverging') {
      const center = isNum(o.center) ? o.center : 0;
      const span = Math.max(Math.abs(range[1] - center), Math.abs(range[0] - center)) || 1;
      return divergingColor(0.5 + (v - center) / (2 * span));
    }
    const span = range[1] - range[0];
    return sequentialColor(span > 0 ? (v - range[0]) / span : 0.5);
  }

  const keyOf = (r, c) => r * cols.length + c;
  const base = createChartBase(o, {
    height: () => 24 + rows.length * cellH + 2,
    keys: () => { const out = []; for (let r = 0; r < rows.length; r++) for (let c = 0; c < cols.length; c++) out.push(keyOf(r, c)); return out; },
    describe: (k) => { const r = Math.floor(k / cols.length); const c = k % cols.length; return { row: r, col: c, rowLabel: rows[r], colLabel: cols[c], value: val(r, c) }; },
    select(k) {
      const r = Math.floor(k / cols.length);
      const c = k % cols.length;
      if (typeof o.onSelect === 'function') o.onSelect({ row: r, col: c, rowLabel: rows[r], colLabel: cols[c], value: val(r, c) });
    },
    hit(px, py) {
      if (!geom) return null;
      const c = geom.bx.index(px);
      const r = geom.by.index(py);
      return c < 0 || r < 0 ? null : keyOf(r, c);
    },
    tip(k) {
      if (!geom || k === null) return null;
      const r = Math.floor(k / cols.length);
      const c = k % cols.length;
      const v = val(r, c);
      return {
        title: `${rows[r]} \u00d7 ${cols[c]}`,
        rows: [{ color: v === null ? null : colorOf(v), label: o.valueLabel || 'Value', value: v === null ? 'no data' : f(v) }],
        x: geom.bx.center(c),
        y: geom.by.start(r),
      };
    },
    draw(g) {
      const { ctx, theme, width, height } = g;
      const measure = (s) => ctx.measureText(s).width;
      const left = Math.ceil(Math.min(width * 0.34, widestLabel(ctx, rows) + 10));
      const top = 22;
      const bx = bandScale(cols.length, left, width - 1, 0);
      const by = bandScale(rows.length, top, height - 2, 0);
      geom = { bx, by };
      ctx.fillStyle = theme.fg2;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'right';
      for (let r = 0; r < rows.length; r++) ctx.fillText(truncateToWidth(rows[r], left - 8, measure), left - 8, by.center(r));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      for (let c = 0; c < cols.length; c++) ctx.fillText(truncateToWidth(cols[c], bx.step - 4, measure), bx.center(c), top - 6);
      ctx.textBaseline = 'middle';
      for (let r = 0; r < rows.length; r++) {
        for (let c = 0; c < cols.length; c++) {
          const v = val(r, c);
          const x = bx.start(c) + 1;
          const y = by.start(r) + 1;
          const wd = Math.max(1, bx.step - 2);
          const hg = Math.max(1, by.step - 2);
          if (v === null) {
            ctx.strokeStyle = theme.border;
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, y + 0.5, wd - 1, hg - 1);
            continue;
          }
          const fill = colorOf(v);
          ctx.fillStyle = fill;
          roundedBar(ctx, x, y, wd, hg, 3, 'top');
          ctx.fill();
          if (o.showValues !== false) {
            const text = f(v);
            if (measure(text) <= wd - 4) {
              ctx.fillStyle = inkOn(fill);
              ctx.fillText(text, x + wd / 2, y + hg / 2 + 0.5);
            }
          }
        }
      }
      const ring = (k, color, lw) => {
        const r = Math.floor(k / cols.length);
        const c = k % cols.length;
        if (r < 0 || r >= rows.length || c < 0 || c >= cols.length) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.strokeRect(bx.start(c) + 1, by.start(r) + 1, bx.step - 2, by.step - 2);
      };
      if (selected !== null) ring(selected, theme.accent, 2);
      if (g.active !== null) ring(g.active, theme.fg, 1.5);
    },
  });

  function set(next) {
    rows = next && Array.isArray(next.rows) ? next.rows.map((r) => String(r)) : [];
    cols = next && Array.isArray(next.cols) ? next.cols.map((c) => String(c)) : [];
    values = next && Array.isArray(next.values) ? next.values : [];
    let lo = Infinity;
    let hi = -Infinity;
    for (let r = 0; r < rows.length; r++) for (let c = 0; c < cols.length; c++) { const v = val(r, c); if (v !== null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
    const any = lo <= hi;
    range = [isNum(o.min) ? o.min : any ? lo : 0, isNum(o.max) ? o.max : any ? hi : 1];
    geom = null;
    selected = null;
    base.setEmpty(!any || rows.length === 0 || cols.length === 0);
  }

  set(null);
  return {
    el: base.el,
    canvas: base.canvas,
    set,
    select(r, c) {
      selected = r >= 0 && c >= 0 && r < rows.length && c < cols.length ? keyOf(r, c) : null;
      base.redraw();
    },
    redraw: base.redraw,
    destroy: base.destroy,
  };
}
