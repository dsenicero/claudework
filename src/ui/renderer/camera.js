// GRIDIRON LAB - field camera (pure math, no DOM).
//
// World frame (docs/ARCHITECTURE.md section 1): x 0..120 along the field (offense attacks +x), y 0..53.33 across it,
// +y is the offense's LEFT. Screen frame: CSS pixels, origin top-left of the canvas, +y down.
//
//   rotation = 0        offense attacks RIGHT, its left sideline is at the top of the screen
//   rotation = -PI/2    offense attacks UP, its left sideline is on the left of the screen
//
//   sx = vw/2 + ox + zoom * ( cos(r) * (x - cx) + sin(r) * (y - cy) )
//   sy = vh/2 + oy + zoom * ( sin(r) * (x - cx) - cos(r) * (y - cy) )
//
// (ox, oy) is the centre of the un-obscured part of the viewport relative to the canvas centre: `setInsets` tells the
// camera how much of the canvas is covered (a mobile bottom sheet), so "fit" centres the field in what is visible.
// `zoom` is CSS pixels per yard. `version` increases on every change: the renderer keys its cached field layer on it.

import { FIELD } from '../../core/constants.js';

export const ROT_RIGHT = 0;
export const ROT_UP = -Math.PI / 2;
export const ZOOM_MAX = 64;
export const ZOOM_MIN_FACTOR = 0.6; // of the whole-field fit

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function easeInOut(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function shortestAngle(from, to) {
  let d = to - from;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/** 'right' | 'up' for a viewport: portrait screens attack up, landscape attack right. */
export function autoOrientation(vw, vh) {
  return vh > vw * 1.05 ? 'up' : 'right';
}

/** Resolve the store's ui.fieldOrientation ('auto' | 'right' | 'up') for a viewport. */
export function resolveOrientation(setting, vw, vh) {
  return setting === 'right' || setting === 'up' ? setting : autoOrientation(vw, vh);
}

export function rotationFor(orientation) {
  return orientation === 'up' ? ROT_UP : ROT_RIGHT;
}

/**
 * createCamera({ cx, cy, zoom, rotation, vw, vh }) -> camera object. All methods mutate the camera in place and bump
 * `version` when something visible changed.
 */
export function createCamera(init) {
  const o = init || {};
  const cam = {
    cx: Number.isFinite(o.cx) ? o.cx : FIELD.LENGTH / 2,
    cy: Number.isFinite(o.cy) ? o.cy : FIELD.WIDTH / 2,
    zoom: Number.isFinite(o.zoom) ? o.zoom : 8,
    rotation: Number.isFinite(o.rotation) ? o.rotation : ROT_RIGHT,
    vw: Number.isFinite(o.vw) ? o.vw : 800,
    vh: Number.isFinite(o.vh) ? o.vh : 450,
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
    version: 1,
    anim: null,
  };

  let cosR = Math.cos(cam.rotation);
  let sinR = Math.sin(cam.rotation);

  function touch() {
    cosR = Math.cos(cam.rotation);
    sinR = Math.sin(cam.rotation);
    cam.version++;
  }

  function ox() {
    return (cam.insets.left - cam.insets.right) / 2;
  }

  function oy() {
    return (cam.insets.top - cam.insets.bottom) / 2;
  }

  /** World -> screen (CSS px). Writes {x, y} into `out` (allocated when omitted). */
  cam.worldToScreen = function worldToScreen(x, y, out) {
    const r = out || { x: 0, y: 0 };
    const dx = x - cam.cx;
    const dy = y - cam.cy;
    r.x = cam.vw / 2 + ox() + cam.zoom * (cosR * dx + sinR * dy);
    r.y = cam.vh / 2 + oy() + cam.zoom * (sinR * dx - cosR * dy);
    return r;
  };

  /** Screen (CSS px) -> world. */
  cam.screenToWorld = function screenToWorld(sx, sy, out) {
    const r = out || { x: 0, y: 0 };
    const u = (sx - cam.vw / 2 - ox()) / cam.zoom;
    const v = (sy - cam.vh / 2 - oy()) / cam.zoom;
    r.x = cam.cx + cosR * u + sinR * v;
    r.y = cam.cy + sinR * u - cosR * v;
    return r;
  };

  /** Screen-space angle (radians, canvas convention: clockwise from +x) of a world heading. */
  cam.headingToScreen = function headingToScreen(heading) {
    // World direction (cos h, sin h) maps to screen (cosR cos h + sinR sin h, sinR cos h - cosR sin h).
    return Math.atan2(sinR * Math.cos(heading) - cosR * Math.sin(heading), cosR * Math.cos(heading) + sinR * Math.sin(heading));
  };

  /** Canvas 2D matrix [a, b, c, d, e, f] of the world -> screen transform (multiply by the DPR yourself). */
  cam.matrix = function matrix(out) {
    const m = out || [0, 0, 0, 0, 0, 0];
    m[0] = cam.zoom * cosR;
    m[1] = cam.zoom * sinR;
    m[2] = cam.zoom * sinR;
    m[3] = -cam.zoom * cosR;
    m[4] = cam.vw / 2 + ox() - m[0] * cam.cx - m[2] * cam.cy;
    m[5] = cam.vh / 2 + oy() - m[1] * cam.cx - m[3] * cam.cy;
    return m;
  };

  cam.setViewport = function setViewport(vw, vh) {
    const w = Math.max(1, vw);
    const h = Math.max(1, vh);
    if (w === cam.vw && h === cam.vh) return false;
    cam.vw = w;
    cam.vh = h;
    touch();
    return true;
  };

  cam.setInsets = function setInsets(insets) {
    const n = insets || {};
    const t = Math.max(0, n.top || 0);
    const r = Math.max(0, n.right || 0);
    const b = Math.max(0, n.bottom || 0);
    const l = Math.max(0, n.left || 0);
    const cur = cam.insets;
    if (cur.top === t && cur.right === r && cur.bottom === b && cur.left === l) return false;
    cam.insets = { top: t, right: r, bottom: b, left: l };
    touch();
    return true;
  };

  /** Visible width / height (viewport minus insets), never below 40 px. */
  cam.visibleSize = function visibleSize() {
    return {
      w: Math.max(40, cam.vw - cam.insets.left - cam.insets.right),
      h: Math.max(40, cam.vh - cam.insets.top - cam.insets.bottom),
    };
  };

  /** Zoom at which the whole field (plus `pad` yards around it) fits the visible area for a rotation. */
  cam.fitZoom = function fitZoom(x0, y0, x1, y1, rotation) {
    const rot = rotation === undefined ? cam.rotation : rotation;
    const c = Math.abs(Math.cos(rot));
    const s = Math.abs(Math.sin(rot));
    const w = Math.max(1e-6, x1 - x0);
    const h = Math.max(1e-6, y1 - y0);
    const spanX = c * w + s * h; // screen-horizontal extent in yards
    const spanY = s * w + c * h;
    const vis = cam.visibleSize();
    return Math.min(vis.w / spanX, vis.h / spanY);
  };

  cam.minZoom = function minZoom() {
    return cam.fitZoom(0, 0, FIELD.LENGTH, FIELD.WIDTH) * ZOOM_MIN_FACTOR;
  };

  function clampState(s) {
    s.zoom = clamp(s.zoom, cam.minZoom(), ZOOM_MAX);
    s.cx = clamp(s.cx, -5, FIELD.LENGTH + 5);
    s.cy = clamp(s.cy, -5, FIELD.WIDTH + 5);
    return s;
  }

  /** Target state { cx, cy, zoom, rotation } that frames the world rectangle (pad in yards). */
  cam.frameRect = function frameRect(x0, y0, x1, y1, pad, rotation) {
    const p = Number.isFinite(pad) ? pad : 0;
    const rot = rotation === undefined ? cam.rotation : rotation;
    const ax0 = x0 - p;
    const ay0 = y0 - p;
    const ax1 = x1 + p;
    const ay1 = y1 + p;
    return {
      cx: (ax0 + ax1) / 2,
      cy: (ay0 + ay1) / 2,
      zoom: clamp(cam.fitZoom(ax0, ay0, ax1, ay1, rot), 0.5, ZOOM_MAX),
      rotation: rot,
    };
  };

  /** Target state for the full-field overview. */
  cam.frameField = function frameField(rotation) {
    return cam.frameRect(0, 0, FIELD.LENGTH, FIELD.WIDTH, 2.5, rotation);
  };

  /** Jump to a state (cancels any animation). Missing fields keep their value. */
  cam.set = function set(target) {
    const t = target || {};
    cam.anim = null;
    const before = cam.cx + ',' + cam.cy + ',' + cam.zoom + ',' + cam.rotation;
    if (Number.isFinite(t.rotation)) cam.rotation = t.rotation;
    if (Number.isFinite(t.cx)) cam.cx = t.cx;
    if (Number.isFinite(t.cy)) cam.cy = t.cy;
    if (Number.isFinite(t.zoom)) cam.zoom = t.zoom;
    clampState(cam);
    if (before !== cam.cx + ',' + cam.cy + ',' + cam.zoom + ',' + cam.rotation) touch();
    return cam;
  };

  /** Animate to a state over `ms` (ease in-out). `now` is the clock in ms (performance.now() in the UI). */
  cam.animateTo = function animateTo(target, ms, now) {
    const t = target || {};
    const to = {
      cx: Number.isFinite(t.cx) ? t.cx : cam.cx,
      cy: Number.isFinite(t.cy) ? t.cy : cam.cy,
      zoom: Number.isFinite(t.zoom) ? t.zoom : cam.zoom,
      rotation: Number.isFinite(t.rotation) ? t.rotation : cam.rotation,
    };
    if (!(ms > 0)) return cam.set(to);
    cam.anim = {
      t0: Number.isFinite(now) ? now : 0,
      ms,
      from: { cx: cam.cx, cy: cam.cy, zoom: cam.zoom, rotation: cam.rotation },
      to,
      dRot: shortestAngle(cam.rotation, to.rotation),
    };
    return cam;
  };

  /** Advance a running animation. Returns true while the camera is (still) animating. */
  cam.update = function update(now) {
    const a = cam.anim;
    if (!a) return false;
    const k = clamp((now - a.t0) / a.ms, 0, 1);
    const e = easeInOut(k);
    cam.cx = a.from.cx + (a.to.cx - a.from.cx) * e;
    cam.cy = a.from.cy + (a.to.cy - a.from.cy) * e;
    // Zoom interpolates geometrically so a 2x change feels even from start to end.
    cam.zoom = a.from.zoom * Math.pow(a.to.zoom / a.from.zoom, e);
    cam.rotation = a.from.rotation + a.dRot * e;
    if (k >= 1) {
      cam.rotation = a.to.rotation;
      cam.anim = null;
    }
    touch();
    return cam.anim !== null;
  };

  cam.isAnimating = function isAnimating() {
    return cam.anim !== null;
  };

  /** Multiply the zoom by `factor` keeping the world point under screen (sx, sy) fixed. */
  cam.zoomAt = function zoomAt(sx, sy, factor) {
    cam.anim = null;
    const z0 = cam.zoom;
    const z1 = clamp(z0 * factor, cam.minZoom(), ZOOM_MAX);
    if (z1 === z0) return false;
    const u = sx - cam.vw / 2 - ox();
    const v = sy - cam.vh / 2 - oy();
    const k = 1 / z0 - 1 / z1;
    cam.cx += (cosR * u + sinR * v) * k;
    cam.cy += (sinR * u - cosR * v) * k;
    cam.zoom = z1;
    clampState(cam);
    touch();
    return true;
  };

  /** Pan by a screen-space delta in CSS px (dragging the field right moves the camera left). */
  cam.panBy = function panBy(dsx, dsy) {
    if (dsx === 0 && dsy === 0) return false;
    cam.anim = null;
    cam.cx -= (cosR * dsx + sinR * dsy) / cam.zoom;
    cam.cy -= (sinR * dsx - cosR * dsy) / cam.zoom;
    clampState(cam);
    touch();
    return true;
  };

  /** Centre on a world point (follow modes call this every frame; no version bump when nothing moved). */
  cam.centerOn = function centerOn(x, y, lerp) {
    const k = Number.isFinite(lerp) ? clamp(lerp, 0, 1) : 1;
    const nx = cam.cx + (x - cam.cx) * k;
    const ny = cam.cy + (y - cam.cy) * k;
    if (Math.abs(nx - cam.cx) < 1e-4 && Math.abs(ny - cam.cy) < 1e-4) return false;
    cam.cx = nx;
    cam.cy = ny;
    clampState(cam);
    touch();
    return true;
  };

  /** Plain snapshot { cx, cy, zoom, rotation } (for tests and persistence). */
  cam.snapshot = function snapshot() {
    return { cx: cam.cx, cy: cam.cy, zoom: cam.zoom, rotation: cam.rotation };
  };

  return cam;
}

/**
 * World rectangle { x0, y0, x1, y1 } that frames a play: every player's alignment, the route stems and a slice of
 * field in front of the line. Pure function of the PlayConfig.
 */
export function playBounds(play) {
  const losX = play.situation.losX;
  const ballY = play.situation.ballY;
  let x0 = losX - 9;
  let x1 = losX + 24;
  let y0 = ballY - 14;
  let y1 = ballY + 14;
  const off = play.offense.players;
  for (let i = 0; i < off.length; i++) {
    const p = off[i];
    const px = losX + p.align.dx;
    const py = ballY + p.align.dy;
    if (px < x0 + 2) x0 = px - 2;
    if (py < y0 + 3) y0 = py - 3;
    if (py > y1 - 3) y1 = py + 3;
    if (p.route && Array.isArray(p.route.points)) {
      for (let k = 0; k < p.route.points.length; k++) {
        const rx = px + p.route.points[k].dx;
        const ry = py + p.route.points[k].dy;
        if (rx > x1 - 2) x1 = rx + 2;
        if (ry < y0 + 2) y0 = ry - 2;
        if (ry > y1 - 2) y1 = ry + 2;
      }
    }
  }
  const def = play.defense.players;
  for (let i = 0; i < def.length; i++) {
    const p = def[i];
    const px = losX + p.align.dx;
    const py = ballY + p.align.dy;
    if (px > x1 - 3) x1 = px + 3;
    if (py < y0 + 3) y0 = py - 3;
    if (py > y1 - 3) y1 = py + 3;
  }
  x1 = Math.min(x1, losX + 42); // a go route should not zoom the whole view out
  return {
    x0: clamp(x0, -1, FIELD.LENGTH), y0: clamp(y0, -1.5, FIELD.WIDTH),
    x1: clamp(x1, 0, FIELD.LENGTH + 1), y1: clamp(y1, 0, FIELD.WIDTH + 1.5),
  };
}
