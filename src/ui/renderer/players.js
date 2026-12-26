// GRIDIRON LAB - player markers and the ball.
//
// Offense: light discs (the center is a rounded square, as on a whiteboard). Defense: coral triangles whose tip points
// at the offense. Every marker carries the position label, a heading tick (the direction the player faces), the jersey
// number underneath once there is room, and optionally the name. Drawing happens in CSS-pixel screen space.

export const PLAYER_COLORS = Object.freeze({
  offFill: '#eef2f6',
  offStroke: '#0d1520',
  offText: '#0d1520',
  qbFill: '#ffffff',
  defFill: '#e8644e',
  defStroke: '#2b0d08',
  defText: '#ffffff',
  select: '#35d0ba',
  selectHalo: 'rgba(53,208,186,0.28)',
  caption: 'rgba(240,244,248,0.92)',
  captionHalo: 'rgba(8,12,16,0.78)',
  ball: '#9a5a2c',
  ballLace: '#f3ead9',
  shadow: 'rgba(0,0,0,0.38)',
});

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const pt = { x: 0, y: 0 };
const TWO_PI = Math.PI * 2;

/** Marker radius in CSS px for a zoom (px per yard): true to scale when zoomed in, never too small to read. */
export function markerRadius(zoom) {
  const r = zoom * 0.8;
  return r < 6.5 ? 6.5 : r > 15 ? 15 : r;
}

// Font strings are built once per (weight, size): setting ctx.font to the same string object again is cheap, building
// and parsing a new one for each of 22 markers every frame is not.
const fontCache = new Map();
function fontOf(weight, px) {
  const size = Math.round(px * 10);
  const key = weight * 10000 + size;
  let f = fontCache.get(key);
  if (f === undefined) {
    if (fontCache.size > 400) fontCache.clear();
    f = `${weight} ${(size / 10).toFixed(1)}px ${FONT}`;
    fontCache.set(key, f);
  }
  return f;
}

// ctx.font is only assigned when it changes inside one drawPlayers() call (the setter re-resolves the font).
let fontCtx = null;
let fontNow = '';
function setFont(ctx, f) {
  if (ctx === fontCtx && f === fontNow) return;
  ctx.font = f;
  fontCtx = ctx;
  fontNow = f;
}

function labelFont(label, r) {
  const n = label.length;
  const k = n <= 1 ? 1.12 : n === 2 ? 0.92 : 0.72;
  return fontOf(700, Math.max(6.5, r * k));
}

function haloText(ctx, text, x, y, fill) {
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = PLAYER_COLORS.captionHalo;
  ctx.lineJoin = 'round';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function drawOne(ctx, view, p, selected) {
  const cam = view.camera;
  cam.worldToScreen(p.x, p.y, pt);
  const sx = pt.x;
  const sy = pt.y;
  const r = view.markerRadius;
  if (sx < -40 || sy < -40 || sx > view.width + 40 || sy > view.height + 40) return false;
  const isDef = p.team === 'D';
  const face = cam.headingToScreen(p.heading);
  const down = p.state === 'down';
  ctx.globalAlpha = down ? 0.55 : 1;

  if (selected) {
    // Selection ring with a soft halo: two plain strokes (a canvas shadow blur costs a full blur pass per frame).
    ctx.beginPath();
    ctx.arc(sx, sy, r + (isDef ? 7 : 5), 0, TWO_PI);
    ctx.strokeStyle = PLAYER_COLORS.selectHalo;
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = PLAYER_COLORS.select;
    ctx.lineWidth = 2.25;
    ctx.stroke();
  }

  // Heading tick: a small wedge outside the marker pointing where the player faces.
  const reach = isDef ? r * 1.42 : r * 1.08;
  const cf = Math.cos(face);
  const sf = Math.sin(face);
  ctx.beginPath();
  ctx.moveTo(sx + cf * (reach + r * 0.52), sy + sf * (reach + r * 0.52));
  ctx.lineTo(sx + cf * reach - sf * r * 0.36, sy + sf * reach + cf * r * 0.36);
  ctx.lineTo(sx + cf * reach + sf * r * 0.36, sy + sf * reach - cf * r * 0.36);
  ctx.closePath();
  ctx.fillStyle = isDef ? PLAYER_COLORS.defFill : PLAYER_COLORS.offFill;
  ctx.strokeStyle = isDef ? PLAYER_COLORS.defStroke : PLAYER_COLORS.offStroke;
  ctx.lineWidth = 1;
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  if (isDef) {
    // Triangle with its tip toward the offense (world -x), sized so the label fits at the centroid.
    const a0 = cam.headingToScreen(Math.PI);
    const R = r * 1.38;
    for (let k = 0; k < 3; k++) {
      const a = a0 + (k * TWO_PI) / 3;
      const vx = sx + Math.cos(a) * R;
      const vy = sy + Math.sin(a) * R;
      if (k === 0) ctx.moveTo(vx, vy);
      else ctx.lineTo(vx, vy);
    }
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.fillStyle = PLAYER_COLORS.defFill;
    ctx.strokeStyle = PLAYER_COLORS.defStroke;
  } else {
    if (p.id === 'C') {
      const q = r * 0.9;
      const c = r * 0.28;
      ctx.moveTo(sx - q + c, sy - q);
      ctx.arcTo(sx + q, sy - q, sx + q, sy + q, c);
      ctx.arcTo(sx + q, sy + q, sx - q, sy + q, c);
      ctx.arcTo(sx - q, sy + q, sx - q, sy - q, c);
      ctx.arcTo(sx - q, sy - q, sx + q, sy - q, c);
      ctx.closePath();
    } else ctx.arc(sx, sy, r, 0, TWO_PI);
    ctx.fillStyle = p.pos === 'QB' ? PLAYER_COLORS.qbFill : PLAYER_COLORS.offFill;
    ctx.strokeStyle = PLAYER_COLORS.offStroke;
  }
  ctx.lineWidth = 1.5;
  ctx.fill();
  ctx.stroke();

  const label = p.label || p.id;
  setFont(ctx, labelFont(label, r));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isDef ? PLAYER_COLORS.defText : PLAYER_COLORS.offText;
  ctx.fillText(label, sx, sy + r * 0.06);

  // Captions under the marker: jersey number, then the optional name.
  if (r >= 9.5 || view.showNames || selected) {
    let cy = sy + (isDef ? r * 1.05 : r) + 3;
    ctx.textBaseline = 'top';
    if (p.num !== null && p.num !== undefined && (r >= 9.5 || selected)) {
      setFont(ctx, fontOf(600, Math.max(8.5, r * 0.72)));
      haloText(ctx, `#${p.num}`, sx, cy, PLAYER_COLORS.caption);
      cy += Math.max(8.5, r * 0.72) + 1;
    }
    if (view.showNames && p.name) {
      setFont(ctx, fontOf(500, Math.max(8.5, r * 0.7)));
      const parts = String(p.name).split(' ');
      haloText(ctx, parts[parts.length - 1], sx, cy, PLAYER_COLORS.caption);
    }
  }
  ctx.globalAlpha = 1;
  return true;
}

/** Draw all players of view.frame. Returns the number of markers drawn inside the viewport. */
export function drawPlayers(ctx, view) {
  const list = view.frame.players;
  const sel = view.selection.playerId;
  let drawn = 0;
  let selected = null;
  fontCtx = null; // whatever drew before may have changed ctx.font
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === sel) selected = list[i];
    else if (drawOne(ctx, view, list[i], false)) drawn++;
  }
  if (selected && drawOne(ctx, view, selected, true)) drawn++;
  fontCtx = null;
  return drawn;
}

/**
 * Draw the ball. Height cue: the shadow stays on the turf spot, the ball itself is lifted toward the top of the
 * screen and grows with z; a thin line ties them together while it is in the air.
 */
export function drawBall(ctx, view) {
  const b = view.frame.ball;
  const cam = view.camera;
  const zpx = view.zoom;
  cam.worldToScreen(b.x, b.y, pt);
  const gx = pt.x;
  const gy = pt.y;
  const z = b.z > 0 ? b.z : 0;
  const len = Math.max(5.5, zpx * 0.42) * (1 + z * 0.11);
  const wid = len * 0.62;
  let ang = cam.headingToScreen(b.heading);
  if (!Number.isFinite(ang)) ang = 0;
  const lift = z * zpx * 0.55;
  let bx = gx;
  let by = gy - lift;
  if (b.carrier >= 0 && view.frame.players[b.carrier]) {
    // Held: tuck the ball beside the carrier's marker instead of hiding the label.
    const c = view.frame.players[b.carrier];
    cam.worldToScreen(c.x, c.y, pt);
    const a = cam.headingToScreen(c.heading) + Math.PI / 2;
    bx = pt.x + Math.cos(a) * view.markerRadius * 0.95;
    by = pt.y + Math.sin(a) * view.markerRadius * 0.95;
  } else {
    ctx.beginPath();
    ctx.ellipse(gx, gy, len * 0.9 / (1 + z * 0.11) * (1 + z * 0.03), wid * 0.8 / (1 + z * 0.11) * (1 + z * 0.03), ang, 0, TWO_PI);
    ctx.fillStyle = PLAYER_COLORS.shadow;
    ctx.globalAlpha = 1 / (1 + z * 0.18);
    ctx.fill();
    ctx.globalAlpha = 1;
    if (lift > 3) {
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(bx, by);
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
  ctx.beginPath();
  ctx.ellipse(bx, by, len, wid, ang, 0, TWO_PI);
  ctx.fillStyle = PLAYER_COLORS.ball;
  ctx.strokeStyle = '#2a1608';
  ctx.lineWidth = 1.25;
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(bx - Math.cos(ang) * len * 0.45, by - Math.sin(ang) * len * 0.45);
  ctx.lineTo(bx + Math.cos(ang) * len * 0.45, by + Math.sin(ang) * len * 0.45);
  ctx.strokeStyle = PLAYER_COLORS.ballLace;
  ctx.lineWidth = 1;
  ctx.stroke();
}
