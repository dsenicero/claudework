// GRIDIRON LAB - whiteboard diagram of a play (feature "playbook"): the model, its projection and a canvas painter.
//
//   diagramModel(play)                  pure: who lines up where and which routes they run, in field yards
//   diagramProjection(model, w, h, pad) pure: yards -> pixels, offense attacking UP the picture (as in a playbook)
//   drawDiagram(ctx, model, rect, opts) paints it on any CanvasRenderingContext2D (thumbnails use thumb.js / SVG)
//
// A diagram shows the DESIGN only - alignments, assigned routes, motion paths and the coverage's alignment. It never
// shows a result. Everything in it is read from the PlayConfig.

import { FIELD } from '../../../core/constants.js';
import { playBounds } from '../../renderer/camera.js';

export const DIAGRAM_COLORS = Object.freeze({
  turf: '#1c5235',
  turfAlt: '#1f5a39',
  line: 'rgba(255,255,255,0.34)',
  los: '#4c8dff',
  firstDown: '#f2c230',
  route: '#f4f7fa',
  check: '#f2c230',
  motion: '#9fb0c2',
  offFill: '#eef2f6',
  offInk: '#0d1520',
  defFill: '#e8644e',
  defInk: '#ffffff',
  outside: '#0f2a1c',
});

function fin(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function pathFrom(x0, y0, pts) {
  const out = [{ x: x0, y: y0 }];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p && fin(p.dx) && fin(p.dy)) out.push({ x: x0 + p.dx, y: y0 + p.dy });
  }
  return out;
}

/**
 * -> { bounds: { x0, y0, x1, y1 }, losX, firstDownX, ballY,
 *      offense: [{ id, label, pos, x, y, role, center, route: [{ x, y }] | null, motion: [{ x, y }] | null }],
 *      defense: [{ id, label, pos, x, y, kind (assignment type or '') }] }
 * Routes start at the END of the motion path when the player motions (that is where he is at the snap).
 */
export function diagramModel(play) {
  const sit = play && play.situation ? play.situation : {};
  const losX = fin(sit.losX) ? sit.losX : 45;
  const ballY = fin(sit.ballY) ? sit.ballY : FIELD.CENTER_Y;
  const offense = [];
  const defense = [];
  const off = play && play.offense && Array.isArray(play.offense.players) ? play.offense.players : [];
  for (let i = 0; i < off.length; i++) {
    const p = off[i];
    if (!p || !p.align || !fin(p.align.dx) || !fin(p.align.dy)) continue;
    const x = losX + p.align.dx;
    const y = ballY + p.align.dy;
    let sx = x;
    let sy = y;
    let motion = null;
    if (p.motion && Array.isArray(p.motion.points) && p.motion.points.length > 0) {
      motion = pathFrom(x, y, p.motion.points);
      sx = motion[motion.length - 1].x;
      sy = motion[motion.length - 1].y;
    }
    const runs = (p.role === 'route' || p.role === 'check_release') && p.route && Array.isArray(p.route.points) && p.route.points.length > 0;
    offense.push({
      id: String(p.id), label: String(p.label || p.id), pos: String(p.pos || ''), x, y, role: String(p.role || ''), center: p.id === 'C',
      route: runs ? pathFrom(sx, sy, p.route.points) : null,
      motion,
    });
  }
  const def = play && play.defense && Array.isArray(play.defense.players) ? play.defense.players : [];
  for (let i = 0; i < def.length; i++) {
    const p = def[i];
    if (!p || !p.align || !fin(p.align.dx) || !fin(p.align.dy)) continue;
    defense.push({
      id: String(p.id), label: String(p.label || p.id), pos: String(p.pos || ''), x: losX + p.align.dx, y: ballY + p.align.dy,
      kind: p.assignment && typeof p.assignment.type === 'string' ? p.assignment.type : '',
    });
  }
  let bounds = { x0: losX - 9, y0: ballY - 14, x1: losX + 24, y1: ballY + 14 };
  try {
    if (off.length) bounds = playBounds(play);
  } catch { /* a damaged play keeps the default window */ }
  // Defenders and motion paths must be inside the picture too.
  const grow = (x, y) => {
    if (x < bounds.x0 + 1.5) bounds.x0 = x - 1.5;
    if (x > bounds.x1 - 1.5) bounds.x1 = x + 1.5;
    if (y < bounds.y0 + 1.5) bounds.y0 = y - 1.5;
    if (y > bounds.y1 - 1.5) bounds.y1 = y + 1.5;
  };
  bounds = { x0: bounds.x0, y0: bounds.y0, x1: bounds.x1, y1: bounds.y1 };
  for (const d of defense) grow(d.x, d.y);
  for (const o of offense) {
    grow(o.x, o.y);
    if (o.motion) for (const m of o.motion) grow(m.x, m.y);
    if (o.route) for (const r of o.route) grow(r.x, r.y);
  }
  bounds.y0 = Math.max(-1, bounds.y0);
  bounds.y1 = Math.min(FIELD.WIDTH + 1, bounds.y1);
  bounds.x0 = Math.max(-1, bounds.x0);
  bounds.x1 = Math.min(FIELD.LENGTH + 1, bounds.x1);
  const distance = fin(sit.distance) ? sit.distance : 10;
  return { bounds, losX, ballY, firstDownX: Math.min(FIELD.GOAL_FAR, losX + distance), offense, defense };
}

/**
 * Fit the model's window into w x h pixels (uniform scale, centred, `pad` px margin), attack direction UP:
 * field +x (downfield) is up, field +y is to the LEFT - the same picture as the app's "attack up" orientation.
 * -> { scale (px per yard), px(x, y) -> { x, y }, left, top, width, height (the window's rectangle in pixels) }
 */
export function diagramProjection(model, w, h, pad) {
  const m = fin(pad) ? pad : 0;
  const b = model.bounds;
  const spanAcross = Math.max(1, b.y1 - b.y0);
  const spanDeep = Math.max(1, b.x1 - b.x0);
  const scale = Math.max(0.01, Math.min((w - 2 * m) / spanAcross, (h - 2 * m) / spanDeep));
  const width = spanAcross * scale;
  const height = spanDeep * scale;
  const left = (w - width) / 2;
  const top = (h - height) / 2;
  return {
    scale, left, top, width, height,
    px: (x, y) => ({ x: left + (b.y1 - y) * scale, y: top + (b.x1 - x) * scale }),
  };
}

function arrowHead(ctx, ax, ay, bx, by, size) {
  const ang = Math.atan2(by - ay, bx - ax);
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(bx - Math.cos(ang - 0.45) * size, by - Math.sin(ang - 0.45) * size);
  ctx.lineTo(bx - Math.cos(ang + 0.45) * size, by - Math.sin(ang + 0.45) * size);
  ctx.closePath();
  ctx.fill();
}

/**
 * Paint a diagram into rect { x, y, w, h } of a 2D context.
 * opts: { pad (px), labels (default: when markers are big enough), defense (default true), background (default true) }
 * Returns the projection that was used.
 */
export function drawDiagram(ctx, model, rect, opts) {
  const o = opts || {};
  const C = DIAGRAM_COLORS;
  const proj = diagramProjection(model, rect.w, rect.h, fin(o.pad) ? o.pad : 0);
  const b = model.bounds;
  const s = proj.scale;
  const r = Math.max(3, Math.min(16, s * 0.85));
  const labels = o.labels === undefined ? r >= 7 : !!o.labels;
  const P = (x, y) => {
    const p = proj.px(x, y);
    return { x: rect.x + p.x, y: rect.y + p.y };
  };

  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  if (o.background !== false) {
    ctx.fillStyle = C.outside;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    // Turf: only the part of the window that is on the field, in 5-yard bands.
    const fx0 = Math.max(0, b.x0);
    const fx1 = Math.min(FIELD.LENGTH, b.x1);
    const fy0 = Math.max(0, b.y0);
    const fy1 = Math.min(FIELD.WIDTH, b.y1);
    for (let x = Math.floor(fx0 / 5) * 5; x < fx1; x += 5) {
      const a = P(Math.min(fx1, x + 5), fy1);
      const c = P(Math.max(fx0, x), fy0);
      ctx.fillStyle = Math.round(x / 5) % 2 === 0 ? C.turf : C.turfAlt;
      ctx.fillRect(a.x, a.y, c.x - a.x, c.y - a.y + 0.5);
    }
    ctx.strokeStyle = C.line;
    ctx.lineWidth = Math.max(1, s * 0.08);
    ctx.beginPath();
    for (let x = Math.ceil(fx0 / 5) * 5; x <= fx1; x += 5) {
      const a = P(x, fy1);
      const c = P(x, fy0);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
    }
    for (const y of [0, FIELD.WIDTH]) {
      if (y < b.y0 || y > b.y1) continue;
      const a = P(fx0, y);
      const c = P(fx1, y);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
    }
    ctx.stroke();
    // Hash marks every yard.
    ctx.beginPath();
    for (const y of [FIELD.HASH_R, FIELD.HASH_L]) {
      for (let x = Math.ceil(fx0); x <= fx1; x++) {
        const a = P(x, y - 0.33);
        const c = P(x, y + 0.33);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(c.x, c.y);
      }
    }
    ctx.lineWidth = Math.max(0.6, s * 0.05);
    ctx.stroke();
    const line = (x, color) => {
      const a = P(x, Math.min(FIELD.WIDTH, b.y1));
      const c = P(x, Math.max(0, b.y0));
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, s * 0.16);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
      ctx.stroke();
    };
    if (model.firstDownX > model.losX) line(model.firstDownX, C.firstDown);
    line(model.losX, C.los);
  }

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Motion paths (dashed), then routes.
  for (const p of model.offense) {
    if (!p.motion) continue;
    ctx.strokeStyle = C.motion;
    ctx.lineWidth = Math.max(1.2, s * 0.14);
    ctx.setLineDash([Math.max(3, s * 0.5), Math.max(3, s * 0.4)]);
    ctx.beginPath();
    for (let i = 0; i < p.motion.length; i++) {
      const q = P(p.motion[i].x, p.motion[i].y);
      if (i === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const p of model.offense) {
    if (!p.route || p.route.length < 2) continue;
    const color = p.role === 'check_release' ? C.check : C.route;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(1.4, s * 0.2);
    if (p.role === 'check_release') ctx.setLineDash([Math.max(4, s * 0.7), Math.max(3, s * 0.45)]);
    ctx.beginPath();
    let prev = null;
    let last = null;
    for (let i = 0; i < p.route.length; i++) {
      const q = P(p.route[i].x, p.route[i].y);
      if (i === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
      prev = last;
      last = q;
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (prev && last) arrowHead(ctx, prev.x, prev.y, last.x, last.y, Math.max(5, r * 0.95));
  }

  const font = (px) => `700 ${Math.max(6, Math.round(px))}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (o.defense !== false) {
    for (const d of model.defense) {
      const q = P(d.x, d.y);
      // Triangle pointing at the offense (down the picture).
      ctx.fillStyle = C.defFill;
      ctx.beginPath();
      ctx.moveTo(q.x, q.y + r * 1.05);
      ctx.lineTo(q.x - r, q.y - r * 0.8);
      ctx.lineTo(q.x + r, q.y - r * 0.8);
      ctx.closePath();
      ctx.fill();
      if (labels) {
        ctx.fillStyle = C.defInk;
        ctx.font = font(r * (d.label.length > 2 ? 0.62 : 0.78));
        ctx.fillText(d.label, q.x, q.y - r * 0.12);
      }
    }
  }
  for (const p of model.offense) {
    const q = P(p.x, p.y);
    ctx.fillStyle = C.offFill;
    ctx.strokeStyle = C.offInk;
    ctx.lineWidth = Math.max(1, r * 0.14);
    ctx.beginPath();
    if (p.center) ctx.rect(q.x - r * 0.9, q.y - r * 0.9, r * 1.8, r * 1.8);
    else ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (labels) {
      ctx.fillStyle = C.offInk;
      ctx.font = font(r * (p.label.length > 2 ? 0.7 : 0.95));
      ctx.fillText(p.label, q.x, q.y + r * 0.06);
    }
  }
  ctx.restore();
  return proj;
}
