// Route library (SPEC section 3). Templates are authored RECEIVER-RELATIVE:
//   d = depth in yards downfield of the LINE OF SCRIMMAGE (negative = behind it),
//   l = lateral yards from the receiver's alignment, INSIDE (toward the ball) positive, OUTSIDE (toward his sideline) negative.
// resolveRoute() converts a template to the contract Route: points {dx,dy} in the field frame RELATIVE TO THE PLAYER'S
// ALIGNMENT SPOT (+dx downfield, +dy toward the offense's left), taking the player's side of the ball into account.
//
// Point semantics: `cut` is how the runner changes direction AT that point ('sharp' = plant and redirect,
// 'round' = arc through it, 'speed' = rolling cut that keeps more speed); `speed` is the fraction of top speed used
// on the leg that ARRIVES at the point; `pause` (s) is a hold at the point before continuing.

import { FIELD, sideSign } from '../core/constants.js';

const DEG = Math.PI / 180;

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
}

// Leg defined by the angle turned away from straight downfield and the LATERAL distance covered.
function legW(d0, l0, angDeg, w, dir) {
  const a = Math.min(170, Math.max(10, angDeg)) * DEG;
  return [d0 + (w * Math.cos(a)) / Math.sin(a), l0 + dir * w];
}

// Leg defined by the angle turned away from straight downfield and its LENGTH.
function legLen(d0, l0, angDeg, length, dir) {
  const a = angDeg * DEG;
  return [d0 + length * Math.cos(a), l0 + dir * length * Math.sin(a)];
}

function outW(c, w) {
  return Math.max(0.5, Math.min(w, c.outRoom));
}

// Lateral end point of a route that crosses the formation: `w` yards past the ball, kept inside the far sideline.
function crossTo(c, w) {
  return Math.max(Math.min(c.ball + w, c.inRoom), Math.min(c.ball + 2, c.inRoom));
}

export const ROUTE_CATEGORIES = Object.freeze([
  { id: 'vertical', label: 'Vertical' },
  { id: 'inside', label: 'Inside breaking' },
  { id: 'outside', label: 'Outside breaking' },
  { id: 'returning', label: 'Returning' },
  { id: 'crossing', label: 'Crossing' },
  { id: 'double', label: 'Double moves' },
  { id: 'backfield', label: 'Backfield' },
  { id: 'situational', label: 'Situational' },
]);

// Template fields:
//   defaults {depth,width,breakAngle}  backDefaults (overrides when run from the backfield)
//   adjustable: which of depth / width / breakAngle change the shape
//   lateral: net lateral direction of the final point ('inside'|'outside'|'none') - used by tests and the UI
//   build(p, c) -> [[d, l, cut?, speed?, pause?], ...]     c = { ball, outRoom, inRoom, start, isBack }
//   opt(p, c)   -> { kind, alternatives:[ pts, pts... ] }  (full point lists, same frame as build)
const DEFS = [
  // ---------------------------------------------------------------- vertical
  {
    id: 'go', name: 'Go', category: 'vertical', stem: 'straight', afterEnd: 'continue', lateral: 'none',
    defaults: { depth: 40 }, adjustable: ['depth'],
    desc: (p) => `straight vertical release, full speed to ${p.depth} yards`,
    build: (p) => [[Math.min(12, p.depth * 0.4), 0, 'speed'], [p.depth, 0]],
  },
  {
    id: 'fade', name: 'Fade', category: 'vertical', stem: 'outside', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 35, width: 3.5 }, adjustable: ['depth', 'width'],
    desc: (p) => `outside release, fading ${p.width} yards toward the sideline while climbing to ${p.depth} yards`,
    build: (p, c) => {
      const w = outW(c, p.width);
      return [[3, -w * 0.4, 'round'], [12, -w, 'speed'], [Math.max(p.depth, 14), -w]];
    },
  },
  {
    id: 'seam', name: 'Seam', category: 'vertical', stem: 'straight', afterEnd: 'continue', lateral: 'none',
    defaults: { depth: 34, width: 1 }, adjustable: ['depth', 'width'],
    desc: (p) => `vertical up the seam to ${p.depth} yards, bending ${p.width} yard inside to the hash`,
    build: (p) => [[10, 0, 'speed'], [Math.max(p.depth, 12), p.width]],
  },
  {
    id: 'wheel', name: 'Wheel', category: 'vertical', stem: 'outside', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 28, width: 6 }, backDefaults: { width: 10 }, adjustable: ['depth', 'width'],
    desc: (p) => `flat release ${p.width} yards outside, then wheel up the sideline to ${p.depth} yards`,
    build: (p, c) => {
      const w = outW(c, p.width);
      if (c.isBack) return [[c.start + 1, -w * 0.45, 'round', 0.9], [-0.5, -w * 0.88, 'round'], [4, -w, 'round'], [Math.max(p.depth, 8), -w]];
      return [[1.5, -w * 0.5, 'round', 0.9], [5, -w, 'round'], [Math.max(p.depth, 8), -w]];
    },
  },
  // ---------------------------------------------------------------- inside breaking
  {
    id: 'slant', name: 'Slant', category: 'inside', stem: 'straight', afterEnd: 'continue', lateral: 'inside',
    defaults: { depth: 3, width: 8, breakAngle: 50 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard stem, sharp ${p.breakAngle}-degree break inside, ${p.width} yards across`,
    build: (p, c) => [[p.depth, 0, 'sharp'], legW(p.depth, 0, p.breakAngle, Math.min(p.width, c.inRoom), 1)],
  },
  {
    id: 'dig', name: 'Dig', category: 'inside', stem: 'straight', afterEnd: 'continue', lateral: 'inside',
    defaults: { depth: 15, width: 14, breakAngle: 90 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard vertical stem, sharp ${p.breakAngle}-degree break inside, ${p.width} yards across the middle`,
    build: (p, c) => [[p.depth, 0, 'sharp'], legW(p.depth, 0, p.breakAngle, Math.min(p.width, c.inRoom), 1)],
  },
  {
    id: 'post', name: 'Post', category: 'inside', stem: 'straight', afterEnd: 'continue', lateral: 'inside',
    defaults: { depth: 12, width: 10, breakAngle: 40 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard stem, ${p.breakAngle}-degree break toward the goalposts`,
    build: (p, c) => [[p.depth, 0, 'sharp'], legW(p.depth, 0, p.breakAngle, Math.min(p.width, c.inRoom), 1)],
  },
  {
    id: 'skinny_post', name: 'Skinny Post', category: 'inside', stem: 'straight', afterEnd: 'continue', lateral: 'inside',
    defaults: { depth: 12, width: 5, breakAngle: 18 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard stem, thin ${p.breakAngle}-degree speed cut inside the safety`,
    build: (p, c) => [[p.depth, 0, 'speed'], legW(p.depth, 0, p.breakAngle, Math.min(p.width, c.inRoom), 1)],
  },
  {
    id: 'glance', name: 'Glance', category: 'inside', stem: 'straight', afterEnd: 'continue', lateral: 'inside',
    defaults: { depth: 8, width: 5, breakAngle: 25 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard stem, ${p.breakAngle}-degree glance inside behind the linebackers`,
    build: (p, c) => [[p.depth, 0, 'speed'], legW(p.depth, 0, p.breakAngle, Math.min(p.width, c.inRoom), 1)],
  },
  // ---------------------------------------------------------------- outside breaking
  {
    id: 'out', name: 'Out', category: 'outside', stem: 'straight', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 10, width: 8, breakAngle: 95 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard stem, sharp ${p.breakAngle}-degree break to the sideline`,
    build: (p, c) => [[p.depth, 0, 'sharp'], legW(p.depth, 0, p.breakAngle, outW(c, p.width), -1)],
  },
  {
    id: 'corner', name: 'Corner', category: 'outside', stem: 'straight', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 12, width: 9, breakAngle: 45 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard stem, ${p.breakAngle}-degree break to the back pylon`,
    build: (p, c) => [[p.depth, 0, 'sharp'], legW(p.depth, 0, p.breakAngle, outW(c, p.width), -1)],
  },
  {
    id: 'speed_out', name: 'Speed Out', category: 'outside', stem: 'straight', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 5, width: 8 }, adjustable: ['depth', 'width'],
    desc: (p) => `rolling speed cut at ${p.depth} yards, flat to the sideline without gearing down`,
    build: (p, c) => {
      const w = outW(c, p.width);
      return [[p.depth - 1.5, 0, 'round'], [p.depth, -Math.min(2, w * 0.4), 'speed'], [p.depth, -w]];
    },
  },
  {
    id: 'sail', name: 'Sail', category: 'outside', stem: 'straight', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 12, width: 10, breakAngle: 60 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard stem, rounded ${p.breakAngle}-degree break sailing to the sideline between flat and deep defenders`,
    build: (p, c) => [[p.depth, 0, 'round'], legW(p.depth, 0, p.breakAngle, outW(c, p.width), -1)],
  },
  // ---------------------------------------------------------------- returning
  {
    id: 'curl', name: 'Curl', category: 'returning', stem: 'straight', afterEnd: 'settle', lateral: 'inside',
    defaults: { depth: 12, width: 2.5, breakAngle: 150 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard stem, plant and curl back ${p.width} yards inside toward the quarterback`,
    build: (p) => [[p.depth, 0, 'sharp'], [...legLen(p.depth, 0, p.breakAngle, p.width, 1), 'round', 0.7]],
  },
  {
    id: 'hitch', name: 'Hitch', category: 'returning', stem: 'straight', afterEnd: 'settle', lateral: 'inside',
    defaults: { depth: 6, width: 1.5, breakAngle: 160 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `${p.depth}-yard stem, stop and turn back to the ball`,
    build: (p) => [[p.depth, 0, 'sharp'], [...legLen(p.depth, 0, p.breakAngle, p.width, 1), 'round', 0.6]],
  },
  {
    id: 'comeback', name: 'Comeback', category: 'returning', stem: 'straight', afterEnd: 'settle', lateral: 'outside',
    defaults: { depth: 16, width: 4, breakAngle: 140 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `sell vertical to ${p.depth} yards, plant and come back ${p.width} yards toward the sideline`,
    build: (p, c) => {
      const e = legLen(p.depth, 0, p.breakAngle, p.width, -1);
      return [[p.depth, 0, 'sharp'], [e[0], Math.max(e[1], -Math.max(0.5, c.outRoom)), 'round', 0.8]];
    },
  },
  {
    id: 'stop', name: 'Stop', category: 'returning', stem: 'straight', afterEnd: 'stop', lateral: 'outside',
    defaults: { depth: 12, width: 2, breakAngle: 160 }, adjustable: ['depth', 'width', 'breakAngle'],
    desc: (p) => `sell the go to ${p.depth} yards, then stop on a dime and turn outside`,
    build: (p) => [[p.depth, 0, 'sharp'], [...legLen(p.depth, 0, p.breakAngle, p.width, -1), 'round', 0.6]],
  },
  // ---------------------------------------------------------------- crossing
  {
    id: 'drag', name: 'Drag', category: 'crossing', stem: 'inside', afterEnd: 'continue', lateral: 'inside', crossing: true,
    defaults: { depth: 2.5, width: 12 }, adjustable: ['depth', 'width'],
    desc: (p) => `flat inside release, dragging across the formation at ${p.depth} yards to ${p.width} yards past the ball`,
    build: (p, c) => {
      const x = crossTo(c, p.width);
      // at his depth before he reaches the ball (a crosser still climbing at the mesh point runs into the other one)
      const mid = Math.max(Math.min(2, x * 0.3) + 1.5, Math.min(c.ball - 2.5, x - 2));
      return mid < x - 1 ? [[p.depth * 0.6, Math.min(2, x * 0.3), 'round'], [p.depth, mid, 'round'], [p.depth, x]]
        : [[p.depth * 0.6, Math.min(2, x * 0.3), 'round'], [p.depth, x]];
    },
  },
  {
    id: 'shallow_cross', name: 'Shallow Cross', category: 'crossing', stem: 'inside', afterEnd: 'continue', lateral: 'inside', crossing: true,
    defaults: { depth: 5, width: 12 }, adjustable: ['depth', 'width'],
    desc: (p) => `inside release under the linebackers, gaining ground to ${p.depth} yards while crossing ${p.width} yards past the ball`,
    build: (p, c) => {
      const x = crossTo(c, p.width);
      const mid = Math.max(Math.min(2.5, x * 0.3) + 1.5, Math.min(c.ball - 2.5, x - 2));
      return mid < x - 1 ? [[Math.min(2, p.depth), Math.min(2.5, x * 0.3), 'round'], [p.depth, mid, 'round'], [p.depth, x]]
        : [[Math.min(2, p.depth), Math.min(2.5, x * 0.3), 'round'], [p.depth, x]];
    },
  },
  {
    id: 'deep_cross', name: 'Deep Cross', category: 'crossing', stem: 'straight', afterEnd: 'continue', lateral: 'inside', crossing: true,
    defaults: { depth: 16, width: 10 }, adjustable: ['depth', 'width'],
    desc: (p) => `6-yard stem, then a deep crosser climbing to ${p.depth} yards on the far side, ${p.width} yards past the ball`,
    build: (p, c) => [[Math.min(6, p.depth * 0.5), 0, 'speed'], [p.depth, crossTo(c, p.width)]],
  },
  {
    id: 'over', name: 'Over', category: 'crossing', stem: 'straight', afterEnd: 'continue', lateral: 'inside', crossing: true,
    defaults: { depth: 20, width: 14 }, adjustable: ['depth', 'width'],
    desc: (p) => `vertical push, then over the top of the linebackers to ${p.depth} yards at the far numbers`,
    build: (p, c) => {
      const x = crossTo(c, p.width);
      const mid = Math.min(Math.max(c.ball, 2), x - 2);
      return [[5, Math.min(0.5, mid), 'speed'], [p.depth - 3, mid, 'round'], [p.depth, x]];
    },
  },
  // ---------------------------------------------------------------- double moves
  {
    id: 'sluggo', name: 'Sluggo', category: 'double', stem: 'straight', afterEnd: 'continue', lateral: 'inside',
    defaults: { depth: 3, width: 3 }, adjustable: ['depth', 'width'],
    desc: (p) => `slant-and-go: ${p.depth}-yard stem, sell the slant ${p.width} yards inside, then break vertical`,
    build: (p, c) => {
      const s = legW(p.depth, 0, 50, Math.min(p.width, c.inRoom), 1);
      return [[p.depth, 0, 'sharp'], [s[0], s[1], 'sharp', 0.9], [s[0] + 28, s[1] + 0.5]];
    },
  },
  {
    id: 'post_corner', name: 'Post-Corner', category: 'double', stem: 'straight', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 10, width: 8 }, adjustable: ['depth', 'width'],
    desc: (p) => `${p.depth}-yard stem, three steps to the post, then break back to the corner`,
    build: (p, c) => {
      const w = outW(c, p.width);
      return [[p.depth, 0, 'sharp'], [p.depth + 4, 3, 'sharp', 0.95], [p.depth + 7 + w, -w]];
    },
  },
  {
    id: 'corner_post', name: 'Corner-Post', category: 'double', stem: 'straight', afterEnd: 'continue', lateral: 'inside',
    defaults: { depth: 10, width: 8 }, adjustable: ['depth', 'width'],
    desc: (p) => `${p.depth}-yard stem, three steps to the corner, then break back to the post`,
    build: (p, c) => {
      const o = outW(c, 3);
      const w = Math.min(p.width, c.inRoom);
      return [[p.depth, 0, 'sharp'], [p.depth + 4, -o, 'sharp', 0.95], [p.depth + 4 + o + w, w]];
    },
  },
  {
    id: 'out_and_up', name: 'Out-and-Up', category: 'double', stem: 'straight', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 5, width: 4 }, adjustable: ['depth', 'width'],
    desc: (p) => `${p.depth}-yard out for ${p.width} yards, then turn up the sideline`,
    build: (p, c) => {
      const w = outW(c, p.width);
      return [[p.depth, 0, 'sharp'], [p.depth, -w, 'sharp', 0.9], [p.depth + 26, -w]];
    },
  },
  // ---------------------------------------------------------------- backfield
  {
    id: 'swing', name: 'Swing', category: 'backfield', stem: 'outside', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: -1, width: 12 }, adjustable: ['depth', 'width'],
    desc: (p) => `bow out of the backfield ${p.width} yards wide, arriving at the line of scrimmage facing the quarterback`,
    build: (p, c) => {
      const w = outW(c, p.width);
      const s = Math.min(c.start, p.depth);
      return [[s - 0.6, -w * 0.3, 'round', 0.9], [(s + p.depth) / 2 - 0.3, -w * 0.72, 'round', 0.9], [p.depth, -w]];
    },
  },
  {
    id: 'texas', name: 'Texas', category: 'backfield', stem: 'outside', afterEnd: 'continue', lateral: 'none',
    defaults: { depth: 7, width: 5 }, adjustable: ['depth', 'width'],
    desc: (p) => `widen ${p.width} yards toward the flat, then break hard back inside to ${p.depth} yards over the ball`,
    build: (p, c) => {
      const w = outW(c, p.width);
      return [[1.5, -w, 'sharp', 0.9], [p.depth, -w + Math.max(1, p.depth - 1.5)]];
    },
  },
  {
    id: 'angle', name: 'Angle', category: 'backfield', stem: 'outside', afterEnd: 'continue', lateral: 'none',
    defaults: { depth: 4.5, width: 3.5 }, adjustable: ['depth', 'width'],
    desc: (p) => `quick ${p.width}-yard outside stem to the line, then angle back inside at ${p.depth} yards`,
    build: (p, c) => {
      const w = outW(c, p.width);
      return [[0.5, -w, 'sharp', 0.9], [p.depth, -w + Math.max(1, p.depth - 0.5)]];
    },
  },
  {
    id: 'flat', name: 'Flat', category: 'backfield', stem: 'outside', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 2, width: 7 }, backDefaults: { width: 10 }, adjustable: ['depth', 'width'],
    desc: (p) => `release flat to the sideline, ${p.width} yards wide at ${p.depth} yards`,
    build: (p, c) => {
      const w = outW(c, p.width);
      return [[c.isBack ? Math.min(-0.5, p.depth) : Math.min(1, p.depth), -w * 0.35, 'round'], [p.depth, -w]];
    },
  },
  {
    id: 'check_release', name: 'Check-and-Release', category: 'backfield', stem: 'outside', afterEnd: 'settle', lateral: 'outside',
    defaults: { depth: 3, width: 6.5 }, adjustable: ['depth', 'width'], releaseDelay: 0.9,
    desc: (p) => `scan for a blitzer first, then leak out ${p.width} yards wide to ${p.depth} yards as the checkdown`,
    build: (p, c) => {
      const w = outW(c, p.width);
      if (c.isBack) return [[Math.min(-2, c.start + 1.5), -w * 0.6, 'round', 0.8], [p.depth, -w, 'round', 0.85]]; // out around the tackle's set, not through it
      return [[Math.min(1, p.depth), -w * 0.3, 'round', 0.8], [p.depth, -w, 'round', 0.85]];
    },
  },
  // ---------------------------------------------------------------- situational
  {
    id: 'option', name: 'Option', category: 'situational', stem: 'straight', afterEnd: 'continue', lateral: 'inside',
    defaults: { depth: 6, width: 6 }, adjustable: ['depth', 'width'],
    desc: (p) => `${p.depth}-yard stem, then break in or out away from the nearest defender's leverage`,
    build: (p, c) => [[p.depth, 0, 'sharp'], [p.depth + 0.5, Math.min(p.width, c.inRoom)]],
    opt: (p, c) => ({
      kind: 'in_or_out',
      alternatives: [
        [[p.depth, 0, 'sharp'], [p.depth + 0.5, Math.min(p.width, c.inRoom)]],
        [[p.depth, 0, 'sharp'], [p.depth - 0.5, -outW(c, p.width)]],
      ],
    }),
  },
  {
    id: 'choice', name: 'Choice', category: 'situational', stem: 'straight', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 10, width: 7 }, adjustable: ['depth', 'width'],
    desc: (p) => `${p.depth}-yard stem, then out, curl or skinny post depending on the corner's cushion and leverage`,
    build: (p, c) => [[p.depth, 0, 'sharp'], [p.depth, -outW(c, p.width)]],
    opt: (p, c) => ({
      kind: 'choice',
      alternatives: [
        [[p.depth, 0, 'sharp'], [p.depth, -outW(c, p.width)]],
        [[p.depth, 0, 'sharp'], [p.depth - 2, 1.2, 'round', 0.7]],
        [[p.depth, 0, 'speed'], [p.depth + 14, Math.min(5, c.inRoom)]],
      ],
    }),
  },
  {
    id: 'whip', name: 'Whip', category: 'situational', stem: 'inside', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 3.5, width: 6 }, adjustable: ['depth', 'width'],
    desc: (p) => `slant in for three steps to ${p.depth} yards, then whip back out to the flat`,
    build: (p, c) => [[p.depth, 3, 'sharp', 0.9, 0.15], [p.depth - 0.5, -outW(c, p.width)]],
  },
  {
    id: 'pivot', name: 'Pivot', category: 'situational', stem: 'inside', afterEnd: 'continue', lateral: 'outside',
    defaults: { depth: 5, width: 5 }, adjustable: ['depth', 'width'],
    desc: (p) => `work inside to ${p.depth} yards as if sitting down, then pivot back outside`,
    build: (p, c) => [[p.depth, 4, 'sharp', 0.85, 0.2], [p.depth - 1, -outW(c, p.width)]],
  },
  {
    id: 'sit', name: 'Sit', category: 'situational', stem: 'inside', afterEnd: 'settle', lateral: 'inside',
    defaults: { depth: 5, width: 2 }, adjustable: ['depth', 'width'],
    desc: (p) => `push to ${p.depth} yards, ${p.width} yards inside, and sit in the open window (keep running against man)`,
    build: (p, c) => [[p.depth, Math.min(p.width, c.inRoom), 'sharp', 0.9]],
    opt: (p, c) => {
      const w = Math.min(p.width, c.inRoom);
      return {
        kind: 'sit_vs_zone',
        alternatives: [
          [[p.depth, w, 'sharp', 0.9]],
          [[p.depth, w, 'round', 0.9], [p.depth + 1, Math.max(crossTo(c, 6), w + 2)]],
        ],
      };
    },
  },
  {
    id: 'screen', name: 'Screen', category: 'situational', stem: 'outside', afterEnd: 'settle', lateral: 'outside',
    defaults: { depth: -1, width: 5 }, backDefaults: { width: 7 }, adjustable: ['depth', 'width'],
    desc: (p) => `stay behind the line and drift ${p.width} yards outside to set up the screen`,
    backReleaseDelay: 1.0,
    build: (p, c) => {
      const w = outW(c, p.width);
      if (c.isBack) return [[c.start + 0.5, -w * 0.3, 'round', 0.6], [p.depth - 0.5, -w, 'round', 0.8]];
      return [[Math.min(c.start, p.depth) - 1, -w * 0.4, 'round', 0.8], [p.depth, -w, 'round', 0.9]];
    },
  },
];

function freezeDef(t) {
  return Object.freeze({
    id: t.id,
    name: t.name,
    category: t.category,
    stem: t.stem,
    afterEnd: t.afterEnd,
    lateral: t.lateral,
    crossing: !!t.crossing,
    hasOption: typeof t.opt === 'function',
    defaults: Object.freeze({ depth: t.defaults.depth, width: t.defaults.width, breakAngle: t.defaults.breakAngle }),
    defaultDepth: t.defaults.depth,
    adjustable: Object.freeze(t.adjustable.slice()),
    releaseDelay: t.releaseDelay || 0,
  });
}

const DEF_BY_ID = {};
for (let i = 0; i < DEFS.length; i++) DEF_BY_ID[DEFS[i].id] = DEFS[i];

/** Public template metadata (no builder functions): [{id,name,category,stem,afterEnd,lateral,crossing,hasOption,defaults,defaultDepth,adjustable,releaseDelay}] */
export const ROUTE_TEMPLATES = Object.freeze(DEFS.map(freezeDef));
export const ROUTE_IDS = Object.freeze(DEFS.map((t) => t.id));

const META_BY_ID = {};
for (let i = 0; i < ROUTE_TEMPLATES.length; i++) META_BY_ID[ROUTE_TEMPLATES[i].id] = ROUTE_TEMPLATES[i];

function normId(id) {
  return String(id).trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function getRouteTemplate(id) {
  const k = normId(id);
  return Object.prototype.hasOwnProperty.call(META_BY_ID, k) ? META_BY_ID[k] : null;
}

/** Category id ('vertical', 'inside', ...) of a template id or of a resolved Route (by its name); 'custom' when unknown. */
export function routeCategory(routeOrId) {
  const id = routeOrId && typeof routeOrId === 'object' ? routeOrId.name : routeOrId;
  const t = getRouteTemplate(id);
  return t ? t.category : 'custom';
}

/** Templates, optionally filtered by category id. */
export function listRoutes(category) {
  if (category === undefined || category === null) return ROUTE_TEMPLATES.slice();
  return ROUTE_TEMPLATES.filter((t) => t.category === category);
}

function num(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** True when the player aligns as a back: off the line, at least 3 yards deep and inside the tackle box. */
export function isBackfieldAlign(player) {
  const a = player && player.align;
  if (!a) return false;
  return !player.onLine && a.dx <= -3 && Math.abs(a.dy) <= 4.5;
}

function routeParams(def, isBack, opts) {
  const d = def.defaults;
  const b = (isBack && def.backDefaults) || {};
  return {
    depth: r2(num(opts.depth, num(b.depth, d.depth))),
    width: r2(Math.max(0, num(opts.width, num(b.width, num(d.width, 0))))),
    breakAngle: r2(Math.min(170, Math.max(10, num(opts.breakAngle, num(d.breakAngle, 90))))),
  };
}

/**
 * Resolve a template for one player.
 * player: anything with align {dx,dy} (and onLine); opts:
 *   ballY       field y of the ball (default field centre) - used to keep routes in bounds and size crossers
 *   losX        optional field x of the LOS - when given, depth is clamped short of the back of the end zone
 *   depth, width, breakAngle   template parameter overrides (see template.adjustable)
 *   side        'L'|'R': which side counts as OUTSIDE (default: the player's own side; needed for a back directly
 *               behind the QB, or to release a back across the formation)
 *   releaseDelay, afterEnd, stem   Route field overrides
 * Returns a contract Route (+ `params` so editors can re-resolve it).
 */
export function resolveRoute(templateId, player, opts) {
  const o = opts || {};
  const def = DEF_BY_ID[normId(templateId)];
  if (!def) throw new Error(`Unknown route template "${templateId}"`);
  const align = (player && player.align) || { dx: 0, dy: 0 };
  const ballY = num(o.ballY, FIELD.CENTER_Y);
  const isBack = isBackfieldAlign(player);
  let outside = o.side === 'L' || o.side === 'R' ? o.side : null;
  if (!outside) outside = align.dy > 0.25 ? 'L' : align.dy < -0.25 ? 'R' : 'R';
  const inSign = -sideSign(outside); // field dy per unit of "inside" lateral
  const y0 = ballY + align.dy;
  const margin = 1.5;
  const c = {
    ball: -align.dy * inSign,
    outRoom: Math.max(0, (outside === 'L' ? FIELD.WIDTH - y0 : y0) - margin),
    inRoom: Math.max(0, (outside === 'L' ? y0 : FIELD.WIDTH - y0) - margin),
    start: align.dx,
    isBack,
  };
  const p = routeParams(def, isBack, o);
  const maxDx = typeof o.losX === 'number' ? FIELD.LENGTH - 1 - o.losX - align.dx : Infinity;
  const conv = (pts) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i];
      let dy = q[1] * inSign;
      const y = y0 + dy;
      if (y < 1) dy = 1 - y0;
      else if (y > FIELD.WIDTH - 1) dy = FIELD.WIDTH - 1 - y0;
      const pt = { dx: r2(Math.min(q[0] - align.dx, maxDx)), dy: r2(dy), cut: q[2] || 'sharp', speed: q[3] === undefined ? 1 : q[3] };
      if (q[4]) pt.pause = q[4];
      out.push(pt);
    }
    return out;
  };
  let option = null;
  if (def.opt) {
    const od = def.opt(p, c);
    option = { kind: od.kind, alternatives: od.alternatives.map(conv) };
  }
  const baseDelay = isBack && def.backReleaseDelay ? def.backReleaseDelay : def.releaseDelay || 0;
  return {
    name: def.id,
    points: conv(def.build(p, c)),
    releaseDelay: Math.max(0, num(o.releaseDelay, baseDelay)),
    stem: o.stem || def.stem,
    afterEnd: o.afterEnd || def.afterEnd,
    option,
    params: p,
  };
}

/** Total path length (yards) of a Route (from the alignment spot through every point), or of a points array. */
export function routeLength(route) {
  const pts = Array.isArray(route) ? route : route && route.points;
  if (!pts) return 0;
  let x = 0;
  let y = 0;
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    total += Math.hypot(pts[i].dx - x, pts[i].dy - y);
    x = pts[i].dx;
    y = pts[i].dy;
  }
  return total;
}

/** Deepest point of the route, in yards downfield of the alignment spot. */
export function routeMaxDepth(route) {
  const pts = route && route.points;
  let m = 0;
  if (pts) for (let i = 0; i < pts.length; i++) if (pts[i].dx > m) m = pts[i].dx;
  return m;
}

function mirrorPts(pts) {
  return pts.map((q) => {
    const out = { ...q };
    out.dy = q.dy === 0 ? 0 : -q.dy;
    return out;
  });
}

/** Left/right mirror of a Route (new object; dy flipped on every point and option alternative). An involution. */
export function mirrorRoute(route) {
  if (!route) return route;
  const out = { ...route, points: mirrorPts(route.points || []) };
  if (route.option) out.option = { ...route.option, alternatives: (route.option.alternatives || []).map(mirrorPts) };
  if (route.params) out.params = { ...route.params };
  return out;
}

function fmt(v) {
  return String(Math.round(v * 10) / 10);
}

/**
 * Plain-English description. Accepts a template id (with optional params {depth,width,breakAngle}) or a Route.
 * Custom (non-library) routes are described from their geometry.
 */
export function describeRoute(routeOrId, params) {
  const isObj = routeOrId && typeof routeOrId === 'object';
  const id = isObj ? routeOrId.name : routeOrId;
  const def = id === undefined || id === null ? undefined : DEF_BY_ID[normId(id)];
  if (def) {
    const src = (isObj ? routeOrId.params : params) || {};
    const p = routeParams(def, false, src);
    let text = `${def.name}: ${def.desc({ depth: fmt(p.depth), width: fmt(p.width), breakAngle: fmt(p.breakAngle) })}.`;
    if (isObj) {
      if (routeOrId.releaseDelay > 0) text += ` Delayed release ${fmt(routeOrId.releaseDelay)} s.`;
      if (routeOrId.option) text += ` Option route (${routeOrId.option.alternatives.length} alternatives).`;
    }
    return text;
  }
  if (isObj && Array.isArray(routeOrId.points)) {
    const n = routeOrId.points.length;
    return `${routeOrId.name || 'Custom'}: custom route, ${n} point${n === 1 ? '' : 's'}, ${fmt(routeLength(routeOrId))} yards long, max depth ${fmt(routeMaxDepth(routeOrId))} yards.`;
  }
  return 'Unknown route.';
}
