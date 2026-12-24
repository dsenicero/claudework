// GRIDIRON LAB - static field layer: turf, lines, hashes, numbers, end zones, line of scrimmage, first-down line.
//
// drawField(ctx, camera, opts) paints the whole layer into a 2D context that is already scaled to CSS pixels. The
// renderer calls it into an offscreen canvas and re-uses that bitmap until the camera (or the ball spot) changes.
// fieldMarks() is the pure geometry (yards), exported so tests can check the markings without a canvas.

import { FIELD, yardLine } from '../../core/constants.js';

export const FIELD_COLORS = Object.freeze({
  stage: '#0a0e13',
  apron: '#12301f',
  turfA: '#1f5a39',
  turfB: '#1b5033',
  endZone: '#16423a',
  endZoneText: 'rgba(255,255,255,0.20)',
  line: 'rgba(255,255,255,0.72)',
  lineSoft: 'rgba(255,255,255,0.42)',
  boundary: 'rgba(255,255,255,0.92)',
  number: 'rgba(255,255,255,0.46)',
  los: '#4c8dff',
  firstDown: '#f2c230',
  goalpost: '#e8c547',
});

/** Tick length (yards) of the 1-yd hash marks: 2 ft. */
export const HASH_LEN = 2 / 3;
/** Sideline ticks start 4 inches inside the boundary. */
export const SIDE_TICK_INSET = 4 / 36;

/**
 * Pure field geometry in yards.
 *   yardLines   [{ x, goal }]            every 5 yd from goal line to goal line (21 lines)
 *   ticks       [x]                      every whole yard between the goal lines that is not a 5-yd line (80)
 *   tickRows    [{ y0, y1 }]             the four rows of 1-yd ticks: both sidelines and both hash rows
 *   numbers     [{ x, value, toward }]   painted numbers 10..50..10; toward = -1 / +1 (direction arrow points at
 *                                        the nearer goal line), 0 at midfield
 *   numberRows  [{ y, flip }]            centre y of each row of numerals; flip = the row reads toward -x (the
 *                                        numerals' tops always face the middle of the field)
 */
export function fieldMarks() {
  const yardLines = [];
  const ticks = [];
  for (let x = FIELD.GOAL_NEAR; x <= FIELD.GOAL_FAR; x++) {
    if ((x - FIELD.GOAL_NEAR) % 5 === 0) yardLines.push({ x, goal: x === FIELD.GOAL_NEAR || x === FIELD.GOAL_FAR });
    else ticks.push(x);
  }
  const tickRows = [
    { y0: SIDE_TICK_INSET, y1: SIDE_TICK_INSET + HASH_LEN },
    { y0: FIELD.HASH_R - HASH_LEN / 2, y1: FIELD.HASH_R + HASH_LEN / 2 },
    { y0: FIELD.HASH_L - HASH_LEN / 2, y1: FIELD.HASH_L + HASH_LEN / 2 },
    { y0: FIELD.WIDTH - SIDE_TICK_INSET - HASH_LEN, y1: FIELD.WIDTH - SIDE_TICK_INSET },
  ];
  const numbers = [];
  for (let x = FIELD.GOAL_NEAR + 10; x <= FIELD.GOAL_FAR - 10; x += 10) {
    numbers.push({ x, value: yardLine(x), toward: x < FIELD.MIDFIELD_X ? -1 : x > FIELD.MIDFIELD_X ? 1 : 0 });
  }
  const half = FIELD.NUMBERS_HEIGHT / 2;
  const numberRows = [
    { y: FIELD.NUMBERS_R - half, flip: false },
    { y: FIELD.NUMBERS_L + half, flip: true },
  ];
  return { yardLines, ticks, tickRows, numbers, numberRows };
}

const MARKS = fieldMarks();
const scratch = { x: 0, y: 0 };
const mat = [0, 0, 0, 0, 0, 0];

function textAt(ctx, camera, x, y, angle, text, px, color, weight) {
  camera.worldToScreen(x, y, scratch);
  ctx.save();
  ctx.translate(scratch.x, scratch.y);
  ctx.rotate(angle);
  ctx.font = `${weight || 700} ${px.toFixed(1)}px system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function uprightAngle(a) {
  // Flip text that would be drawn upside-down on screen.
  let r = a;
  while (r > Math.PI) r -= 2 * Math.PI;
  while (r <= -Math.PI) r += 2 * Math.PI;
  if (r > Math.PI / 2 + 0.01 || r < -Math.PI / 2 - 0.01) r += Math.PI;
  return r;
}

function drawNumbers(ctx, camera) {
  const z = camera.zoom;
  if (z < 2.2) return;
  const px = FIELD.NUMBERS_HEIGHT * 1.42 * z;
  const along = camera.headingToScreen(0); // screen angle of world +x
  for (let r = 0; r < MARKS.numberRows.length; r++) {
    const row = MARKS.numberRows[r];
    const dir = row.flip ? -1 : 1; // reading direction along x
    const angle = along + (row.flip ? Math.PI : 0);
    for (let i = 0; i < MARKS.numbers.length; i++) {
      const n = MARKS.numbers[i];
      const tens = String(Math.floor(n.value / 10));
      textAt(ctx, camera, n.x - dir * 1.25, row.y, angle, tens, px, FIELD_COLORS.number);
      textAt(ctx, camera, n.x + dir * 1.25, row.y, angle, '0', px, FIELD_COLORS.number);
      if (n.toward !== 0 && z >= 4) {
        // Direction arrow: a small triangle beside the numeral on the goal-line side, pointing at that goal line.
        const ax = n.x + n.toward * 2.75;
        const ay = row.y + (row.flip ? -0.45 : 0.45);
        ctx.beginPath();
        camera.worldToScreen(ax + n.toward * 0.55, ay, scratch);
        ctx.moveTo(scratch.x, scratch.y);
        camera.worldToScreen(ax - n.toward * 0.15, ay + 0.32, scratch);
        ctx.lineTo(scratch.x, scratch.y);
        camera.worldToScreen(ax - n.toward * 0.15, ay - 0.32, scratch);
        ctx.lineTo(scratch.x, scratch.y);
        ctx.closePath();
        ctx.fillStyle = FIELD_COLORS.number;
        ctx.fill();
      }
    }
  }
}

/**
 * Paint the static field.
 * opts: { width, height (CSS px), losX, firstDownX, showLos (default true), endZoneNear, endZoneFar (labels) }
 */
export function drawField(ctx, camera, opts) {
  const o = opts || {};
  const W = FIELD.WIDTH;
  const L = FIELD.LENGTH;
  const z = camera.zoom;
  const px = 1 / z; // one CSS pixel in yards

  ctx.fillStyle = FIELD_COLORS.stage;
  ctx.fillRect(0, 0, o.width, o.height);

  ctx.save();
  camera.matrix(mat);
  ctx.transform(mat[0], mat[1], mat[2], mat[3], mat[4], mat[5]);

  // Apron and turf.
  ctx.fillStyle = FIELD_COLORS.apron;
  ctx.fillRect(-2.2, -2.2, L + 4.4, W + 4.4);
  for (let x = FIELD.GOAL_NEAR, i = 0; x < FIELD.GOAL_FAR; x += 5, i++) {
    ctx.fillStyle = i % 2 === 0 ? FIELD_COLORS.turfA : FIELD_COLORS.turfB;
    ctx.fillRect(x, 0, 5.02, W);
  }
  ctx.fillStyle = FIELD_COLORS.endZone;
  ctx.fillRect(0, 0, FIELD.GOAL_NEAR, W);
  ctx.fillRect(FIELD.GOAL_FAR, 0, L - FIELD.GOAL_FAR, W);

  // 5-yard lines (goal lines emphasised).
  ctx.lineCap = 'butt';
  ctx.strokeStyle = FIELD_COLORS.line;
  ctx.lineWidth = Math.max(0.11, 1 * px);
  ctx.beginPath();
  for (let i = 0; i < MARKS.yardLines.length; i++) {
    const yl = MARKS.yardLines[i];
    if (yl.goal) continue;
    ctx.moveTo(yl.x, 0);
    ctx.lineTo(yl.x, W);
  }
  ctx.stroke();
  ctx.strokeStyle = FIELD_COLORS.boundary;
  ctx.lineWidth = Math.max(0.3, 2.5 * px);
  ctx.beginPath();
  ctx.moveTo(FIELD.GOAL_NEAR, 0);
  ctx.lineTo(FIELD.GOAL_NEAR, W);
  ctx.moveTo(FIELD.GOAL_FAR, 0);
  ctx.lineTo(FIELD.GOAL_FAR, W);
  ctx.stroke();

  // 1-yard ticks at the sidelines and on both hash rows.
  if (z >= 3) {
    ctx.strokeStyle = z >= 6 ? FIELD_COLORS.line : FIELD_COLORS.lineSoft;
    ctx.lineWidth = Math.max(0.11, 1 * px);
    ctx.beginPath();
    for (let r = 0; r < MARKS.tickRows.length; r++) {
      const row = MARKS.tickRows[r];
      for (let i = 0; i < MARKS.ticks.length; i++) {
        ctx.moveTo(MARKS.ticks[i], row.y0);
        ctx.lineTo(MARKS.ticks[i], row.y1);
      }
    }
    // Short cross marks where the 5-yard lines meet the hashes.
    for (let i = 0; i < MARKS.yardLines.length; i++) {
      const x = MARKS.yardLines[i].x;
      if (MARKS.yardLines[i].goal) continue;
      ctx.moveTo(x - 0.35, FIELD.HASH_R);
      ctx.lineTo(x + 0.35, FIELD.HASH_R);
      ctx.moveTo(x - 0.35, FIELD.HASH_L);
      ctx.lineTo(x + 0.35, FIELD.HASH_L);
    }
    ctx.stroke();
  }

  // Boundary (sidelines and end lines).
  ctx.strokeStyle = FIELD_COLORS.boundary;
  ctx.lineWidth = Math.max(0.45, 3 * px);
  ctx.lineJoin = 'miter';
  ctx.strokeRect(0, 0, L, W);

  // Goal posts: the crossbar seen from above, just behind each end line.
  ctx.strokeStyle = FIELD_COLORS.goalpost;
  ctx.lineWidth = Math.max(0.28, 2.5 * px);
  ctx.beginPath();
  const gp = FIELD.GOALPOST_HALF_WIDTH;
  ctx.moveTo(-0.9, FIELD.CENTER_Y - gp);
  ctx.lineTo(-0.9, FIELD.CENTER_Y + gp);
  ctx.moveTo(L + 0.9, FIELD.CENTER_Y - gp);
  ctx.lineTo(L + 0.9, FIELD.CENTER_Y + gp);
  ctx.stroke();

  // Line of scrimmage and line to gain.
  if (o.showLos !== false && Number.isFinite(o.losX)) {
    if (Number.isFinite(o.firstDownX) && o.firstDownX < FIELD.GOAL_FAR - 0.01 && o.firstDownX > o.losX) {
      ctx.strokeStyle = FIELD_COLORS.firstDown;
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = Math.max(0.16, 2 * px);
      ctx.beginPath();
      ctx.moveTo(o.firstDownX, 0);
      ctx.lineTo(o.firstDownX, W);
      ctx.stroke();
    }
    ctx.strokeStyle = FIELD_COLORS.los;
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = Math.max(0.16, 2 * px);
    ctx.beginPath();
    ctx.moveTo(o.losX, 0);
    ctx.lineTo(o.losX, W);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  // Text is drawn in screen space (the world matrix mirrors y).
  drawNumbers(ctx, camera);
  if (z >= 2.2) {
    const across = camera.headingToScreen(Math.PI / 2); // screen angle of world +y
    const size = Math.min(5.2 * z, 0.13 * W * z);
    const spacing = `${(0.9 * z).toFixed(1)}px`;
    const canSpace = 'letterSpacing' in ctx;
    if (canSpace) ctx.letterSpacing = spacing;
    textAt(ctx, camera, FIELD.GOAL_NEAR / 2, FIELD.CENTER_Y, uprightAngle(across), o.endZoneNear || 'GRIDIRON', size, FIELD_COLORS.endZoneText, 800);
    textAt(ctx, camera, FIELD.GOAL_FAR + (L - FIELD.GOAL_FAR) / 2, FIELD.CENTER_Y, uprightAngle(across + Math.PI), o.endZoneFar || 'LAB', size, FIELD_COLORS.endZoneText, 800);
    if (canSpace) ctx.letterSpacing = '0px';
  }
}
