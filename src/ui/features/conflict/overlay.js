// GRIDIRON LAB - Defensive Conflict Analyzer: the field overlay 'conflict-binds'.
//
// Draws the bind the analyzer found, as a diagram at the moment the ball would arrive:
//   magenta ring     the conflicted defender (his live marker) and a ghost dot where he stands at the release
//   hollow circles   where each threat is when the ball would get there
//   dashed lines     defender -> each threat (what he has to choose between)
//   solid line       the stretch between the threats, with the yards he cannot cover
//   green disc       the open side: how many yards nobody reaches if he takes the other route
// The focused conflict (tapped in the Conflicts panel) is drawn in full; with nothing focused the strongest ones are
// drawn, in replay only while their window is live. Every number comes from src/analysis/conflict.js.

import { analysisFor, conflictState, findItem } from './model.js';

const BIND = '#e879c7';
const OPEN = '#4ade80';
const TAKEN = '#f59e0b';
const INK = 'rgba(10, 14, 19, 0.86)';
const DASH = [6, 5];
const DOT = [2, 4];
const NONE = [];
const A = { x: 0, y: 0 };
const B = { x: 0, y: 0 };
const C = { x: 0, y: 0 };
const MAX_UNFOCUSED = 3;

function tag(g, text, x, y, color) {
  const wdt = g.measureText(text).width + 8;
  g.fillStyle = INK;
  g.fillRect(x - wdt / 2, y - 8, wdt, 16);
  g.fillStyle = color;
  g.fillText(text, x, y);
}

function line(g, p, q, dash, width, color, alpha) {
  g.globalAlpha = alpha;
  g.strokeStyle = color;
  g.lineWidth = width;
  g.setLineDash(dash);
  g.beginPath();
  g.moveTo(p.x, p.y);
  g.lineTo(q.x, q.y);
  g.stroke();
  g.setLineDash(NONE);
  g.globalAlpha = 1;
}

function drawItem(g, view, item, full, live) {
  const geo = item.geometry;
  if (!geo || !geo.defender || !Array.isArray(geo.threats) || geo.threats.length === 0) return;
  const mr = view.markerRadius;
  const alpha = live ? 1 : 0.6;
  const def = view.playerById(item.defenderId);
  view.toScreen(geo.defender.x, geo.defender.y, A); // where he is at the release (model, or the recording)
  // ghost dot + leash to his live marker
  if (def) {
    view.toScreen(def.x, def.y, B);
    line(g, B, A, DOT, 1.25, BIND, 0.7 * alpha);
    g.strokeStyle = BIND;
    g.lineWidth = 2.5;
    g.globalAlpha = alpha;
    g.beginPath();
    g.arc(B.x, B.y, mr + 5, 0, Math.PI * 2);
    g.stroke();
    g.globalAlpha = 1;
  }
  g.fillStyle = BIND;
  g.globalAlpha = alpha;
  g.beginPath();
  g.arc(A.x, A.y, 4, 0, Math.PI * 2);
  g.fill();
  g.globalAlpha = 1;

  const actual = item.actual || null;
  const options = item.options || [];
  const n = item.kind === 'seam' ? geo.threats.length : Math.min(2, geo.threats.length);
  for (let i = 0; i < n; i++) {
    const t = geo.threats[i];
    view.toScreen(t.x, t.y, B);
    line(g, A, B, DASH, 1.75, BIND, 0.8 * alpha);
    // the open side: yards left open on this threat when he takes the other one
    let open = 0;
    for (let k = 0; k < options.length; k++) if (options[k].opens === t.id && options[k].openYards > open) open = options[k].openYards;
    if (item.kind === 'leverage') open = item.openYards;
    const isOpenSide = actual && actual.openSide === t.id;
    const isTaken = actual && actual.chose === t.id;
    if (open > 0 && full) {
      g.globalAlpha = (isOpenSide ? 0.3 : 0.16) * alpha;
      g.fillStyle = OPEN;
      g.beginPath();
      g.arc(B.x, B.y, Math.min(open, 9) * view.zoom, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
    }
    g.strokeStyle = isTaken ? TAKEN : open > 0 ? OPEN : BIND;
    g.lineWidth = isOpenSide ? 3 : 2;
    g.globalAlpha = alpha;
    g.beginPath();
    g.arc(B.x, B.y, mr + 2, 0, Math.PI * 2);
    g.stroke();
    g.globalAlpha = 1;
    // leash from the receiver's live marker to his spot
    const rec = view.playerById(t.id);
    if (rec) {
      view.toScreen(rec.x, rec.y, C);
      line(g, C, B, DOT, 1, '#cbd5e1', 0.55 * alpha);
    }
    if (full) {
      const word = isTaken ? `${t.id} taken` : open > 0 ? `${t.id} open ${open.toFixed(1)} yd${isOpenSide ? ' \u2190 open side' : ''}` : t.id;
      tag(g, word, B.x, B.y - mr - 14, isTaken ? TAKEN : open > 0 ? OPEN : '#e5e7eb');
    }
  }
  // the stretch between the two threats
  if (geo.threats.length >= 2) {
    view.toScreen(geo.threats[0].x, geo.threats[0].y, B);
    view.toScreen(geo.threats[1].x, geo.threats[1].y, C);
    line(g, B, C, NONE, 2.25, BIND, alpha);
    if (full) {
      const label = item.kind === 'rub' ? `rub ${geo.separation.toFixed(1)} yd` : `${geo.separation.toFixed(1)} yd apart, ${Math.max(0, geo.margin).toFixed(1)} short`;
      tag(g, label, (B.x + C.x) / 2, (B.y + C.y) / 2 + 12, BIND);
    }
  }
  if (full && def) {
    view.toScreen(def.x, def.y, B);
    tag(g, item.kind === 'leverage' ? 'leverage' : item.kind === 'rub' ? 'picked' : item.kind === 'seam' ? 'seam' : item.kind === 'high_low' ? 'high-low' : 'stretched', B.x, B.y + mr + 16, BIND);
  }
}

/** draw(ctx2d, view) of the 'conflict-binds' overlay. */
export function drawConflictBinds(g, view) {
  const state = view.state;
  if (!state || !state.play) return;
  const analysis = analysisFor(state);
  if (!analysis.ok) return;
  g.font = '600 11px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineCap = 'round';
  const replay = view.mode === 'replay' && !!view.recording;
  let t = 0;
  if (replay) t = (view.tick - view.recording.meta.snapTick) * view.recording.meta.dt;
  const focus = findItem(analysis, conflictState(state).focusId);
  if (focus) {
    const live = !replay || (t >= focus.peak.tThrow - 0.6 && t <= focus.window.t1 + 0.4);
    drawItem(g, view, focus, true, live);
    return;
  }
  const list = analysis.conflicts;
  let drawn = 0;
  for (let i = 0; i < list.length && drawn < MAX_UNFOCUSED; i++) {
    const c = list[i];
    if (replay && (t < c.peak.tThrow - 0.3 || t > c.window.t1 + 0.2)) continue;
    drawItem(g, view, c, drawn === 0, true);
    drawn++;
  }
}
