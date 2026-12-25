// GRIDIRON LAB - defensive coordinator editor: field overlays.
//
//   defense-focus   the SELECTED defender's job, drawn boldly so an edit in the panel is visible at once: his zone
//                   rectangle and landmark, the receiver he covers, or the lane he rushes through. Read from the
//                   same assignment map every overlay uses (the play in design mode, the recording in replay).
//   defense-pick    (hidden, design mode) while the panel waits for "tap the receiver he should cover": rings on
//                   the eligible receivers and on the defender who is picking.
//
// Both only READ view state; neither changes anything.

import { analyseOffense } from '../../../defense/numbering.js';
import { gapDy } from '../../../defense/fronts.js';
import { zoneBounds, makeZone } from '../../../defense/zones.js';

const FOCUS = '#35d0ba';
const FOCUS_FILL = 'rgba(53,208,186,0.13)';
const PICK = '#e3b341';

const a = { x: 0, y: 0 };
const b = { x: 0, y: 0 };

let memoOff = null;
let memoBallY = NaN;
let memoLosX = NaN;
let memoAnalysis = null;

/** analyseOffense for the play on screen (memoised on the frozen offense: no allocation per frame). */
function analysisOf(view) {
  const off = view.play.offense.players;
  if (off !== memoOff || view.ballY !== memoBallY || view.losX !== memoLosX) {
    memoOff = off;
    memoBallY = view.ballY;
    memoLosX = view.losX;
    memoAnalysis = analyseOffense(off, { ballY: view.ballY, losX: view.losX });
  }
  return memoAnalysis;
}

const zoneMemo = new WeakMap();

function zoneFor(s, view) {
  if (!s) return null;
  if (s.type === 'blitz' && s.sim && s.dropTo) return zoneFor(s.dropTo, view);
  if (s.type === 'zone') return s;
  if (s.type !== 'match' || typeof s.zone !== 'string') return null;
  let z = zoneMemo.get(s);
  if (z === undefined) {
    try {
      z = makeZone(s.zone, { losX: view.losX, ballY: view.ballY, zoneParams: view.play.defense.zoneParams });
      if (s.landmark) z.landmark = s.landmark;
    } catch (err) {
      z = null;
    }
    zoneMemo.set(s, z);
  }
  return z;
}

function line(ctx, x0, y0, x1, y1) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function arrow(ctx, x0, y0, x1, y1, size) {
  const ang = Math.atan2(y1 - y0, x1 - x0);
  line(ctx, x0, y0, x1, y1);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 - Math.cos(ang - 0.45) * size, y1 - Math.sin(ang - 0.45) * size);
  ctx.lineTo(x1 - Math.cos(ang + 0.45) * size, y1 - Math.sin(ang + 0.45) * size);
  ctx.closePath();
  ctx.fill();
}

function drawFocus(ctx, view) {
  const id = view.selection ? view.selection.playerId : null;
  if (!id) return;
  const d = view.playerById(id);
  if (!d || d.team !== 'D') return;
  const s = view.assignments[id];
  if (!s) return;
  ctx.strokeStyle = FOCUS;
  ctx.fillStyle = FOCUS;
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  view.toScreen(d.x, d.y, a);
  const type = s.type === 'blitz' && s.sim ? 'sim' : s.type;
  if (type === 'rush' || type === 'blitz') {
    view.toScreen(view.losX - 1.2, view.ballY + gapDy(s.lane, analysisOf(view)), b);
    if (Math.hypot(b.x - a.x, b.y - a.y) > view.markerRadius * 1.5) arrow(ctx, a.x, a.y, b.x, b.y, 10);
    return;
  }
  if (type === 'man' || type === 'double' || type === 'spy') {
    const t = view.playerById(s.targetId || 'QB');
    if (!t) return;
    view.toScreen(t.x, t.y, b);
    if (type === 'spy') ctx.setLineDash([3, 5]);
    line(ctx, a.x, a.y, b.x, b.y);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(b.x, b.y, view.markerRadius * 1.55, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }
  const z = zoneFor(s, view);
  if (!z) return;
  const bd = zoneBounds(z);
  if (Array.isArray(z.poly) && z.poly.length >= 3) {
    ctx.beginPath();
    for (let i = 0; i < z.poly.length; i++) {
      view.toScreen(view.losX + z.poly[i].dx, view.ballY + z.poly[i].dy, b);
      if (i === 0) ctx.moveTo(b.x, b.y);
      else ctx.lineTo(b.x, b.y);
    }
    ctx.closePath();
  } else {
    const x0 = Math.max(0, view.losX + bd.dx0);
    const x1 = Math.min(120, view.losX + bd.dx1);
    const y0 = Math.max(0, view.ballY + bd.dy0);
    const y1 = Math.min(53.3333, view.ballY + bd.dy1);
    ctx.beginPath();
    view.toScreen(x0, y0, b); ctx.moveTo(b.x, b.y);
    view.toScreen(x1, y0, b); ctx.lineTo(b.x, b.y);
    view.toScreen(x1, y1, b); ctx.lineTo(b.x, b.y);
    view.toScreen(x0, y1, b); ctx.lineTo(b.x, b.y);
    ctx.closePath();
  }
  ctx.fillStyle = FOCUS_FILL;
  ctx.fill();
  ctx.stroke();
  if (z.landmark) {
    view.toScreen(view.losX + z.landmark.dx, view.ballY + z.landmark.dy, b);
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    line(ctx, a.x, a.y, b.x, b.y);
    ctx.setLineDash([]);
    ctx.lineWidth = 2.5;
    const r = 6;
    line(ctx, b.x - r, b.y - r, b.x + r, b.y + r);
    line(ctx, b.x - r, b.y + r, b.x + r, b.y - r);
  }
}

function drawPick(ctx, view) {
  const pick = view.state.defense ? view.state.defense.pick : null;
  if (!pick) return;
  const an = analysisOf(view);
  const pulse = 0.5 + 0.5 * Math.sin(view.now / 260);
  ctx.strokeStyle = PICK;
  ctx.lineWidth = 2.5;
  for (let i = 0; i < an.eligibles.length; i++) {
    const p = view.playerById(an.eligibles[i].id);
    if (!p) continue;
    view.toScreen(p.x, p.y, a);
    ctx.beginPath();
    ctx.arc(a.x, a.y, view.markerRadius * (1.5 + 0.25 * pulse), 0, Math.PI * 2);
    ctx.stroke();
  }
  const d = view.playerById(pick.defId);
  if (d) {
    view.toScreen(d.x, d.y, a);
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(a.x, a.y, view.markerRadius * 1.7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

export function registerDefenseOverlays(registerOverlay) {
  registerOverlay({ id: 'defense-focus', label: 'Selected defender\'s job', group: 'Defense', defaultOn: true, layer: 'under', order: 510, draw: drawFocus });
  registerOverlay({ id: 'defense-pick', label: 'Receiver picker', group: 'Defense', hidden: true, layer: 'over', modes: ['design'], order: 520, draw: drawPick });
}
