// Test helpers for the sim area: hand-built, contract-shaped Player / world objects (docs/ARCHITECTURE.md section 6)
// with derived stats from core derive(). No dependency on src/sim/world.js.

import { DT } from '../../src/core/constants.js';
import { resolveParams } from '../../src/core/params.js';
import { makeRng } from '../../src/core/rng.js';
import { makeAttrs, makeBody, derive } from '../../src/core/attributes.js';

/**
 * makePlayer({ idx, id, team, pos, archetype, attrs (overrides), body (overrides), x, y, heading, params })
 * -> contract-shaped Player with `d` derived. Unknown archetype -> all-50 attributes.
 */
export function makePlayer(opts = {}) {
  const idx = opts.idx ?? 0;
  const team = opts.team ?? (idx < 11 ? 'O' : 'D');
  const attrs = makeAttrs(opts.archetype ?? 'none', opts.attrs);
  const body = makeBody(opts.archetype ?? 'none', opts.body);
  const p = {
    idx,
    id: opts.id ?? `${team}${idx}`,
    team,
    pos: opts.pos ?? (team === 'O' ? 'WR' : 'CB'),
    label: opts.id ?? `${team}${idx}`,
    num: idx,
    name: `Test ${idx}`,
    attrs,
    body,
    d: null,
    x: opts.x ?? 30,
    y: opts.y ?? 26,
    vx: 0,
    vy: 0,
    heading: opts.heading ?? 0,
    speed: 0,
    state: opts.state ?? 'route',
    role: null,
    assignment: null,
    intent: { tx: opts.x ?? 30, ty: opts.y ?? 26, speed: 0, mode: 'stand' },
    brain: {},
    engagedWith: -1,
    balance: 1,
    fatigue: 0,
    stun: 0,
  };
  p.d = derive(p, opts.params ?? resolveParams());
  return p;
}

/** Player whose every attribute is `rating` except the given overrides. */
export function ratedPlayer(rating, overrides = {}, opts = {}) {
  const attrs = {};
  for (const k of Object.keys(makeAttrs('none'))) attrs[k] = rating;
  return makePlayer({ ...opts, attrs: { ...attrs, ...overrides } });
}

/** Minimal world around the given players (their idx is rewritten to the array position). */
export function makeWorld(players, opts = {}) {
  const byId = {};
  players.forEach((p, i) => {
    p.idx = i;
    byId[p.id] = i;
  });
  return {
    tick: 0,
    time: 0,
    snapTick: 0,
    phase: opts.phase ?? 'live',
    rng: makeRng(opts.seed ?? 1),
    play: null,
    P: resolveParams(opts.params),
    losX: 35,
    ballY: 26.6667,
    firstDownX: 45,
    players,
    byId,
    ball: { x: 35, y: 26.6667, z: 0.3, vx: 0, vy: 0, vz: 0, state: 'held', carrier: -1, throw: null },
    qb: { lookX: 45, lookY: 26.6667 },
    hist: null,
    events: [],
    result: null,
    recorder: null,
  };
}

/** A full 22-player world (11 offense then 11 defense), spread out so nobody overlaps. */
export function makeFullWorld(opts = {}) {
  const players = [];
  for (let i = 0; i < 22; i++) {
    const off = i < 11;
    players.push(makePlayer({
      idx: i,
      id: off ? (i === 0 ? 'QB' : `O${i}`) : `D${i - 11}`,
      pos: off ? (i === 0 ? 'QB' : 'WR') : 'CB',
      x: off ? 30 : 40,
      y: 4 + (i % 11) * 4,
      heading: off ? 0 : Math.PI,
      params: opts.params ? resolveParams(opts.params) : undefined,
    }));
  }
  return makeWorld(players, opts);
}

export function advanceTick(world) {
  world.tick += 1;
  world.time = world.tick * DT;
}

export function allFinite(p) {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.vx) && Number.isFinite(p.vy)
    && Number.isFinite(p.heading) && Number.isFinite(p.speed);
}
