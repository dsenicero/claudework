// Test helpers for the after-the-catch area: small synthetic scenes built on a REAL world (world.createWorld of the
// default play), with everybody who is not part of the scene parked 'down' far away, and a minimal step loop that
// runs only perception, carrier, pursuit, kinematics and the engine's boundary rulings - so these tests do not depend
// on the other subsystems.

import { DT, FIELD, OFFENSE_COUNT } from '../../src/core/constants.js';
import { derive } from '../../src/core/attributes.js';
import { defaultPlay } from '../../src/offense/playbuilder.js';
import { createWorld } from '../../src/sim/world.js';
import { init as initPerception, record } from '../../src/sim/perception.js';
import { integrate } from '../../src/sim/kinematics.js';
import { endPlay } from '../../src/sim/events.js';
import { update as updateCarrier } from '../../src/sim/carrier.js';
import { update as updatePursuit, resolveTackles } from '../../src/sim/pursuit.js';

const ATTR_KEYS = Object.keys(defaultPlay().offense.players[0].attrs);

/** Every attribute = rating, then the overrides. */
export function rated(rating, overrides) {
  const a = {};
  for (const k of ATTR_KEYS) a[k] = rating;
  return { ...a, ...(overrides || {}) };
}

function place(world, p, spec) {
  if (spec.attrs) p.attrs = { ...p.attrs, ...spec.attrs };
  if (spec.body) p.body = { ...p.body, ...spec.body };
  if (spec.pos) p.pos = spec.pos;
  p.fatigue = spec.fatigue || 0;
  p.d = derive(p, world.P, { fatigue: p.fatigue });
  p.x = spec.x;
  p.y = spec.y;
  p.vx = spec.vx || 0;
  p.vy = spec.vy || 0;
  p.speed = Math.hypot(p.vx, p.vy);
  p.heading = spec.heading !== undefined ? spec.heading : p.speed > 0.1 ? Math.atan2(p.vy, p.vx) : p.team === 'O' ? 0 : Math.PI;
  p.state = spec.state || (p.team === 'O' ? 'route' : 'zone');
  p.stun = 0;
  p.balance = 1;
  p.engagedWith = -1;
  p.brain = {};
  // until his brain takes over he keeps doing what he was doing: running on along his velocity
  p.intent = p.speed > 0.1
    ? { tx: p.x + p.vx * 3, ty: p.y + p.vy * 3, speed: p.speed, mode: 'run', faceX: undefined, faceY: undefined, arrive: false }
    : { tx: p.x, ty: p.y, speed: 0, mode: 'stand', faceX: undefined, faceY: undefined, arrive: false };
}

/**
 * scene({ seed, carrier: { x, y, vx, vy, attrs, body, pos, heading, fatigue }, defenders: [same...],
 *         teammates: [same...], returner: false, qb: false, situation, params, firstDownX })
 * -> world in phase 'after_catch' ('return' when `returner`: the carrier is then defender 11 and `defenders` are
 * offensive players; 'live' with world.qb.scramble when `qb`: the carrier is the quarterback).
 * world.scene = { carrier: idx, defenders: [idx], teammates: [idx] }.
 */
export function scene(opts) {
  const o = opts || {};
  const play = defaultPlay(o.situation ? { situation: o.situation } : undefined);
  if (o.params) play.params = { ...(play.params || {}), ...o.params };
  const world = createWorld(play, { seed: o.seed === undefined ? 1 : o.seed, record: false });
  const players = world.players;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    p.state = 'down';
    p.x = 2 + (i % 11) * 0.9;
    p.y = i < OFFENSE_COUNT ? 2 : 51;
    p.vx = 0;
    p.vy = 0;
    p.speed = 0;
  }
  const ret = !!o.returner;
  let ci;
  if (o.carrier.id !== undefined) ci = world.byId[o.carrier.id];
  else if (ret) ci = OFFENSE_COUNT;
  else if (o.qb) ci = world.qb.idx;
  else ci = world.eligible[0];
  const oppFree = [];
  const mateFree = [];
  for (let i = 0; i < players.length; i++) {
    if (i === ci || i === world.qb.idx) continue;
    if (i < OFFENSE_COUNT === ci < OFFENSE_COUNT) mateFree.push(i);
    else oppFree.push(i);
  }
  place(world, players[ci], o.carrier);
  players[ci].state = 'carrier';
  const defenders = [];
  for (const spec of o.defenders || []) {
    // a named player (spec.id) or the next free one: defensive backs first (their bodies), then linebackers
    let idx;
    if (spec.id !== undefined) {
      idx = world.byId[spec.id];
      oppFree.splice(oppFree.indexOf(idx), 1);
    } else idx = oppFree.pop();
    place(world, players[idx], spec);
    defenders.push(idx);
  }
  const teammates = [];
  for (const spec of o.teammates || []) {
    const idx = mateFree.pop();
    place(world, players[idx], spec);
    players[idx].state = 'block';
    teammates.push(idx);
  }
  world.tick = 120;
  world.time = world.tick * DT;
  const c = players[ci];
  const b = world.ball;
  b.state = 'held';
  b.carrier = ci;
  b.x = c.x;
  b.y = c.y;
  b.z = 1.1;
  if (o.qb) {
    world.phase = 'live';
    world.qb.scramble = true;
  } else {
    world.phase = ret ? 'return' : 'after_catch';
    world.stats.throwTick = 60;
    // where the ball came from: the receiver's eyes are still back there right after the catch
    world.stats.throwX = o.throwFrom ? o.throwFrom.x : ret ? c.x - 25 : world.losX - 6;
    world.stats.throwY = o.throwFrom ? o.throwFrom.y : world.ballY;
    world.stats.catchTick = world.tick - 1;
    world.stats.catchX = c.x;
    world.stats.catchY = c.y;
    world.stats.catcherIdx = ci;
    if (ret) world.stats.interceptedByIdx = ci;
  }
  if (typeof o.firstDownX === 'number') world.firstDownX = o.firstDownX;
  initPerception(world);
  const sp = Math.hypot(c.vx, c.vy);
  const gd = ci < OFFENSE_COUNT ? 1 : -1;
  world.scene = { carrier: ci, defenders, teammates, startX: c.x, startY: c.y, dirX: sp > 0.1 ? c.vx / sp : gd, dirY: sp > 0.1 ? c.vy / sp : 0 };
  return world;
}

/** One tick of the after-the-catch loop (see the header). Returns the world. */
export function miniStep(world, opts) {
  if (world.phase === 'dead') return world;
  const o = opts || {};
  record(world);
  if (!o.noCarrier && world.phase !== 'live') updateCarrier(world);
  if (o.carrierBrain) o.carrierBrain(world);
  if (!o.noPursuit) updatePursuit(world);
  integrate(world);
  const b = world.ball;
  const c = world.players[b.carrier];
  b.x = c.x;
  b.y = c.y;
  resolveTackles(world);
  if (!world.dead) {
    const off = c.idx < OFFENSE_COUNT;
    if (c.y <= 0 || c.y >= FIELD.WIDTH || c.x <= 0 || c.x >= FIELD.LENGTH) endPlay(world, 'out_of_bounds', { x: c.x, y: c.y });
    else if ((off && c.x >= FIELD.GOAL_FAR) || (!off && c.x <= FIELD.GOAL_NEAR)) endPlay(world, 'touchdown', { x: c.x, y: c.y });
  }
  if (world.dead) {
    world.phase = 'dead';
    world.endX = c.x;
    world.endY = c.y;
  }
  world.tick += 1;
  world.time = world.tick * DT;
  return world;
}

/** Run the mini loop until the play is dead or `maxTicks` have passed. Returns { reason, gain, ticks, endX, endY }. */
export function runScene(world, maxTicks, opts) {
  const limit = maxTicks || 900;
  let n = 0;
  while (world.phase !== 'dead' && n < limit) {
    miniStep(world, opts);
    n++;
  }
  const c = world.players[world.scene.carrier];
  const dir = c.idx < OFFENSE_COUNT ? 1 : -1;
  return { reason: world.dead ? world.dead.reason : 'running', gain: (c.x - world.scene.startX) * dir, ticks: n, endX: c.x, endY: c.y };
}

/**
 * carrierBrain for miniStep({ noCarrier: true, carrierBrain: runStraight }): a "dumb" carrier who keeps running flat
 * out along the direction he had when the scene was built (pure pursuit-geometry tests).
 */
export function runStraight(world) {
  const c = world.players[world.scene.carrier];
  const sc = world.scene;
  c.intent.tx = c.x + sc.dirX * 20;
  c.intent.ty = c.y + sc.dirY * 20;
  c.intent.speed = c.d.maxSpeed;
  c.intent.mode = 'run';
  c.intent.arrive = false;
}

export function eventsOf(world, type) {
  return world.events.filter((e) => e.type === type);
}

export function allFinite(world) {
  for (const p of world.players) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.vx) || !Number.isFinite(p.vy) || !Number.isFinite(p.heading) || !Number.isFinite(p.speed)) return false;
    const it = p.intent;
    if (it && (!Number.isFinite(it.tx) || !Number.isFinite(it.ty) || !Number.isFinite(it.speed))) return false;
  }
  return true;
}
