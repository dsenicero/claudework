// GRIDIRON LAB - the overlays that ship with the foundation, registered through the overlay registry exactly like
// any later overlay (this file is the reference example):
//
//   zones     Defense    zone shapes from each defender's zone / match assignment (src/defense/zones.js); the shapes
//                        are a static part (cached by the renderer), only the defender-to-landmark lines are per frame
//   man       Defense    man-coverage, double and spy lines
//   routes    Offense    drawn route paths with arrowheads, cut styling and read-order badges (all static: repainted
//                        only when the play, the selection or the camera changes)
//   trails    Movement   where every player has actually been, up to the replay cursor
//   velocity  Movement   velocity vectors (0.4 s of travel)

import { FIELD } from '../../core/constants.js';
import { zoneOutline, zoneLabel, isDeepZone, makeZone } from '../../defense/zones.js';
import { registerOverlay } from './overlays.js';

export const OVERLAY_COLORS = Object.freeze({
  route: 'rgba(250,236,190,0.92)',
  routeSelected: '#35d0ba',
  routeBlock: 'rgba(250,236,190,0.55)',
  badgeFill: 'rgba(9,13,18,0.88)',
  trailOff: 'rgba(238,242,246,0.62)',
  trailDef: 'rgba(238,112,92,0.62)',
  man: 'rgba(255,150,130,0.9)',
  zoneDeepFill: 'rgba(96,165,250,0.11)',
  zoneDeepLine: 'rgba(125,180,255,0.6)',
  zoneUnderFill: 'rgba(242,194,48,0.10)',
  zoneUnderLine: 'rgba(242,205,90,0.6)',
  zoneText: 'rgba(235,241,247,0.78)',
  velOff: 'rgba(255,255,255,0.85)',
  velDef: 'rgba(255,170,150,0.9)',
});

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
/** Trail vertices closer than this on screen (CSS px, squared) to the previous one are dropped. */
const TRAIL_MIN_PX2 = 2.5 * 2.5;
const a = { x: 0, y: 0 };
const b = { x: 0, y: 0 };
const c = { x: 0, y: 0 };

function arrowHead(ctx, x0, y0, x1, y1, size) {
  const ang = Math.atan2(y1 - y0, x1 - x0);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 - Math.cos(ang - 0.42) * size, y1 - Math.sin(ang - 0.42) * size);
  ctx.lineTo(x1 - Math.cos(ang + 0.42) * size, y1 - Math.sin(ang + 0.42) * size);
  ctx.closePath();
  ctx.fill();
}

/**
 * World-space vertices of a route: the player's spot followed by every route point (points are relative to the
 * alignment spot, field frame). Returns [{ x, y, cut }] (cut of the start is 'sharp').
 */
export function routeWorldPoints(play, player) {
  const out = [];
  if (!player || !player.route || !Array.isArray(player.route.points)) return out;
  const x0 = play.situation.losX + player.align.dx;
  const y0 = play.situation.ballY + player.align.dy;
  out.push({ x: x0, y: y0, cut: 'sharp' });
  for (let i = 0; i < player.route.points.length; i++) {
    const p = player.route.points[i];
    out.push({ x: x0 + p.dx, y: y0 + p.dy, cut: p.cut || 'sharp' });
  }
  return out;
}

/**
 * Trace a route in screen space. Sharp cuts are corners; round and speed cuts are filleted (speed cuts with the
 * larger radius), which is how the route runner actually bends them. Returns the last two screen points through
 * `tail` ({ x0, y0, x1, y1 }) for the arrowhead.
 */
export function traceRoute(ctx, view, pts, tail) {
  const n = pts.length;
  if (n < 2) return false;
  view.toScreen(pts[0].x, pts[0].y, a);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  let px = a.x;
  let py = a.y;
  for (let i = 1; i < n; i++) {
    view.toScreen(pts[i].x, pts[i].y, b);
    const last = i === n - 1;
    const cut = pts[i].cut;
    if (last || cut === 'sharp') {
      ctx.lineTo(b.x, b.y);
      if (last) {
        tail.x0 = px;
        tail.y0 = py;
        tail.x1 = b.x;
        tail.y1 = b.y;
      }
      px = b.x;
      py = b.y;
    } else {
      view.toScreen(pts[i + 1].x, pts[i + 1].y, c);
      const rad = (cut === 'speed' ? 3.2 : 1.6) * view.zoom;
      const l1 = Math.hypot(b.x - px, b.y - py);
      const l2 = Math.hypot(c.x - b.x, c.y - b.y);
      const r = Math.min(rad, l1 * 0.48, l2 * 0.48);
      const ex = b.x - ((b.x - px) / (l1 || 1)) * r;
      const ey = b.y - ((b.y - py) / (l1 || 1)) * r;
      const fx = b.x + ((c.x - b.x) / (l2 || 1)) * r;
      const fy = b.y + ((c.y - b.y) / (l2 || 1)) * r;
      ctx.lineTo(ex, ey);
      ctx.quadraticCurveTo(b.x, b.y, fx, fy);
      px = fx;
      py = fy;
    }
  }
  return true;
}

function drawRoutes(ctx, view) {
  const play = view.play;
  const players = play.offense.players;
  const prog = play.offense.qb && Array.isArray(play.offense.qb.progression) ? play.offense.qb.progression : [];
  const sel = view.selection.playerId;
  const tail = { x0: 0, y0: 0, x1: 0, y1: 0 };
  const lw = Math.max(1.6, Math.min(3, view.zoom * 0.2));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.motion && Array.isArray(p.motion.points) && p.motion.points.length) {
      // Pre-snap motion: dotted path through the ball-frame waypoints.
      view.toScreen(play.situation.losX + p.align.dx, play.situation.ballY + p.align.dy, a);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      for (let k = 0; k < p.motion.points.length; k++) {
        view.toScreen(play.situation.losX + p.motion.points[k].dx, play.situation.ballY + p.motion.points[k].dy, a);
        ctx.lineTo(a.x, a.y);
      }
      ctx.setLineDash([2, 5]);
      ctx.strokeStyle = OVERLAY_COLORS.route;
      ctx.lineWidth = lw;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (!p.route) continue;
    const pts = routeWorldPoints(play, p);
    if (!traceRoute(ctx, view, pts, tail)) continue;
    const selected = p.id === sel;
    const color = selected ? OVERLAY_COLORS.routeSelected : p.role === 'check_release' ? OVERLAY_COLORS.routeBlock : OVERLAY_COLORS.route;
    ctx.strokeStyle = 'rgba(6,10,14,0.55)';
    ctx.lineWidth = lw + 2.2;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = selected ? lw + 0.8 : lw;
    if (p.role === 'check_release') ctx.setLineDash([7, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    arrowHead(ctx, tail.x0, tail.y0, tail.x1, tail.y1, Math.max(8, view.zoom * 0.95));
    // Sharp breaks get a small dot: the plant point.
    for (let k = 1; k < pts.length - 1; k++) {
      if (pts[k].cut !== 'sharp') continue;
      view.toScreen(pts[k].x, pts[k].y, a);
      ctx.beginPath();
      ctx.arc(a.x, a.y, Math.max(2, lw * 1.1), 0, Math.PI * 2);
      ctx.fill();
    }
    // Read-order badge beyond the end of the route.
    let order = -1;
    for (let k = 0; k < prog.length; k++) if (prog[k].targetId === p.id) { order = k + 1; break; }
    if (order > 0) {
      const ang = Math.atan2(tail.y1 - tail.y0, tail.x1 - tail.x0);
      const br = Math.max(7, Math.min(10, view.zoom * 0.75));
      const bx = tail.x1 + Math.cos(ang) * (br + 5);
      const by = tail.y1 + Math.sin(ang) * (br + 5);
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fillStyle = OVERLAY_COLORS.badgeFill;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = `700 ${(br * 1.25).toFixed(1)}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(order), bx, by + 0.5);
    }
  }
}

function drawTrails(ctx, view) {
  const rec = view.recording;
  if (!rec) return;
  const frames = rec.frames;
  const stride = rec.meta.stride;
  const last = Math.min(frames.length - 1, Math.floor(view.tick));
  const n = rec.meta.playerIds.length;
  const step = last > 360 ? 3 : 2;
  const list = view.frame.players;
  const w = view.width + 24;
  const h = view.height + 24;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // One path (one stroke) per team; a vertex is added only when the player has moved at least MIN_PX on screen, and a
  // run of vertices outside the canvas is skipped, so a standing lineman or an off-screen receiver costs nothing.
  for (let team = 0; team < 2; team++) {
    const want = team === 0 ? 'O' : 'D';
    let any = false;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const cur = list[i];
      if (!cur || cur.team !== want) continue;
      const k = i * stride;
      view.toScreen(frames[0].p[k], frames[0].p[k + 1], a);
      let px = a.x;
      let py = a.y;
      let pIn = px > -24 && py > -24 && px < w && py < h;
      let pen = false; // a moveTo for the current run has been issued
      for (let f = step; ; f += step) {
        const end = f > last;
        if (end) view.toScreen(cur.x, cur.y, a);
        else view.toScreen(frames[f].p[k], frames[f].p[k + 1], a);
        const dx = a.x - px;
        const dy = a.y - py;
        if (end || dx * dx + dy * dy >= TRAIL_MIN_PX2) {
          const inside = a.x > -24 && a.y > -24 && a.x < w && a.y < h;
          if (inside || pIn) {
            if (!pen) {
              ctx.moveTo(px, py);
              pen = true;
            }
            ctx.lineTo(a.x, a.y);
            any = true;
          } else pen = false;
          px = a.x;
          py = a.y;
          pIn = inside;
        }
        if (end) break;
      }
    }
    if (!any) continue;
    ctx.strokeStyle = team === 0 ? OVERLAY_COLORS.trailOff : OVERLAY_COLORS.trailDef;
    ctx.stroke();
  }
}

function drawManLines(ctx, view) {
  const asg = view.assignments;
  const list = view.frame.players;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = OVERLAY_COLORS.man;
  ctx.fillStyle = OVERLAY_COLORS.man;
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (d.team !== 'D') continue;
    const s = asg[d.id];
    if (!s || (s.type !== 'man' && s.type !== 'double' && s.type !== 'spy')) continue;
    const t = view.playerById(s.targetId || 'QB');
    if (!t) continue;
    view.toScreen(d.x, d.y, a);
    view.toScreen(t.x, t.y, b);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < view.markerRadius * 2.4) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const gap = view.markerRadius * 1.5;
    ctx.setLineDash(s.type === 'spy' ? [2, 4] : [6, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x + ux * gap, a.y + uy * gap);
    ctx.lineTo(b.x - ux * gap, b.y - uy * gap);
    ctx.stroke();
    ctx.setLineDash([]);
    arrowHead(ctx, a.x, a.y, b.x - ux * gap, b.y - uy * gap, 7);
  }
}

function zoneOf(s, view) {
  if (!s) return null;
  if (s.type === 'zone') return s;
  if (s.type === 'match' && typeof s.zone === 'string') {
    try {
      return makeZone(s.zone, { losX: view.losX, ballY: view.ballY, zoneParams: view.play.defense.zoneParams });
    } catch (err) {
      return null;
    }
  }
  if (s.type === 'blitz' && s.sim && s.dropTo) return zoneOf(s.dropTo, view);
  return null;
}

function clampX(x) {
  return x < 0 ? 0 : x > FIELD.LENGTH ? FIELD.LENGTH : x;
}

function clampY(y) {
  return y < 0 ? 0 : y > FIELD.WIDTH ? FIELD.WIDTH : y;
}

/** Static part of the zones overlay: shapes, outlines, landmark dots and labels (nothing here follows a player). */
function drawZoneShapes(ctx, view) {
  const asg = view.assignments;
  const list = view.frame.players;
  const inset = 0.35; // yards: neighbouring zones read as separate shapes
  ctx.lineJoin = 'round';
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (d.team !== 'D') continue;
    const s = asg[d.id];
    const zone = zoneOf(s, view);
    if (!zone) continue;
    const outline = zoneOutline(zone, view.losX, view.ballY);
    if (outline.length < 3) continue;
    const deep = typeof zone.zone === 'string' && isDeepZone(zone.zone);
    const match = s.type === 'match';
    let cxw = 0;
    let cyw = 0;
    for (let k = 0; k < outline.length; k++) {
      cxw += outline[k].x;
      cyw += outline[k].y;
    }
    cxw /= outline.length;
    cyw /= outline.length;
    ctx.beginPath();
    for (let k = 0; k < outline.length; k++) {
      const o = outline[k];
      const x = clampX(o.x + (o.x < cxw ? inset : -inset));
      const y = clampY(o.y + (o.y < cyw ? inset : -inset));
      view.toScreen(x, y, a);
      if (k === 0) ctx.moveTo(a.x, a.y);
      else ctx.lineTo(a.x, a.y);
    }
    ctx.closePath();
    ctx.fillStyle = deep ? OVERLAY_COLORS.zoneDeepFill : OVERLAY_COLORS.zoneUnderFill;
    ctx.fill();
    ctx.strokeStyle = deep ? OVERLAY_COLORS.zoneDeepLine : OVERLAY_COLORS.zoneUnderLine;
    ctx.lineWidth = 1.25;
    ctx.setLineDash(match ? [5, 4] : []);
    ctx.stroke();
    ctx.setLineDash([]);
    // Landmark: where the defender is dropping to.
    if (zone.landmark) {
      const lx = clampX(view.losX + zone.landmark.dx);
      const ly = clampY(view.ballY + zone.landmark.dy);
      view.toScreen(lx, ly, a);
      ctx.beginPath();
      ctx.arc(a.x, a.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = deep ? OVERLAY_COLORS.zoneDeepLine : OVERLAY_COLORS.zoneUnderLine;
      ctx.fill();
      if (view.zoom >= 6.5 && typeof zone.zone === 'string') {
        ctx.font = `600 ${Math.max(9, Math.min(11.5, view.zoom * 0.95)).toFixed(1)}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = OVERLAY_COLORS.zoneText;
        ctx.fillText((match ? 'Match: ' : '') + zoneLabel(zone.zone), a.x, a.y - 5);
      }
    }
  }
}

/** Per-frame part of the zones overlay: the faint line that ties each zone defender to his landmark. */
function drawZoneTethers(ctx, view) {
  const asg = view.assignments;
  const list = view.frame.players;
  ctx.lineWidth = 1;
  for (let pass = 0; pass < 2; pass++) {
    // One path per colour (deep, then underneath) instead of one stroke per defender.
    let any = false;
    ctx.beginPath();
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      if (d.team !== 'D') continue;
      const zone = zoneOf(asg[d.id], view);
      if (!zone || !zone.landmark) continue;
      const deep = typeof zone.zone === 'string' && isDeepZone(zone.zone);
      if (deep !== (pass === 0)) continue;
      view.toScreen(clampX(view.losX + zone.landmark.dx), clampY(view.ballY + zone.landmark.dy), a);
      view.toScreen(d.x, d.y, b);
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(a.x, a.y);
      any = true;
    }
    if (!any) continue;
    ctx.strokeStyle = pass === 0 ? 'rgba(125,180,255,0.28)' : 'rgba(242,205,90,0.28)';
    ctx.stroke();
  }
}

const zoneKey = [null, 0, 0, null, null];
/** The zone shapes change with the assignments, the ball spot and the zone tuning - not with the players. */
function zonesStaticKey(view) {
  zoneKey[0] = view.assignments;
  zoneKey[1] = view.losX;
  zoneKey[2] = view.ballY;
  zoneKey[3] = view.play.defense.zoneParams;
  zoneKey[4] = view.recording || view.play;
  return zoneKey;
}

const routeKey = [null, null];
/** Route paths are a function of the play on screen and of which player is selected. */
function routesStaticKey(view) {
  routeKey[0] = view.play;
  routeKey[1] = view.selection.playerId;
  return routeKey;
}

function drawVelocity(ctx, view) {
  const list = view.frame.players;
  ctx.lineWidth = 1.75;
  ctx.lineCap = 'round';
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.speed < 0.6) continue;
    const col = p.team === 'D' ? OVERLAY_COLORS.velDef : OVERLAY_COLORS.velOff;
    view.toScreen(p.x, p.y, a);
    view.toScreen(p.x + p.vx * 0.4, p.y + p.vy * 0.4, b);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 3) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const start = view.markerRadius * (p.team === 'D' ? 1.45 : 1.1);
    if (len <= start + 2) continue;
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(a.x + ux * start, a.y + uy * start);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    arrowHead(ctx, a.x, a.y, b.x + ux * 4, b.y + uy * 4, 6.5);
  }
}

/** Register the foundation overlays. Called once from main.js before the first render. */
export function registerBasicOverlays() {
  registerOverlay({ id: 'zones', label: 'Coverage zones', group: 'Defense', defaultOn: true, order: 10, draw: drawZoneTethers, staticKey: zonesStaticKey, drawStatic: drawZoneShapes });
  registerOverlay({ id: 'man', label: 'Man lines', group: 'Defense', defaultOn: true, order: 20, draw: drawManLines });
  registerOverlay({ id: 'routes', label: 'Routes', group: 'Offense', defaultOn: true, order: 30, staticKey: routesStaticKey, drawStatic: drawRoutes });
  registerOverlay({ id: 'trails', label: 'Movement trails', group: 'Movement', defaultOn: true, order: 40, modes: ['replay'], draw: drawTrails });
  registerOverlay({ id: 'velocity', label: 'Velocity vectors', group: 'Movement', defaultOn: false, order: 50, layer: 'over', modes: ['replay'], draw: drawVelocity });
}
