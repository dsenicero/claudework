// What-If feature - "metric vs value" chart with 95 % error bars (charts.js has no error bars; this reuses its
// pure scale / tick helpers and its .gl-chart styles so it reads like the other charts).
//
//   const chart = errorBarChart({ title, gl, ariaLabel, emptyText, height });
//   chart.set({ points: [{ x (number, 'number' kind only), label, mean, lo, hi, n, base?: true, best?: true }],
//               kind: 'number' | 'choice', xLabel, yLabel, unit });
//   chart.el, chart.canvas, chart.redraw(), chart.destroy()
//
// It only draws numbers handed to it (the sweep summary computed from completed plays).

import { h } from '../../widgets.js';
import { niceTicks, linearScale, bandScale, formatTick, truncateToWidth, CHART_COLORS } from '../../charts.js';

const FALLBACK = { surface: '#10161d', border: '#232d39', borderStrong: '#33414f', fg: '#e6edf3', fg2: '#b4c0cc', muted: '#8494a4', accent: '#35d0ba', font: 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif' };
const VARS = { surface: '--gl-surface', border: '--gl-border', borderStrong: '--gl-border-strong', fg: '--gl-fg', fg2: '--gl-fg-2', muted: '--gl-muted', accent: '--gl-accent', font: '--gl-font' };

function theme(el) {
  const out = { ...FALLBACK };
  if (typeof getComputedStyle !== 'function' || !el || !el.isConnected) return out;
  const cs = getComputedStyle(el);
  for (const k of Object.keys(VARS)) {
    const v = cs.getPropertyValue(VARS[k]).trim();
    if (v) out[k] = v;
  }
  return out;
}

/** Pure layout of the chart (unit-tested): pixel positions of every point and the y ticks. */
export function layoutErrorChart(data, width, height) {
  const pts = data && Array.isArray(data.points) ? data.points.filter((p) => Number.isFinite(p.mean)) : [];
  if (pts.length === 0 || !(width > 0) || !(height > 0)) return null;
  const m = { left: 46, right: 12, top: 10, bottom: 38 };
  const plotW = Math.max(10, width - m.left - m.right);
  const plotH = Math.max(10, height - m.top - m.bottom);
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    lo = Math.min(lo, Number.isFinite(p.lo) ? p.lo : p.mean);
    hi = Math.max(hi, Number.isFinite(p.hi) ? p.hi : p.mean);
  }
  if (data.unit === '%') {
    lo = Math.max(0, lo);
    hi = Math.min(100, hi);
  }
  if (hi - lo < 1e-9) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.08;
  const ticks = niceTicks(data.unit === '%' ? Math.max(0, lo - pad) : lo - pad, data.unit === '%' ? Math.min(100, hi + pad) : hi + pad, 4);
  const y = linearScale(ticks.min, ticks.max, m.top + plotH, m.top, { clamp: true });
  let xOf;
  if (data.kind === 'number' && pts.every((p) => Number.isFinite(p.x)) && pts.length > 1) {
    const x0 = Math.min(...pts.map((p) => p.x));
    const x1 = Math.max(...pts.map((p) => p.x));
    const inset = Math.min(28, plotW / (pts.length * 2));
    const sx = linearScale(x0, x1 === x0 ? x0 + 1 : x1, m.left + inset, m.left + plotW - inset);
    xOf = (p) => sx(p.x);
  } else {
    const band = bandScale(pts.length, m.left, m.left + plotW, 0.2);
    xOf = (p, i) => band.center(i);
  }
  return {
    margins: m, plotW, plotH, ticks,
    line: data.kind === 'number',
    points: pts.map((p, i) => ({
      px: xOf(p, i), py: y(p.mean), pyLo: y(Number.isFinite(p.lo) ? p.lo : p.mean), pyHi: y(Number.isFinite(p.hi) ? p.hi : p.mean),
      label: p.label, base: !!p.base, best: !!p.best,
    })),
    yOf: y,
  };
}

export function errorBarChart(opts) {
  const o = opts || {};
  const titleEl = h('div', { class: 'gl-chart__title', text: o.title || '' });
  const canvas = h('canvas', { class: 'gl-chart__canvas', attrs: { role: 'img', 'aria-label': o.ariaLabel || o.title || 'Chart' } });
  if (o.gl) canvas.dataset.gl = o.gl;
  const emptyEl = h('div', { class: 'gl-chart__empty', text: o.emptyText || 'No data yet.' });
  const plot = h('div', { class: 'gl-chart__plot', style: { position: 'relative' } }, canvas, emptyEl);
  const el = h('div', { class: 'gl-chart gl-whatif__chart' }, titleEl, plot);
  const cssH = o.height || 210;
  let data = null;
  let frame = 0;
  let dead = false;

  function paint() {
    frame = 0;
    if (dead) return;
    const w = Math.floor(plot.clientWidth);
    if (w <= 0) return;
    const dpr = Math.min(3, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    canvas.style.height = `${cssH}px`;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, cssH);
    const lay = layoutErrorChart(data, w, cssH);
    emptyEl.hidden = !!lay;
    if (!lay) return;
    const t = theme(el);
    const m = lay.margins;
    ctx.font = `11px ${t.font}`;
    ctx.textBaseline = 'middle';
    // grid + y axis
    ctx.textAlign = 'right';
    for (const v of lay.ticks.ticks) {
      const py = Math.round(lay.yOf(v)) + 0.5;
      ctx.strokeStyle = t.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(m.left, py);
      ctx.lineTo(m.left + lay.plotW, py);
      ctx.stroke();
      ctx.fillStyle = t.muted;
      ctx.fillText(`${formatTick(v, lay.ticks.step)}${data.unit === '%' ? '%' : ''}`, m.left - 6, py);
    }
    const color = CHART_COLORS[0];
    // mean line
    if (lay.line && lay.points.length > 1) {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      lay.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py)));
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // error bars, points, labels
    const slot = lay.plotW / lay.points.length;
    ctx.textAlign = 'center';
    for (const p of lay.points) {
      ctx.strokeStyle = t.fg2;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p.px, p.pyLo);
      ctx.lineTo(p.px, p.pyHi);
      ctx.moveTo(p.px - 5, p.pyLo);
      ctx.lineTo(p.px + 5, p.pyLo);
      ctx.moveTo(p.px - 5, p.pyHi);
      ctx.lineTo(p.px + 5, p.pyHi);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.strokeStyle = t.surface;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.px, p.py, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (p.base) {
        // the value play B has right now: a ring, plus the word in the label (never colour alone)
        ctx.strokeStyle = t.fg;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.px, p.py, 8.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = p.base ? t.fg : t.fg2;
      ctx.font = `${p.base ? '700 ' : ''}11px ${t.font}`;
      const text = truncateToWidth(String(p.label), Math.max(24, slot - 4), (s) => ctx.measureText(s).width);
      ctx.fillText(text, Math.max(m.left + 4, Math.min(m.left + lay.plotW - 4, p.px)), m.top + lay.plotH + 12);
    }
    ctx.font = `11px ${t.font}`;
    ctx.fillStyle = t.muted;
    if (data.xLabel) ctx.fillText(truncateToWidth(data.xLabel, lay.plotW, (s) => ctx.measureText(s).width), m.left + lay.plotW / 2, cssH - 8);
  }

  function redraw() {
    if (dead || frame) return;
    frame = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16))(paint);
  }

  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(redraw);
    ro.observe(plot);
  }

  return {
    el,
    canvas,
    set(next) {
      data = next || null;
      if (next && next.title) titleEl.textContent = next.title;
      if (next && next.ariaLabel) canvas.setAttribute('aria-label', next.ariaLabel);
      redraw();
    },
    redraw,
    destroy() {
      dead = true;
      if (ro) ro.disconnect();
    },
  };
}
