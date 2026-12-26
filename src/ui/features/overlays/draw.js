// GRIDIRON LAB - film-study overlays: the canvas drawing functions.
//
// Every function is an overlay draw(ctx2d, view) (docs/UI_GUIDE.md section 4). They only READ the view: the display
// frame at the replay cursor (positions, velocities, states, engagements, the recorded QB look point / vision cone /
// pressure and the per-tick receiver metrics), the recording's events (through derive.js) and, in design mode, the
// line-up and assignments of the PlayConfig. Nothing here runs the simulation or changes any state.
//
// Draw cost: scratch objects and typed arrays are module-level and reused; number labels come from small string
// caches; everything off screen is culled before any path is built.

import { PALETTE } from './catalog.js';
import {
  clamp, leverage, separationBand, nearestOpponent, laneObstruction, timeToReach, pocketCup, engagementState,
  intercept, pursuitQuality, findConflicts,
} from './geometry.js';
import { deriveRecording, latestAt, throwAt } from './derive.js';

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const TWO_PI = Math.PI * 2;
const MAX_PLAYERS = 32;
const FIELD_LENGTH = 120;
const FIELD_WIDTH = 53.3333;

// ---- scratch (reused every frame) ------------------------------------------------------------------------------
const A = { x: 0, y: 0 };
const B = { x: 0, y: 0 };
const C = { x: 0, y: 0 };
const RECV = new Int16Array(MAX_PLAYERS);
const DEFI = new Int16Array(MAX_PLAYERS);
const PAIRED = new Int8Array(MAX_PLAYERS);
const NO = { idx: -1, dist: -1 };
const LEV = { lateral: '', vertical: '', dLat: 0, dDepth: 0, dist: 0 };
const LO = { idx: -1, dist: 0, t: 0, x: 0, y: 0, level: 0 };
const TR = { dist: 0, closing: 0, time: 0 };
const ES = { toward: 0, state: '' };
const IC = { ok: false, t: 0, x: 0, y: 0 };
const PQ = { error: 0, grade: '' };
const CUP_X = new Float64Array(MAX_PLAYERS);
const CUP_Y = new Float64Array(MAX_PLAYERS);
const CUP = { n: 0, area: 0, width: 0, depth: 0, px: new Float64Array(MAX_PLAYERS + 1), py: new Float64Array(MAX_PLAYERS + 1) };
const CONF = [];
for (let i = 0; i < 8; i++) CONF.push({ def: -1, a: -1, b: -1, kind: '', score: 0 });

// ---- label string caches (no string building per frame) --------------------------------------------------------
const TENTHS = [];
function t1(v) {
  const k = Math.round(clamp(v, 0, 99.9) * 10);
  return TENTHS[k] || (TENTHS[k] = (k / 10).toFixed(1));
}
const YD = [];
function yd(v) {
  const k = Math.round(clamp(v, 0, 99.9) * 10);
  return YD[k] || (YD[k] = `${(k / 10).toFixed(1)} yd`);
}
const SEC = [];
function sec(v) {
  const k = Math.round(clamp(v, 0, 9.9) * 10);
  return SEC[k] || (SEC[k] = `${(k / 10).toFixed(1)} s`);
}
const PCT = [];
function pct(v) {
  const k = Math.round(clamp(v, 0, 1) * 100);
  return PCT[k] || (PCT[k] = `${k}%`);
}
const READ = [];
function readText(n) {
  return READ[n] || (READ[n] = n > 0 ? `Read ${n}` : 'Reading');
}
const PEAK = [];
function peakText(v) {
  const k = Math.round(clamp(v, 0, 99.9) * 10);
  return PEAK[k] || (PEAK[k] = `peak ${(k / 10).toFixed(1)} yd`);
}
const UP = [];
function upText(v) {
  const k = Math.round(clamp(v, 0, 99.9) * 10);
  return UP[k] || (UP[k] = `${(k / 10).toFixed(1)} yd up`);
}
const LEV_TEXT = {
  inside: { over: 'inside, over', under: 'inside, under', even: 'inside, even' },
  outside: { over: 'outside, over', under: 'outside, under', even: 'outside, even' },
  head: { over: 'head-up, over', under: 'head-up, under', even: 'head-up, even' },
};
const CATCH_TEXT = { catch: 'Catch', interception: 'Intercepted', drop: 'Dropped', pbu: 'Broken up', tip: 'Tipped', incomplete: 'Incomplete' };
const ENGAGE_TEXT = { rusher: 'losing', even: 'even', blocker: 'holding' };
const CONFLICT_TEXT = { high_low: 'High-low bind', horizontal: 'Stretched' };

// ---- helpers ---------------------------------------------------------------------------------------------------

function onScreen(view, p, margin) {
  return p.x >= -margin && p.y >= -margin && p.x <= view.width + margin && p.y <= view.height + margin;
}

/** Either end of a segment on screen (cheap cull for long lines). */
function segVisible(view, p, q) {
  const w = view.width;
  const h = view.height;
  return !((p.x < 0 && q.x < 0) || (p.y < 0 && q.y < 0) || (p.x > w && q.x > w) || (p.y > h && q.y > h));
}

function fontPx(view) {
  return view.zoom >= 9 ? 11.5 : 10.5;
}

function setFont(ctx, view, bold) {
  ctx.font = `${bold ? 700 : 600} ${fontPx(view)}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
}

function label(ctx, text, x, y, color) {
  ctx.lineWidth = 3;
  ctx.strokeStyle = PALETTE.halo;
  ctx.setLineDash(NO_DASH);
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/** Pixels per yard from which the crowded line-of-scrimmage labels (blocked rushers, block state) are written out. */
const LABEL_ZOOM = 15;
const NO_DASH = [];
const DASH = [6, 4];
const DOTS = [2, 4];

function qbOf(frame) {
  const list = frame.players;
  for (let i = 0; i < list.length; i++) if (list[i].pos === 'QB') return list[i];
  return null;
}

function preThrow(view) {
  if (view.mode !== 'replay') return true;
  const ph = view.frame.phase;
  return ph === 'presnap' || ph === 'live';
}

function afterWhistle(view) {
  const ph = view.frame.phase;
  return ph === 'after_catch' || ph === 'return' || ph === 'dead';
}

/**
 * Fill RECV with the eligible receivers of this view and return how many. Replay: the recording's own receiver
 * list (the per-tick metrics arrays are aligned with it). Design: offensive players with a route to run.
 */
function receivers(view) {
  if (view.mode === 'replay' && view.recording) {
    const ri = view.recording.meta.receiverIdx || NO_DASH;
    const n = Math.min(ri.length, MAX_PLAYERS);
    for (let i = 0; i < n; i++) RECV[i] = ri[i];
    return n;
  }
  const off = view.play.offense.players;
  let n = 0;
  for (let i = 0; i < off.length && n < MAX_PLAYERS; i++) {
    const r = off[i].role;
    if ((r === 'route' || r === 'check_release') && off[i].route) RECV[n++] = i;
  }
  return n;
}

/** The recorded per-tick metrics, or null (design mode, or a recording without them). */
function metrics(view) {
  return view.mode === 'replay' ? view.frame.m : null;
}

function bandColor(band) {
  return band === 'open' ? PALETTE.good : band === 'contested' ? PALETTE.warn : PALETTE.bad;
}

function cross(ctx, x, y, r) {
  ctx.beginPath();
  ctx.moveTo(x - r, y - r);
  ctx.lineTo(x + r, y + r);
  ctx.moveTo(x - r, y + r);
  ctx.lineTo(x + r, y - r);
  ctx.stroke();
}

// ---- separation ------------------------------------------------------------------------------------------------

export function drawSeparation(ctx, view) {
  const f = view.frame;
  if (view.mode === 'replay' && afterWhistle(view)) return;
  const n = receivers(view);
  const m = metrics(view);
  const list = f.players;
  const mr = view.markerRadius;
  setFont(ctx, view, true);
  for (let j = 0; j < n; j++) {
    const p = list[RECV[j]];
    if (!p || p.state === 'down') continue;
    let sep = -1;
    let nd = -1;
    if (m && m.sep && m.sep[j] >= 0 && m.nd[j] >= 0) {
      sep = m.sep[j];
      nd = m.nd[j];
    } else {
      nearestOpponent(list, RECV[j], NO);
      sep = NO.dist;
      nd = NO.idx;
    }
    if (nd < 0 || sep < 0) continue;
    view.toScreen(p.x, p.y, A);
    const rad = clamp(sep, 0, 9) * view.zoom;
    if (!onScreen(view, A, rad + 20)) continue;
    const col = bandColor(separationBand(sep));
    ctx.strokeStyle = col;
    ctx.setLineDash(NO_DASH);
    if (rad > mr + 2) {
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(A.x, A.y, rad, 0, TWO_PI);
      ctx.stroke();
    }
    const d = list[nd];
    view.toScreen(d.x, d.y, B);
    const len = Math.hypot(B.x - A.x, B.y - A.y) || 1;
    const ux = (B.x - A.x) / len;
    const uy = (B.y - A.y) / len;
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 2;
    if (len > mr * 2.2) {
      ctx.beginPath();
      ctx.moveTo(A.x + ux * mr, A.y + uy * mr);
      ctx.lineTo(B.x - ux * mr, B.y - uy * mr);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    label(ctx, t1(sep), A.x - ux * (mr + 13), A.y - uy * (mr + 13), col);
  }
}

// ---- leverage --------------------------------------------------------------------------------------------------

function drawLeveragePair(ctx, view, r, d) {
  leverage(r.x, r.y, d.x, d.y, view.ballY, LEV);
  if (LEV.dist > 14) return;
  view.toScreen(r.x, r.y, A);
  view.toScreen(d.x, d.y, B);
  if (!onScreen(view, A, 30) && !onScreen(view, B, 30)) return;
  const col = LEV.vertical === 'over' ? PALETTE.info : LEV.vertical === 'under' ? PALETTE.warn : PALETTE.neutral;
  const mr = view.markerRadius;
  const ang = Math.atan2(B.y - A.y, B.x - A.x);
  // A thick arc on the receiver, on the side the defender is playing him from.
  ctx.strokeStyle = col;
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  ctx.setLineDash(NO_DASH);
  ctx.beginPath();
  ctx.arc(A.x, A.y, mr * 1.5 + 3, ang - 0.7, ang + 0.7);
  ctx.stroke();
  if (view.zoom < 5) return;
  const len = Math.hypot(B.x - A.x, B.y - A.y) || 1;
  const ux = (B.x - A.x) / len;
  const uy = (B.y - A.y) / len;
  // The words sit beyond the defender, away from the receiver, so the pair itself stays readable.
  label(ctx, LEV_TEXT[LEV.lateral][LEV.vertical], B.x + ux * (mr + 8), B.y + uy * (mr + 16) + (uy >= 0 ? 4 : -4), col);
}

export function drawLeverage(ctx, view) {
  const f = view.frame;
  if (view.mode === 'replay' && afterWhistle(view)) return;
  const list = f.players;
  const asg = view.assignments || {};
  PAIRED.fill(0);
  setFont(ctx, view, false);
  // Man, double and trail assignments: the defender and the man he is assigned to.
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (d.team !== 'D' || d.state === 'down') continue;
    const s = asg[d.id];
    if (!s || (s.type !== 'man' && s.type !== 'double') || typeof s.targetId !== 'string') continue;
    const r = view.playerById(s.targetId);
    if (!r || r.team !== 'O' || r.state === 'down') continue;
    drawLeveragePair(ctx, view, r, d);
    if (r.idx < MAX_PLAYERS) PAIRED[r.idx] = 1;
  }
  // Everybody else: each receiver against the nearest defender (zone coverage has no fixed pairs).
  const n = receivers(view);
  const m = metrics(view);
  for (let j = 0; j < n; j++) {
    const idx = RECV[j];
    const r = list[idx];
    if (!r || PAIRED[idx] === 1 || r.state === 'down' || r.state === 'block' || r.state === 'protect' || r.state === 'engaged') continue;
    let nd = -1;
    if (m && m.nd && m.nd[j] >= 0) nd = m.nd[j];
    else {
      nearestOpponent(list, idx, NO);
      nd = NO.idx;
    }
    if (nd < 0) continue;
    const d = list[nd];
    const ds = asg[d.id];
    if (d.state === 'rush' || d.state === 'engaged' || (ds && (ds.type === 'rush' || ds.type === 'blitz'))) continue;
    if (Math.hypot(d.x - r.x, d.y - r.y) > 10) continue;
    drawLeveragePair(ctx, view, r, d);
  }
}

// ---- conflicts -------------------------------------------------------------------------------------------------

export function drawConflict(ctx, view) {
  if (!view.recording || view.frame.phase !== 'live') return;
  const list = view.frame.players;
  const asg = view.assignments || {};
  let nDef = 0;
  for (let i = 0; i < list.length && nDef < MAX_PLAYERS; i++) {
    const d = list[i];
    if (d.team !== 'D' || d.state === 'down') continue;
    const s = asg[d.id];
    if (s && (s.type === 'zone' || s.type === 'match')) DEFI[nDef++] = i;
  }
  // Receivers actually out in the pattern (a back who stayed in to block stresses nobody).
  const all = receivers(view);
  let nRec = 0;
  for (let j = 0; j < all; j++) {
    const p = list[RECV[j]];
    if (!p || p.state === 'block' || p.state === 'protect' || p.state === 'engaged' || p.state === 'down') continue;
    RECV[nRec++] = RECV[j];
  }
  const count = findConflicts(list, DEFI, nDef, RECV, nRec, view.losX, CONF);
  if (count === 0) return;
  const mr = view.markerRadius;
  setFont(ctx, view, true);
  ctx.lineCap = 'round';
  for (let k = 0; k < count; k++) {
    const c = CONF[k];
    const d = list[c.def];
    view.toScreen(d.x, d.y, A);
    if (!onScreen(view, A, 120)) continue;
    ctx.strokeStyle = PALETTE.conflict;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = 1.75;
    ctx.setLineDash(DASH);
    view.toScreen(list[c.a].x, list[c.a].y, B);
    view.toScreen(list[c.b].x, list[c.b].y, C);
    ctx.beginPath();
    ctx.moveTo(B.x, B.y);
    ctx.lineTo(A.x, A.y);
    ctx.lineTo(C.x, C.y);
    ctx.stroke();
    ctx.setLineDash(NO_DASH);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(A.x, A.y, mr * 1.75 + 2, 0, TWO_PI);
    ctx.stroke();
    ctx.fillStyle = 'rgba(232,121,199,0.14)';
    ctx.fill();
    label(ctx, CONFLICT_TEXT[c.kind] || 'Conflict', A.x, A.y - mr * 1.75 - 12, PALETTE.conflict);
  }
}

// ---- quarterback vision + current read -------------------------------------------------------------------------

export function drawVision(ctx, view) {
  const f = view.frame;
  const q = f.qb;
  if (!q || !view.recording || !preThrow(view)) return;
  const qb = qbOf(f);
  if (!qb) return;
  const mr = view.markerRadius;
  const dist = Math.hypot(q.lookX - qb.x, q.lookY - qb.y);
  view.toScreen(qb.x, qb.y, A);
  if (dist > 0.5 && q.cone > 0.01) {
    view.toScreen(q.lookX, q.lookY, B);
    const sa = Math.atan2(B.y - A.y, B.x - A.x);
    const R = clamp(dist + 8, 16, 50) * view.zoom;
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.arc(A.x, A.y, R, sa - q.cone, sa + q.cone);
    ctx.closePath();
    ctx.fillStyle = PALETTE.visionFill;
    ctx.fill();
    ctx.strokeStyle = PALETTE.vision;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.setLineDash(NO_DASH);
    ctx.stroke();
    // Line of sight to the recorded look point.
    ctx.globalAlpha = 0.7;
    ctx.setLineDash(DOTS);
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();
    ctx.setLineDash(NO_DASH);
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 1.5;
    cross(ctx, B.x, B.y, 4);
    ctx.globalAlpha = 1;
  }
  if (typeof q.readId === 'string') {
    const r = view.playerById(q.readId);
    if (r) {
      view.toScreen(r.x, r.y, C);
      if (onScreen(view, C, 40)) {
        ctx.strokeStyle = PALETTE.accent;
        ctx.lineWidth = 2.5;
        ctx.setLineDash(NO_DASH);
        ctx.beginPath();
        ctx.arc(C.x, C.y, mr * 1.5 + 8, 0, TWO_PI);
        ctx.stroke();
        const order = deriveRecording(view.recording).order[q.readId] || 0;
        setFont(ctx, view, true);
        label(ctx, readText(order), C.x, C.y - mr * 1.5 - 19, PALETTE.accent);
      }
    }
  }
}

// ---- throwing lanes --------------------------------------------------------------------------------------------

export function drawLanes(ctx, view) {
  const f = view.frame;
  if (!preThrow(view)) return;
  const qb = qbOf(f);
  if (!qb) return;
  const list = f.players;
  const n = receivers(view);
  const m = metrics(view);
  const mr = view.markerRadius;
  ctx.lineCap = 'round';
  for (let j = 0; j < n; j++) {
    const p = list[RECV[j]];
    if (!p || p.state === 'down' || p.state === 'block' || p.state === 'protect' || p.state === 'engaged') continue;
    laneObstruction(list, qb.x, qb.y, p.x, p.y, LO);
    const judged = !!(m && m.lane && m.lane[j] === 1);
    const level = judged ? 2 : LO.level;
    view.toScreen(qb.x, qb.y, A);
    view.toScreen(p.x, p.y, B);
    if (!segVisible(view, A, B)) continue;
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    if (len < mr * 3) continue;
    const ux = (B.x - A.x) / len;
    const uy = (B.y - A.y) / len;
    const col = level === 2 ? PALETTE.bad : level === 1 ? PALETTE.warn : PALETTE.good;
    ctx.strokeStyle = col;
    ctx.globalAlpha = level === 0 ? 0.55 : 0.85;
    ctx.lineWidth = level === 2 ? 2.5 : 2;
    ctx.setLineDash(level === 2 ? DASH : NO_DASH);
    ctx.beginPath();
    ctx.moveTo(A.x + ux * mr * 1.2, A.y + uy * mr * 1.2);
    ctx.lineTo(B.x - ux * mr * 1.3, B.y - uy * mr * 1.3);
    ctx.stroke();
    ctx.setLineDash(NO_DASH);
    if (LO.idx >= 0) {
      // The defender nearest the lane: a bar across the lane where he is, tied to him.
      const d = list[LO.idx];
      view.toScreen(LO.x, LO.y, C);
      view.toScreen(d.x, d.y, A);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(C.x, C.y);
      ctx.lineTo(A.x, A.y);
      ctx.stroke();
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(C.x - uy * 6, C.y + ux * 6);
      ctx.lineTo(C.x + uy * 6, C.y - ux * 6);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

// ---- throw windows ---------------------------------------------------------------------------------------------

const EVAL_FRESH_TICKS = 90; // a QB evaluation is shown for 1.5 s after he made it

export function drawWindows(ctx, view) {
  const f = view.frame;
  const m = f.m;
  if (!view.recording || !m || !m.win || f.phase !== 'live') return;
  const list = f.players;
  const n = receivers(view);
  const mr = view.markerRadius;
  const derived = deriveRecording(view.recording);
  setFont(ctx, view, false);
  ctx.lineCap = 'butt';
  for (let j = 0; j < n; j++) {
    const p = list[RECV[j]];
    if (!p || p.state === 'down') continue;
    const win = clamp(m.win[j], 0, 1);
    view.toScreen(p.x, p.y, A);
    const col = win >= 0.66 ? PALETTE.good : win >= 0.33 ? PALETTE.warn : PALETTE.bad;
    if (onScreen(view, A, 40)) {
      const r = mr * 1.2 + 2;
      ctx.setLineDash(NO_DASH);
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(8,12,16,0.6)';
      ctx.beginPath();
      ctx.arc(A.x, A.y, r, 0, TWO_PI);
      ctx.stroke();
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.arc(A.x, A.y, r, -Math.PI / 2, -Math.PI / 2 + Math.max(0.12, win * TWO_PI));
      ctx.stroke();
    }
    const ev = latestAt(derived.evals[p.id], view.tick);
    if (!ev || ev.projSep < 0 || view.tick - ev.tick > EVAL_FRESH_TICKS) continue;
    view.toScreen(ev.x, ev.y, B);
    const rad = clamp(ev.projSep, 0.4, 9) * view.zoom;
    if (!onScreen(view, B, rad + 20)) continue;
    const wc = bandColor(separationBand(ev.projSep));
    const fade = 1 - 0.6 * ((view.tick - ev.tick) / EVAL_FRESH_TICKS);
    ctx.globalAlpha = fade;
    ctx.strokeStyle = wc;
    ctx.lineWidth = 1.75;
    ctx.setLineDash(DASH);
    ctx.beginPath();
    ctx.arc(B.x, B.y, rad, 0, TWO_PI);
    ctx.stroke();
    ctx.setLineDash(DOTS);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();
    ctx.setLineDash(NO_DASH);
    label(ctx, yd(ev.projSep), B.x, B.y + rad + 9, wc);
    ctx.globalAlpha = 1;
  }
}

// ---- catch points + ball flight --------------------------------------------------------------------------------

function liftedBall(view, frames, i, out) {
  const b = frames[i].ball;
  view.toScreen(b[0], b[1], out);
  out.y -= b[2] * view.zoom;
  return out;
}

export function drawCatchPoint(ctx, view) {
  const rec = view.recording;
  if (!rec) return;
  const f = view.frame;
  const derived = deriveRecording(rec);
  const th = throwAt(derived, view.tick);
  setFont(ctx, view, true);
  ctx.lineCap = 'round';
  if (!th) {
    // Before the throw: where the QB projects each catch (his own latest evaluation of that receiver).
    if (f.phase !== 'live') return;
    const n = receivers(view);
    for (let j = 0; j < n; j++) {
      const p = f.players[RECV[j]];
      if (!p) continue;
      const ev = latestAt(derived.evals[p.id], view.tick);
      if (!ev || view.tick - ev.tick > EVAL_FRESH_TICKS) continue;
      view.toScreen(ev.x, ev.y, B);
      if (!onScreen(view, B, 30)) continue;
      view.toScreen(p.x, p.y, A);
      ctx.globalAlpha = 1 - 0.6 * ((view.tick - ev.tick) / EVAL_FRESH_TICKS);
      ctx.strokeStyle = PALETTE.neutral;
      ctx.lineWidth = 1;
      ctx.setLineDash(DOTS);
      ctx.beginPath();
      ctx.moveTo(A.x, A.y);
      ctx.lineTo(B.x, B.y);
      ctx.stroke();
      ctx.setLineDash(NO_DASH);
      ctx.lineWidth = 2;
      cross(ctx, B.x, B.y, 4.5);
      if (ev.comp >= 0) label(ctx, pct(ev.comp), B.x, B.y - 13, PALETTE.ink);
      ctx.globalAlpha = 1;
    }
    return;
  }
  const frames = rec.frames;
  const endX = Number.isFinite(th.landX) ? th.landX : th.aimX;
  const endY = Number.isFinite(th.landY) ? th.landY : th.aimY;
  const cur = Math.floor(view.tick);
  const flying = cur <= th.endTick && f.ball.state === 'air';
  ctx.globalAlpha = flying ? 1 : 0.6;
  // Ground track from the release point to the landing spot the release computed.
  view.toScreen(th.fromX, th.fromY, A);
  if (Number.isFinite(endX) && Number.isFinite(endY)) {
    view.toScreen(endX, endY, B);
    ctx.strokeStyle = PALETTE.ball;
    ctx.lineWidth = 1.25;
    ctx.setLineDash(DASH);
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();
    ctx.setLineDash(NO_DASH);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(B.x, B.y, 5, 0, TWO_PI);
    ctx.stroke();
  }
  if (Number.isFinite(th.aimX) && Number.isFinite(th.aimY)) {
    view.toScreen(th.aimX, th.aimY, B);
    ctx.strokeStyle = PALETTE.ink;
    ctx.lineWidth = 1.75;
    cross(ctx, B.x, B.y, 4.5);
  }
  // The flight so far: recorded ball positions, lifted on screen by the recorded height.
  const last = Math.min(th.endTick, cur);
  if (last >= th.startTick) {
    ctx.strokeStyle = PALETTE.ball;
    ctx.lineWidth = 2.25;
    ctx.beginPath();
    ctx.moveTo(A.x, A.y - (frames[Math.max(0, th.startTick - 1)].ball[2] || 0) * view.zoom);
    for (let i = th.startTick; i <= last; i += 2) {
      liftedBall(view, frames, i, C);
      ctx.lineTo(C.x, C.y);
    }
    if (flying) {
      view.toScreen(f.ball.x, f.ball.y, C);
      ctx.lineTo(C.x, C.y - f.ball.z * view.zoom);
    } else {
      liftedBall(view, frames, last, C);
      ctx.lineTo(C.x, C.y);
    }
    ctx.stroke();
    if (cur >= th.apexTick) {
      liftedBall(view, frames, th.apexTick, C);
      if (onScreen(view, C, 30)) label(ctx, peakText(th.apexZ), C.x, C.y - 11, PALETTE.ball);
    }
    if (flying) {
      // Height stem under the ball.
      view.toScreen(f.ball.x, f.ball.y, C);
      ctx.strokeStyle = PALETTE.ball;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(C.x, C.y);
      ctx.lineTo(C.x, C.y - f.ball.z * view.zoom);
      ctx.stroke();
      if (cur < th.apexTick) label(ctx, upText(f.ball.z), C.x, C.y - f.ball.z * view.zoom - 11, PALETTE.ball);
    }
  }
  ctx.globalAlpha = 1;
  // What happened at the catch point.
  const cs = derived.catches;
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    if (c.tick > view.tick) break;
    if (c.tick < th.tick) continue;
    view.toScreen(c.x, c.y, B);
    if (!onScreen(view, B, 30)) continue;
    const col = c.type === 'catch' ? PALETTE.good : PALETTE.bad;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(B.x, B.y, 4.5, 0, TWO_PI);
    ctx.fill();
    ctx.strokeStyle = PALETTE.halo;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    label(ctx, CATCH_TEXT[c.type] || c.type, B.x, B.y + 14, col);
  }
}

// ---- pressure + pocket -----------------------------------------------------------------------------------------

function isBlocking(view, p, i, qb) {
  if (p.team !== 'O' || p.pos === 'QB' || p.state === 'down') return false;
  if (view.mode === 'replay') {
    if (p.pos === 'OL') return true;
    if (p.state !== 'block' && p.state !== 'protect' && p.state !== 'engaged') return false;
  } else {
    if (p.pos !== 'OL') {
      const src = view.play.offense.players[i];
      if (!src || src.role !== 'block') return false;
    }
  }
  // Only bodies that are part of the pocket: near the quarterback across the field and not downfield.
  return Math.abs(p.y - qb.y) <= 9 && p.x <= view.losX + 2.5;
}

function isRusher(view, d, i, m, offset) {
  if (d.team !== 'D' || d.state === 'down') return false;
  if (view.mode === 'replay' && m && m.rush) return m.rush[i - offset] >= 0;
  const s = view.assignments ? view.assignments[d.id] : null;
  return !!s && (s.type === 'rush' || s.type === 'blitz');
}

export function drawPressure(ctx, view) {
  const f = view.frame;
  if (!preThrow(view)) return;
  const qb = qbOf(f);
  if (!qb) return;
  const list = f.players;
  const replay = view.mode === 'replay';
  const m = metrics(view);
  const mr = view.markerRadius;
  let nb = 0;
  for (let i = 0; i < list.length && nb < MAX_PLAYERS; i++) {
    if (!isBlocking(view, list[i], i, qb)) continue;
    CUP_X[nb] = list[i].x;
    CUP_Y[nb] = list[i].y;
    nb++;
  }
  pocketCup(CUP_X, CUP_Y, nb, qb.x, qb.y, CUP);
  const press = replay && f.qb ? clamp(f.qb.pressure, 0, 1) : 0;
  const tone = press >= 0.66 ? PALETTE.bad : press >= 0.33 ? PALETTE.warn : PALETTE.good;
  view.toScreen(qb.x, qb.y, A);
  if (CUP.n >= 3 && onScreen(view, A, 300)) {
    ctx.beginPath();
    for (let i = 0; i < CUP.n; i++) {
      view.toScreen(CUP.px[i], CUP.py[i], B);
      if (i === 0) ctx.moveTo(B.x, B.y);
      else ctx.lineTo(B.x, B.y);
    }
    ctx.closePath();
    ctx.fillStyle = tone;
    ctx.globalAlpha = 0.13;
    ctx.fill();
    ctx.globalAlpha = 0.7;
    ctx.strokeStyle = tone;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.setLineDash(NO_DASH);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  setFont(ctx, view, true);
  ctx.lineCap = 'round';
  const offset = m && m.rush ? list.length - m.rush.length : 0;
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (!isRusher(view, d, i, m, offset)) continue;
    view.toScreen(d.x, d.y, B);
    view.toScreen(qb.x, qb.y, A);
    if (!segVisible(view, A, B)) continue;
    timeToReach(d.x, d.y, d.vx, d.vy, qb.x, qb.y, qb.vx, qb.vy, TR);
    const len = Math.hypot(A.x - B.x, A.y - B.y);
    if (len < mr * 2.4) continue;
    const ux = (A.x - B.x) / len;
    const uy = (A.y - B.y) / len;
    const free = replay && d.engagedWith < 0 && f.phase === 'live';
    ctx.strokeStyle = free ? PALETTE.bad : PALETTE.faint;
    ctx.lineWidth = free ? 2.25 : 1.25;
    ctx.setLineDash(free ? NO_DASH : DASH);
    ctx.beginPath();
    ctx.moveTo(B.x + ux * mr * 1.3, B.y + uy * mr * 1.3);
    ctx.lineTo(A.x - ux * mr * 1.2, A.y - uy * mr * 1.2);
    ctx.stroke();
    ctx.setLineDash(NO_DASH);
    if (free) {
      // Threat: time to the quarterback at the rate he is closing right now.
      // (written half way along his path, where the pocket is empty)
      label(ctx, TR.time < 9.9 ? sec(TR.time) : yd(TR.dist), (A.x + B.x) / 2, (A.y + B.y) / 2 - 9, PALETTE.bad);
    } else if (view.zoom >= LABEL_ZOOM) {
      label(ctx, yd(TR.dist), B.x - ux * (mr + 16), B.y - uy * (mr + 16), PALETTE.neutral);
    }
  }
  if (replay && f.qb && f.phase === 'live') {
    view.toScreen(qb.x, qb.y, A);
    if (onScreen(view, A, 40)) {
      // Behind the quarterback (away from the line of scrimmage on screen).
      view.toScreen(qb.x - 1, qb.y, B);
      const bl = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      const bx = A.x + ((B.x - A.x) / bl) * (mr + 30);
      const by = A.y + ((B.y - A.y) / bl) * (mr + 22);
      label(ctx, 'Pressure', bx, by - 7, tone);
      label(ctx, pct(press), bx, by + 7, tone);
    }
  }
}

// ---- blocking engagements --------------------------------------------------------------------------------------

const LINE_EVENT_TICKS = 54; // a won / lost block stays flagged for 0.9 s

export function drawBlocking(ctx, view) {
  const rec = view.recording;
  if (!rec) return;
  const f = view.frame;
  if (f.phase === 'presnap' || f.phase === 'dead') return;
  const list = f.players;
  const qb = qbOf(f);
  if (!qb) return;
  const mr = view.markerRadius;
  setFont(ctx, view, true);
  ctx.lineCap = 'round';
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const j = p.engagedWith;
    if (j < 0 || j >= list.length || j === i) continue;
    const q = list[j];
    if (q.team === p.team) continue;
    if (q.engagedWith === i && j < i) continue; // mutual pair: draw it once
    const rusher = p.team === 'D' ? p : q;
    const blocker = p.team === 'D' ? q : p;
    view.toScreen(blocker.x, blocker.y, A);
    view.toScreen(rusher.x, rusher.y, B);
    if (!onScreen(view, A, 40) && !onScreen(view, B, 40)) continue;
    engagementState(rusher.x, rusher.y, rusher.vx, rusher.vy, qb.x, qb.y, ES);
    const col = ES.state === 'rusher' ? PALETTE.bad : ES.state === 'blocker' ? PALETTE.good : PALETTE.warn;
    ctx.strokeStyle = PALETTE.halo;
    ctx.lineWidth = 7;
    ctx.setLineDash(NO_DASH);
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();
    ctx.strokeStyle = col;
    ctx.lineWidth = 4;
    ctx.stroke();
    if (view.zoom >= LABEL_ZOOM) {
      const len = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      // Beside the pair, perpendicular to the block.
      const nx = -(B.y - A.y) / len;
      const ny = (B.x - A.x) / len;
      label(ctx, ENGAGE_TEXT[ES.state], (A.x + B.x) / 2 + nx * (mr + 18), (A.y + B.y) / 2 + ny * (mr + 10), col);
    }
  }
  // Blocks that were just won or lost (the engine's own rush_win / block_win / sack events).
  const ev = deriveRecording(rec).line;
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (e.tick > view.tick) break;
    if (view.tick - e.tick > LINE_EVENT_TICKS || !e.actor) continue;
    if (e.type !== 'rush_win' && e.type !== 'block_win' && e.type !== 'sack' && e.type !== 'qb_hit') continue;
    const a = view.playerById(e.actor);
    if (!a) continue;
    view.toScreen(a.x, a.y, A);
    if (!onScreen(view, A, 40)) continue;
    const win = e.type === 'block_win';
    const col = win ? PALETTE.good : PALETTE.bad;
    ctx.strokeStyle = col;
    ctx.lineWidth = 2.5;
    ctx.globalAlpha = 1 - 0.7 * ((view.tick - e.tick) / LINE_EVENT_TICKS);
    ctx.beginPath();
    ctx.arc(A.x, A.y, mr * 1.6 + 4, 0, TWO_PI);
    ctx.stroke();
    label(ctx, win ? 'Block won' : e.type === 'sack' ? 'Sack' : e.type === 'qb_hit' ? 'QB hit' : 'Beat his block', A.x, A.y - mr * 1.6 - 14, col);
    ctx.globalAlpha = 1;
  }
}

// ---- pursuit angles --------------------------------------------------------------------------------------------

/** Yards per second assumed for a defender who has not got going yet (his recorded speed is used once it is higher). */
export const PURSUIT_MIN_SPEED = 7;
/** Seconds: an intercept later than this is drawn as a chase, not as an angle. */
export const PURSUIT_MAX_SEC = 3.5;

export function drawPursuit(ctx, view) {
  if (!view.recording) return;
  const f = view.frame;
  const ci = f.ball.carrier;
  if (ci < 0 || ci >= f.players.length || f.ball.state === 'air') return;
  const c = f.players[ci];
  const running = f.phase === 'after_catch' || f.phase === 'return' || (c.pos === 'QB' && f.phase === 'live' && c.x > view.losX);
  if (!running || c.state === 'down') return;
  const list = f.players;
  ctx.lineCap = 'round';
  // The carrier's own heading: where he will be in 1.5 s at this speed.
  view.toScreen(c.x, c.y, A);
  view.toScreen(c.x + c.vx * 1.5, c.y + c.vy * 1.5, B);
  ctx.strokeStyle = PALETTE.ink;
  ctx.globalAlpha = 0.6;
  ctx.lineWidth = 1.5;
  ctx.setLineDash(DOTS);
  ctx.beginPath();
  ctx.moveTo(A.x, A.y);
  ctx.lineTo(B.x, B.y);
  ctx.stroke();
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.team === c.team || p.state === 'down') continue;
    const dist = Math.hypot(p.x - c.x, p.y - c.y);
    if (dist > 35 || dist < 0.8) continue;
    view.toScreen(p.x, p.y, A);
    intercept(p.x, p.y, p.speed > PURSUIT_MIN_SPEED ? p.speed : PURSUIT_MIN_SPEED, c.x, c.y, c.vx, c.vy, IC);
    // No intercept inside the field in a useful time = he is chasing, not cutting the runner off.
    if (!IC.ok || IC.t > PURSUIT_MAX_SEC || IC.y < 0 || IC.y > FIELD_WIDTH || IC.x < 0 || IC.x > FIELD_LENGTH) {
      view.toScreen(c.x, c.y, B);
      if (!segVisible(view, A, B)) continue;
      ctx.strokeStyle = PALETTE.faint;
      ctx.globalAlpha = 0.8;
      ctx.lineWidth = 1.25;
      ctx.setLineDash(DASH);
      ctx.beginPath();
      ctx.moveTo(A.x, A.y);
      ctx.lineTo(B.x, B.y);
      ctx.stroke();
      continue;
    }
    view.toScreen(IC.x, IC.y, B);
    if (!segVisible(view, A, B)) continue;
    pursuitQuality(p.x, p.y, p.vx, p.vy, IC.x, IC.y, PQ);
    const col = PQ.grade === 'good' ? PALETTE.good : PQ.grade === 'flat' ? PALETTE.warn : PALETTE.bad;
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 2;
    ctx.setLineDash(NO_DASH);
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();
    cross(ctx, B.x, B.y, 4);
  }
  ctx.globalAlpha = 1;
  ctx.setLineDash(NO_DASH);
}

/** Overlay id -> draw function (the ids of catalog.js entries with own: true). */
export const DRAW = Object.freeze({
  separation: drawSeparation,
  leverage: drawLeverage,
  conflict: drawConflict,
  'qb-vision': drawVision,
  lanes: drawLanes,
  windows: drawWindows,
  'catch-point': drawCatchPoint,
  pressure: drawPressure,
  blocking: drawBlocking,
  pursuit: drawPursuit,
});
