// Pocket lab: a harness that runs ONLY the line play (plus kinematics and perception) on a real play, with a
// quarterback who takes his drop and holds the ball. It isolates protection / rush / pocket behaviour from the
// quarterback brain, the routes and the coverage (other subsystems), so the statistics here are about line play alone.

import { DT, OFFENSE_COUNT } from '../../src/core/constants.js';
import { defaultPlay, buildPlay, clonePlay, normalizePlay } from '../../src/offense/playbuilder.js';
import { createWorld } from '../../src/sim/world.js';
import { record } from '../../src/sim/perception.js';
import { integrate, arriveIntent, stopIntent } from '../../src/sim/kinematics.js';
import { init, updateBlockers, updateRushers, resolveEngagements } from '../../src/sim/linePlay.js';

export { defaultPlay, buildPlay, clonePlay, normalizePlay };

/** Deep-cloned play with edits applied: edit(play) may mutate the clone. */
export function playWith(base, edit) {
  const p = clonePlay(base || defaultPlay());
  if (edit) edit(p);
  return p;
}

export function offPlayer(play, id) {
  return play.offense.players.find((p) => p.id === id);
}

export function defPlayer(play, id) {
  return play.defense.players.find((p) => p.id === id);
}

/** Set attributes on a list of players (objects from the play). */
export function setAttrs(list, attrs) {
  for (const p of list) p.attrs = { ...p.attrs, ...attrs };
}

export function linemen(play) {
  return play.offense.players.filter((p) => p.pos === 'OL');
}

export function rushers(play) {
  return play.defense.players.filter((p) => p.assignment && (p.assignment.type === 'rush' || (p.assignment.type === 'blitz' && !p.assignment.sim)));
}

/**
 * A world ready for the pocket lab: line play initialised, phase 'live', the quarterback holding the ball.
 * opts: { seed, dropDepth (yd behind the line, default 7) }
 */
export function labWorld(play, opts = {}) {
  const w = createWorld(play, { seed: opts.seed ?? 1, record: false });
  init(w);
  w.lab = { dropDepth: opts.dropDepth ?? 7 };
  return w;
}

/** The lab quarterback: a straight drop to `dropDepth` behind the line, then he stands there holding the ball. */
export function dropBack(w, q) {
  if (q.state === 'down') return;
  const sx = Math.min(q.x, w.losX - w.lab.dropDepth);
  if (Math.abs(q.x - sx) > 0.05) arriveIntent(q, sx, q.homeY, q.d.maxSpeed * 0.75, 'backpedal', q.x + 10, q.y);
  else stopIntent(q, q.x + 10, q.y);
}

/** One tick of the lab loop (the engine's order, line play only). */
export function labStep(w, hooks) {
  record(w);
  const q = w.players[w.qb.idx];
  if (w.phase === 'presnap' && w.tick >= w.snapTick) {
    w.phase = 'live';
    w.ball.state = 'held';
    w.ball.carrier = q.idx;
  }
  if (w.phase !== 'presnap' && w.phase !== 'dead') {
    updateBlockers(w);
    if (hooks && hooks.qb) hooks.qb(w, q);
    else dropBack(w, q);
    updateRushers(w);
  }
  integrate(w);
  resolveEngagements(w);
  if (w.ball.state === 'held' && w.ball.carrier >= 0) {
    w.ball.x = w.players[w.ball.carrier].x;
    w.ball.y = w.players[w.ball.carrier].y;
  }
  if (hooks && hooks.after) hooks.after(w);
  if (w.dead) w.phase = 'dead';
  w.tick += 1;
  w.time = w.tick * DT;
}

/**
 * Run the lab for `seconds` (default 5) or until the sack. Returns
 * { world, tPressure (s | null), tSack (s | null), sacked, events, minFreeTime }.
 */
export function runLab(play, opts = {}) {
  const w = labWorld(play, opts);
  const ticks = Math.round((opts.seconds ?? 5) / DT);
  for (let k = 0; k < ticks && w.phase !== 'dead'; k++) labStep(w, opts.hooks);
  const st = w.stats;
  const sack = w.events.find((e) => e.type === 'sack');
  return {
    world: w,
    events: w.events,
    tPressure: st.pressureTick >= 0 ? (st.pressureTick - w.snapTick) * DT : null,
    tSack: sack ? sack.t : null,
    sacked: !!sack,
  };
}

/** Statistics over seeds 1..n: mean time to pressure (plays without pressure count as `cap`), sack rate, pressure rate. */
export function labStats(play, n = 40, opts = {}) {
  const cap = opts.seconds ?? 5;
  let sum = 0;
  let sacks = 0;
  let pressures = 0;
  let sackT = 0;
  const times = [];
  for (let seed = 1; seed <= n; seed++) {
    const r = runLab(play, { ...opts, seed });
    const t = r.tPressure === null ? cap : r.tPressure;
    times.push(t);
    sum += t;
    if (r.tPressure !== null) pressures++;
    if (r.sacked) {
      sacks++;
      sackT += r.tSack;
    }
  }
  return { mean: sum / n, sackRate: sacks / n, pressureRate: pressures / n, meanSack: sacks ? sackT / sacks : null, times };
}

export function idx(w, id) {
  return w.byId[id];
}

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export { OFFENSE_COUNT, DT };

/**
 * A one-on-one (or two-on-one) pass-rush rep carved out of the demo play: only `rusherId` rushes (every other
 * defender drops into a zone), `blockerId` has him man to man, and every other lineman is tied to a defender who is
 * not coming (strict man blocks never help) - unless listed in `helpers`, who are left free to double.
 * opts: { rusher: attrs, blocker: attrs, move: 'power' | 'finesse', helpers: [ids], edit(play) }
 */
export function duelPlay(rusherId = 'DT1', blockerId = 'C', opts = {}) {
  return playWith(defaultPlay(), (p) => {
    p.offense.protection.scheme = 'man';
    const idle = p.defense.players.filter((d) => d.id !== rusherId && d.pos !== 'DE' && d.pos !== 'DT').map((d) => d.id);
    for (const d of p.defense.players) {
      if (d.id === rusherId) {
        d.assignment = { ...d.assignment, type: 'rush' };
        if (opts.move) d.assignment.move = opts.move;
        if (opts.rusher) d.attrs = { ...d.attrs, ...opts.rusher };
      } else if (d.assignment.type === 'rush' || d.assignment.type === 'blitz') {
        d.assignment = { type: 'zone', zone: 'hook_m', fromLine: true };
      }
    }
    let k = 0;
    for (const o of p.offense.players) {
      if (o.id === blockerId) {
        o.block = { rule: 'man', targetId: rusherId };
        if (opts.blocker) o.attrs = { ...o.attrs, ...opts.blocker };
      } else if (o.pos === 'OL' && !(opts.helpers || []).includes(o.id)) {
        o.block = { rule: 'man', targetId: idle[k++ % idle.length] };
      } else if (o.role === 'check_release') o.role = 'route';
    }
    if (opts.edit) opts.edit(p);
  });
}

/**
 * Run a duel over seeds 1..n. Returns means: tWin (s to the rush_win, `cap` when the block held), winRate,
 * push (yd the blocker was driven toward his own goal line 1.5 s after the snap), blockWins (rate).
 */
export function duelStats(play, n = 30, opts = {}) {
  const cap = opts.seconds ?? 6;
  const blockerId = opts.blockerId ?? 'C';
  let tWin = 0;
  let wins = 0;
  let push = 0;
  let blockWins = 0;
  const times = [];
  for (let seed = 1; seed <= n; seed++) {
    const w = labWorld(play, { seed });
    const b = w.players[w.byId[blockerId]];
    const x0 = b.x;
    let pushed = null;
    const ticks = Math.round(cap / DT);
    for (let k = 0; k < ticks && w.phase !== 'dead'; k++) {
      labStep(w, opts.hooks);
      if (pushed === null && w.tick - w.snapTick >= 90) pushed = x0 - b.x;
    }
    const ev = w.events.find((e) => e.type === 'rush_win');
    const t = ev ? ev.t : cap;
    times.push(t);
    tWin += t;
    if (ev) wins++;
    if (w.events.some((e) => e.type === 'block_win')) blockWins++;
    push += pushed === null ? 0 : pushed;
  }
  return { tWin: tWin / n, winRate: wins / n, push: push / n, blockWins: blockWins / n, times };
}
