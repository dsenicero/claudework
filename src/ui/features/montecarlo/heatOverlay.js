// GRIDIRON LAB - Monte Carlo heatmap overlay ('montecarlo-heat', docs/UI_GUIDE.md section 4).
//
// Draws the layer chosen in the Monte Carlo panel (target locations, catch points, completion rate, interceptions,
// pressure, sacks, defenders at the throw) as coloured cells under the player markers. The cells are counts of
// completed simulations binned by src/analysis/heatmap.js; this file only turns numbers into colour.
//   density layers   one amber hue that reads on green turf: more opaque and lighter = more often
//   rate layer       blue = mostly incomplete, grey = half, red = mostly complete (divergingColor)
// heatColor() is the single source of both the field cells and the legend ramp in the panel.
// A caption on the field always says what is drawn and that it is a simulated estimate.

import { mixHex, divergingColor } from '../../charts.js';

const STEPS = 24;
const P0 = { x: 0, y: 0 };
const P1 = { x: 0, y: 0 };
const P2 = { x: 0, y: 0 };
const P3 = { x: 0, y: 0 };
let densityFills = null;
let rateFills = null;

function rgba(hex, alpha) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha.toFixed(3)})`;
}

/** Colour of a cell: kind 'density' | 'rate', t in 0..1 -> '#rrggbb'. */
export function heatColor(kind, t) {
  return kind === 'rate' ? divergingColor(t) : mixHex('#d9820a', '#fff3c4', t);
}

function palettes() {
  if (densityFills) return;
  densityFills = [];
  rateFills = [];
  for (let k = 0; k <= STEPS; k++) {
    const t = k / STEPS;
    densityFills.push(rgba(heatColor('density', t), 0.3 + 0.6 * t));
    rateFills.push(rgba(heatColor('rate', t), 0.85));
  }
}

function cellPath(c, view, g, cell) {
  const col = cell % g.cols;
  const row = (cell - col) / g.cols;
  const x = g.x0 + col * g.cell;
  const y = g.y0 + row * g.cell;
  view.toScreen(x, y, P0);
  view.toScreen(x + g.cell, y, P1);
  view.toScreen(x + g.cell, y + g.cell, P2);
  view.toScreen(x, y + g.cell, P3);
  c.beginPath();
  c.moveTo(P0.x, P0.y);
  c.lineTo(P1.x, P1.y);
  c.lineTo(P2.x, P2.y);
  c.lineTo(P3.x, P3.y);
  c.closePath();
}

/** Lowest density value that is drawn at all (a blurred tail fainter than this is visual noise). */
export const MIN_DRAW_VALUE = 0.04;

/** draw(ctx2d, view) for registerOverlay. `lab` = { model, stale() -> bool }. */
export function drawHeatOverlay(c, view, lab) {
  const layer = lab.model.heatLayer();
  if (!layer) return;
  palettes();
  const g = layer.grid;
  const values = layer.values;
  const rate = layer.kind === 'rate';
  const fills = rate ? rateFills : densityFills;
  for (let cell = 0; cell < values.length; cell++) {
    const v = values[cell];
    if (v === null || (!rate && v < MIN_DRAW_VALUE)) continue;
    cellPath(c, view, g, cell);
    c.fillStyle = fills[Math.max(0, Math.min(STEPS, Math.round(v * STEPS)))];
    c.fill();
  }
  const focus = lab.model.state.settings.heatFocus;
  if (focus >= 0 && focus < values.length) {
    cellPath(c, view, g, focus);
    c.lineWidth = 2.5;
    c.strokeStyle = '#ffffff';
    c.stroke();
    c.lineWidth = 1;
    c.strokeStyle = '#0b0f14';
    c.stroke();
  }
  // caption, bottom-left of the canvas: what this is and that it is an estimate
  const text = `${layer.label} \u00B7 simulated estimate from ${String(layer.plays).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} plays${lab.stale() ? ' \u00B7 OUT OF DATE (play changed)' : ''}`;
  c.font = '600 11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  c.textBaseline = 'middle';
  c.textAlign = 'left';
  const wText = Math.min(view.width - 16, c.measureText(text).width + 14);
  const x = 8;
  const y = view.height - 30;
  c.fillStyle = 'rgba(11, 15, 20, 0.82)';
  c.fillRect(x, y, wText, 20);
  c.fillStyle = lab.stale() ? '#e3b341' : '#e6edf3';
  c.fillText(text, x + 7, y + 10, wText - 12);
}
