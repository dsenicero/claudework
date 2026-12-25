// catch.js: the contested-catch model on small synthetic worlds (exact balls, placed players) and on real plays.

import test from 'node:test';
import assert from 'node:assert/strict';

import { FIELD } from '../../src/core/constants.js';
import {
  catchRadius, reachTop, canReach, canPlayBall, catchProbability, classifyThrowMiss, feetInBounds, interceptionPosFactor,
  MIN_FLIGHT_TICKS, JUMP_PREP_TICKS, CONTEST_RADIUS,
} from '../../src/sim/catch.js';
import { runPlayLight, createWorld, step } from '../../src/sim/engine.js';
import { defaultPlay } from '../../src/offense/playbuilder.js';
import { makeBallWorld, setAttrs, place, hold, throwTo, flyOut, lastOf, count, QB, WR, WR2, DB, DL } from './helpers.js';

const QB_Y = 26.67;
const N = 300;

/**
 * Run the same exact throw over n seeds. setup(w) places the players (before the ball is handed back), thr(w) throws.
 * -> { catch, int, inc, drop, pbu, tip } counts (catch / int / inc partition the n plays; drop / pbu / tip count plays
 * in which that event happened).
 */
function tally(n, setup, thr, opts) {
  const w = makeBallWorld(opts || {});
  const t = { catch: 0, int: 0, inc: 0, drop: 0, pbu: 0, tip: 0, n, world: w };
  for (let s = 1; s <= n; s++) {
    setup(w);
    hold(w, s * 7919 + 13);
    thr(w);
    const types = flyOut(w);
    if (w.ball.state === 'held') {
      if (w.ball.carrier < 11) t.catch++;
      else t.int++;
    } else t.inc++;
    if (types.includes('drop')) t.drop++;
    if (types.includes('pbu')) t.pbu++;
    if (types.includes('tip')) t.tip++;
  }
  return t;
}

const openReceiver = (attrs) => (w) => {
  setAttrs(w, WR, { cth: 80, cit: 70, ctc: 70, ...attrs });
  place(w, WR, 45, QB_Y, { id: 'X' });
};
const toReceiver = (o) => (w) => throwTo(w, 45, QB_Y, { targetIdx: WR, ...o });

test('reach volume: hands reach grows with the time a player has tracked the ball; canReach / canPlayBall agree with it', () => {
  const w = makeBallWorld({});
  const p = place(w, WR, 45, QB_Y);
  const d = p.d;
  assert.ok(catchRadius(p, 0) < catchRadius(p, 0.1));
  assert.ok(catchRadius(p, 0.1) < catchRadius(p, 0.3));
  assert.equal(catchRadius(p, 0.3), d.catchRadius, 'fully extended after ~0.22 s');
  assert.equal(catchRadius(p), d.catchRadius, 'no time given = all the time he needs');
  assert.ok(catchRadius(p, 0) <= d.bodyRadius + 0.1 + 1e-9, 'no time: the ball has to hit him in the body');
  assert.ok(reachTop(p, 0) < d.standingReach, 'no time: shoulder height');
  assert.ok(reachTop(p, 0.15) >= d.standingReach - 0.05 && reachTop(p, 0.15) < d.jumpReach, 'arms up, not yet in the air');
  assert.ok(Math.abs(reachTop(p, 0.08 + JUMP_PREP_TICKS / 60) - d.jumpReach) < 1e-9, 'top of the jump');
  assert.equal(reachTop(p), d.jumpReach);
  // taller / longer arms reach higher and wider
  const tall = setAttrs(w, WR2, {}, { heightIn: 78, armIn: 35 });
  const small = setAttrs(w, WR, {}, { heightIn: 69, armIn: 30 });
  assert.ok(reachTop(tall) > reachTop(small) + 0.2);
  assert.ok(catchRadius(tall) > catchRadius(small));

  assert.equal(canReach(p, 45.5, QB_Y, 1.4), true);
  assert.equal(canReach(p, 45 + p.d.catchRadius + 0.05, QB_Y, 1.4), false);
  assert.equal(canReach(p, 45, QB_Y, p.d.jumpReach + 0.05), false);
  assert.equal(canReach(p, 45, QB_Y, 0.05), false, 'a ball on the turf is not catchable');
  const out = {};
  assert.equal(canPlayBall(w, WR, 45.5, QB_Y, 1.4, undefined, out), true);
  assert.ok(Math.abs(out.dist - 0.5) < 1e-9 && out.ok === true && out.frac > 0 && out.frac < 1);
  assert.equal(canPlayBall(w, WR, 45.9, QB_Y, 1.4, 0), false, 'outstretched needs time');
  assert.equal(canPlayBall(w, WR, 45.9, QB_Y, 1.4, 0.4), true);
  assert.equal(canPlayBall(w, WR, 45.2, QB_Y, p.d.jumpReach - 0.05, 0.05), false, 'so does a jump');
  assert.equal(canPlayBall(w, WR, 45.2, QB_Y, p.d.jumpReach - 0.05, 0.5), true);
  assert.ok(MIN_FLIGHT_TICKS >= 1 && CONTEST_RADIUS > 0);
});

test('tipReachScale widens / narrows what a defender can reach (and only a defender)', () => {
  const big = makeBallWorld({ params: { tipReachScale: 1.5 } });
  const small = makeBallWorld({ params: { tipReachScale: 0.5 } });
  for (const w of [big, small]) {
    place(w, DB, 40, QB_Y);
    place(w, WR, 45, QB_Y);
  }
  const r = big.players[DB].d.catchRadius;
  assert.equal(canPlayBall(big, DB, 40 + r * 1.3, QB_Y, 1.4), true);
  assert.equal(canPlayBall(small, DB, 40 + r * 0.7, QB_Y, 1.4), false);
  assert.equal(canPlayBall(small, DB, 40 + r * 0.4, QB_Y, 1.4), true);
  const rr = big.players[WR].d.catchRadius;
  assert.equal(canPlayBall(big, WR, 45 + rr * 1.1, QB_Y, 1.4), false, 'receivers are not scaled');
  assert.equal(canPlayBall(small, WR, 45 + rr * 0.9, QB_Y, 1.4), true);
});

test('catchProbability is pure and moves with placement, ball speed, traffic, rain and catching attributes', () => {
  const w = makeBallWorld({});
  setAttrs(w, WR, { cth: 80, cit: 60, ctc: 60 });
  place(w, WR, 45, QB_Y);
  const rng0 = w.rng.s;
  const ev0 = w.events.length;
  const ball = { x: 45, y: QB_Y, z: 1.4, vx: 18, vy: 0, vz: -2 };
  const snap = JSON.stringify(w.players[WR]) + JSON.stringify(w.ball);
  const base = catchProbability(w, WR, ball);
  assert.equal(catchProbability(w, WR, 45, QB_Y, 1.4, 18, 0, -2), base, 'positional form (SUBSYSTEMS 7.8) = ball-state form');
  const g = {};
  assert.equal(catchProbability(w, WR, 45, QB_Y, 1.4, 18, 0, -2, g), base);
  assert.equal(g.prob, base);
  assert.equal(g.placement, 'in his frame');
  assert.ok(g.offset < 1e-9 && g.height === 1.4 && g.relSpeed > 18 && g.contest === 0 && g.handsOn === 0);
  assert.ok(base > 0.93, `a clean ball in the frame: ${base}`);

  const at = (o, ctx) => catchProbability(w, WR, { ...ball, ...o }, ctx);
  // placement: outstretched, high, low, and behind a moving receiver are all harder
  const r = w.players[WR].d.catchRadius;
  assert.ok(at({ y: QB_Y + 0.9 * r }) < base - 0.1, 'fingertips');
  assert.ok(at({ y: QB_Y + 0.6 * r }) > at({ y: QB_Y + 0.95 * r }));
  assert.ok(at({ z: w.players[WR].d.jumpReach - 0.1 }) < base - 0.1, 'top of the jump');
  assert.ok(at({ z: 0.3 }) < base - 0.1, 'shoe-top');
  place(w, WR, 45, QB_Y, { vx: 0, vy: 8 });
  const front = at({ y: QB_Y + 0.7 });
  const behind = at({ y: QB_Y - 0.7 });
  assert.ok(behind < front - 0.05, `behind him ${behind} vs in front ${front}`);
  const gb = { timeAvailable: 1 };
  at({ y: QB_Y - 0.9 }, gb);
  assert.equal(gb.placement, 'behind him');
  place(w, WR, 45, QB_Y);
  // pace: a rocket is harder than a soft ball; no time to react is harder still
  assert.ok(at({ vx: 30 }) < at({ vx: 15 }));
  assert.ok(at({}, { timeAvailable: 0.05 }) < at({}, { timeAvailable: 0.5 }) - 0.2);
  // rain
  const wet = makeBallWorld({ play: { situation: { weather: { windX: 0, windY: 0, rain: 1 } } } });
  setAttrs(wet, WR, { cth: 80, cit: 60, ctc: 60 });
  place(wet, WR, 45, QB_Y);
  assert.ok(catchProbability(wet, WR, ball) < base - 0.02, 'a wet ball');
  // tipped
  assert.ok(at({}, { tipped: true }) < base * 0.7);

  // traffic: a defender on his hip (not reaching the ball: the far side) -> cit decides
  place(w, DB, 45, QB_Y - 0.9, { heading: 0 });
  const traf = (cit) => {
    setAttrs(w, WR, { cit });
    return at({ y: QB_Y + 0.6 }, { contestLevel: 0 });
  };
  const t30 = traf(30);
  const t90 = traf(90);
  assert.ok(t90 > t30 + 0.08, `catch in traffic: cit 90 ${t90} vs cit 30 ${t30}`);
  // a defender closing hard on him at the catch (the hit): worse than one standing there, by his hit power
  place(w, DB, 46.2, QB_Y, { vx: -7, vy: 0 });
  const gh = { contestLevel: 0 };
  setAttrs(w, DB, { hit: 95 });
  const hitHard = at({}, gh);
  assert.ok(gh.hit > 0.3, `hit ${gh.hit}`);
  setAttrs(w, DB, { hit: 20 });
  const hitSoft = at({}, { contestLevel: 0 });
  place(w, DB, 46.2, QB_Y);
  const standing = at({}, { contestLevel: 0 });
  assert.ok(hitHard < hitSoft && hitSoft < standing, `${hitHard} < ${hitSoft} < ${standing}`);
  // contest: defender's hands also on the ball -> ctc against his bsk
  const cont = (ctc, bsk) => {
    setAttrs(w, WR, { ctc, cit: 60 });
    setAttrs(w, DB, { bsk });
    return at({}, { contestLevel: 0.8, opponentSkill: w.players[DB].d.ballSkill });
  };
  assert.ok(cont(90, 50) > cont(30, 50) + 0.15);
  assert.ok(cont(60, 30) > cont(60, 95) + 0.08);
  // estimated contest (no contestLevel): a defender whose reach covers the point lowers the estimate
  place(w, DB, 45.3, QB_Y + 0.3);
  const est = at({});
  place(w, DB, 49, QB_Y + 3);
  assert.ok(est < at({}) - 0.2);

  // a defender's interception chance: ball skills, position
  place(w, DB, 40, QB_Y);
  const ib = { x: 40, y: QB_Y, z: 1.6, vx: 20, vy: 0, vz: 0 };
  setAttrs(w, DB, { bsk: 90 });
  w.players[DB].pos = 'CB';
  const cb90 = catchProbability(w, DB, ib);
  setAttrs(w, DB, { bsk: 40 });
  const cb40 = catchProbability(w, DB, ib);
  setAttrs(w, DB, { bsk: 90 });
  w.players[DB].pos = 'ILB';
  const lb90 = catchProbability(w, DB, ib);
  w.players[DB].pos = 'DT';
  const dt90 = catchProbability(w, DB, ib);
  assert.ok(cb90 > cb40 + 0.2 && cb90 > lb90 + 0.05 && lb90 > dt90 + 0.1, `${cb90} ${cb40} ${lb90} ${dt90}`);
  assert.ok(cb90 < 0.9, 'defenders are not receivers');
  assert.equal(interceptionPosFactor({ pos: 'S' }), 1);
  assert.ok(interceptionPosFactor({ pos: 'OLB' }) < 1);

  assert.equal(w.rng.s, rng0, 'no draws');
  assert.equal(w.events.length, ev0, 'no events');
  place(w, DB, 3, 51);
  w.players[DB].pos = 'CB';
  assert.equal(w.ball.state, 'held');
  assert.ok(snap.length > 0);
});

test('the catchDifficulty slider is live: harder catches for everybody', () => {
  const run = (catchDifficulty) => tally(N, openReceiver({ cth: 60 }), toReceiver(), { params: { catchDifficulty } });
  const easy = run(0.5);
  const normal = run(1);
  const hard = run(2.5);
  assert.ok(easy.catch > normal.catch && normal.catch > hard.catch + 0.1 * N, `${easy.catch} > ${normal.catch} > ${hard.catch}`);
  // and the defender's interception chance
  const w1 = makeBallWorld({});
  const w2 = makeBallWorld({ params: { catchDifficulty: 2.5 } });
  for (const w of [w1, w2]) place(w, DB, 40, QB_Y);
  const ib = { x: 40, y: QB_Y, z: 1.6, vx: 20, vy: 0, vz: 0 };
  assert.ok(catchProbability(w2, DB, ib) < catchProbability(w1, DB, ib) - 0.1);
});

test('an accurate uncontested ball: a 90-cth receiver catches more than 95%, a 40-cth receiver drops clearly more', () => {
  const good = tally(N, openReceiver({ cth: 90 }), toReceiver());
  const bad = tally(N, openReceiver({ cth: 40 }), toReceiver());
  assert.ok(good.catch / N > 0.95, `cth 90 caught ${good.catch}/${N}`);
  assert.ok(bad.catch / N < 0.9 && bad.drop > good.drop + 0.06 * N, `cth 40 caught ${bad.catch}/${N}, drops ${bad.drop} vs ${good.drop}`);
  assert.equal(good.int + bad.int + good.pbu + bad.pbu + good.tip + bad.tip, 0, 'nobody else is near');
  assert.equal(good.catch + good.drop, N, 'every miss is a drop, logged as one');

  // the catch itself: carrier, stats, an event with the numbers the draw was made on
  const w = good.world;
  openReceiver({ cth: 99 })(w);
  place(w, DB, 45, QB_Y + 6);
  hold(w, 4);
  const rngBefore = w.rng.s;
  toReceiver()(w);
  const afterThrow = w.rng.s;
  assert.notEqual(afterThrow, rngBefore);
  const types = flyOut(w);
  assert.deepEqual(types, ['throw_release', 'catch']);
  const p = w.players[WR];
  assert.equal(w.ball.state, 'held');
  assert.equal(w.ball.carrier, WR);
  assert.equal(p.state, 'carrier');
  assert.equal(w.stats.catchTick, w.tick);
  assert.equal(w.stats.catcherIdx, WR);
  assert.equal(w.stats.catchX, p.x);
  assert.equal(w.stats.catchY, p.y);
  assert.equal(w.stats.interceptedByIdx, -1);
  assert.equal(w.dead, null, 'a catch does not end the play: the carrier module takes over');
  const e = lastOf(w, 'catch');
  assert.equal(e.actor, 'X');
  assert.match(e.text, /X makes the catch 10\.0 yd downfield \(ball in his frame, 0\.\d yd from his body at 1\.\d yd high, 6\.0 yd of separation, catch chance 9\d%\)/);
  for (const k of ['offset', 'height', 'relSpeed', 'contest', 'nearestOpponent', 'prob', 'roll', 'x', 'y', 'separation']) {
    assert.equal(typeof e.data[k], 'number', k);
  }
  assert.equal(e.data.separation, 6);
  assert.ok(e.data.roll < e.data.prob);
  assert.ok(w.ball.throw.tried.includes(WR));
});

test('exactly one seeded draw per catch attempt', () => {
  const w = makeBallWorld({});
  openReceiver({})(w);
  hold(w, 77);
  toReceiver()(w);
  const s0 = w.rng.s;
  // replay the generator by hand: one uniform draw moves the state exactly once
  const probe = { s: s0 };
  flyOut(w);
  // advance a copy by one draw through the public API of the same generator
  return import('../../src/core/rng.js').then(({ rngNext }) => {
    const roll = rngNext(probe);
    assert.equal(w.rng.s, probe.s, 'one draw consumed');
    const e = lastOf(w, 'catch') || lastOf(w, 'drop');
    assert.ok(Math.abs(e.data.roll - roll) <= 0.005, 'and it is the roll in the event');
  });
});

test('a defender arriving with the ball lowers the completion rate; ctc against bsk decides the contest', () => {
  const contested = (ctc, bsk) => tally(N, (w) => {
    openReceiver({ ctc })(w);
    setAttrs(w, DB, { bsk });
    place(w, DB, 45.3, QB_Y + 0.5, { heading: Math.PI, id: 'CB1' });
  }, toReceiver());
  const open = tally(N, openReceiver({}), toReceiver());
  const even = contested(50, 50);
  const recvWins = contested(92, 30);
  const defWins = contested(30, 92);
  assert.ok(even.catch < open.catch - 0.25 * N, `open ${open.catch}, contested ${even.catch}`);
  assert.ok(recvWins.catch > even.catch + 0.08 * N, `ctc 92 v bsk 30: ${recvWins.catch}; even: ${even.catch}`);
  assert.ok(defWins.catch < even.catch - 0.08 * N, `ctc 30 v bsk 92: ${defWins.catch}`);
  assert.ok(defWins.int > recvWins.int, 'better ball skills take more of them away');
  assert.ok(even.pbu > 0.2 * N, 'most failures are pass breakups');
  assert.equal(even.drop, 0, 'a contested incompletion is the defender\'s, not a drop');
  // the events say who and how
  const w = even.world;
  let seen = 0;
  for (let s = 1; s <= 40 && seen < 2; s++) {
    openReceiver({ ctc: 50 })(w);
    hold(w, s);
    toReceiver()(w);
    flyOut(w);
    const pbu = lastOf(w, 'pbu');
    if (pbu) {
      seen++;
      assert.equal(pbu.actor, 'CB1');
      assert.equal(pbu.target, 'X');
      assert.ok(pbu.data.handsOn > 0 && pbu.data.contestedBy === 'CB1' && pbu.data.roll >= pbu.data.prob);
      assert.equal(w.ball.throw.tipped, true);
      assert.equal(lastOf(w, 'incomplete').data.reason, 'deflected');
    }
  }
  assert.ok(seen > 0);
});

test('a defender undercutting the route gets his hands on the ball first: interception or breakup, never a catch', () => {
  const t = tally(N, (w) => {
    openReceiver({ cth: 95, ctc: 95 })(w);
    setAttrs(w, DB, { bsk: 85 });
    place(w, DB, 43, QB_Y + 0.2, { heading: Math.PI, id: 'SS', pos: 'S' });
  }, toReceiver());
  assert.ok(t.int > 0.25 * N, `intercepted ${t.int}/${N}`); // (calibration: defenders' hands were lowered, see DECISIONS.md)
  assert.ok(t.catch < 0.15 * N, `the receiver behind him only ever gets a deflection: ${t.catch}`);
  assert.equal(t.int + t.inc + t.catch, N);
  // ball skills decide how many he holds on to
  const stone = tally(N, (w) => {
    openReceiver({})(w);
    setAttrs(w, DB, { bsk: 25 });
    place(w, DB, 43, QB_Y + 0.2, { heading: Math.PI, id: 'SS', pos: 'S' });
  }, toReceiver());
  assert.ok(stone.int < t.int - 0.2 * N, `bsk 25: ${stone.int} vs bsk 85: ${t.int}`);
  // a linebacker with the same ball skills holds on to fewer
  const lb = tally(N, (w) => {
    openReceiver({})(w);
    setAttrs(w, DB, { bsk: 85 });
    place(w, DB, 43, QB_Y + 0.2, { heading: Math.PI, id: 'MIKE', pos: 'ILB' });
  }, toReceiver());
  assert.ok(lb.int < t.int - 0.05 * N, `LB ${lb.int} vs S ${t.int}`);

  // the interception: carrier, stats, event
  const w = t.world;
  for (let s = 1; s <= 30; s++) {
    openReceiver({})(w);
    setAttrs(w, DB, { bsk: 85 });
    place(w, DB, 43, QB_Y + 0.2, { heading: Math.PI, id: 'SS', pos: 'S' });
    hold(w, s);
    toReceiver()(w);
    flyOut(w);
    if (w.ball.state !== 'held') continue;
    assert.equal(w.ball.carrier, DB);
    assert.equal(w.players[DB].state, 'carrier');
    assert.equal(w.stats.interceptedByIdx, DB);
    assert.equal(w.stats.catcherIdx, DB);
    assert.equal(w.stats.catchTick, w.tick);
    assert.equal(w.dead, null, 'the return is live');
    const e = lastOf(w, 'interception');
    assert.equal(e.actor, 'SS');
    assert.equal(e.target, 'X');
    assert.match(e.text, /SS undercuts the throw and intercepts it 8\.0 yd downfield/);
    assert.ok(e.data.sawBall === true && e.data.roll < e.data.prob && e.data.timeAvailable > 0);
    return;
  }
  assert.fail('no interception in 30 seeds');
});

test('a trailing defender with his back to the ball cannot intercept it: a late breakup at most', () => {
  const trail = (heading, lookAt) => tally(N, (w) => {
    openReceiver({})(w);
    setAttrs(w, DB, { bsk: 99 });
    place(w, DB, 45.4, QB_Y + 0.4, { heading, lookAt, id: 'CB1' });
  }, toReceiver());
  const back = trail(0, undefined); // running with the receiver, eyes downfield
  assert.equal(back.int, 0, 'never an interception');
  assert.ok(back.pbu > 0.1 * N, `he can still play the hands: ${back.pbu} breakups`);
  assert.ok(back.catch > 0.4 * N);
  const facing = trail(Math.PI, undefined);
  assert.ok(facing.int > 0.03 * N, `the same man facing the ball does intercept: ${facing.int}`);
  assert.ok(facing.catch < back.catch - 0.05 * N, 'and breaks up more');
  // eyes decide, not the hips: back turned but looking back at the ball (brain.lookAt) can make the play
  const lookBack = trail(0, 'ball');
  assert.ok(lookBack.int > 0.03 * N, `head turned: ${lookBack.int}`);
  // the breakup text says he never saw it
  const w = back.world;
  for (let s = 1; s <= 60; s++) {
    openReceiver({})(w);
    place(w, DB, 45.4, QB_Y + 0.4, { heading: 0, lookAt: undefined, id: 'CB1' });
    w.players[DB].brain.lookAt = undefined;
    hold(w, s);
    toReceiver()(w);
    flyOut(w);
    const e = lastOf(w, 'pbu');
    if (e) {
      assert.match(e.text, /never saw the ball but rakes X's hands/);
      return;
    }
  }
  assert.fail('no late breakup in 60 seeds');
});

test('an underneath defender in the lane tips or intercepts a bullet, but a lob goes over him', () => {
  const lane = (type, dd, o) => tally(N, (w) => {
    setAttrs(w, WR, { cth: 80 });
    place(w, WR, 50, QB_Y, { id: 'X' });
    setAttrs(w, DB, { bsk: 60, ...(o && o.attrs) }, o && o.body);
    place(w, DB, 30 + dd, QB_Y + ((o && o.dy) || 0), { heading: Math.PI, pos: 'ILB', id: 'MIKE' });
  }, (w) => throwTo(w, 50, QB_Y, { targetIdx: WR, type }), o && o.world);
  const bullet = lane('bullet', 10);
  assert.equal(bullet.catch, 0, 'the bullet never gets through him');
  assert.equal(bullet.tip + bullet.int, N);
  assert.ok(bullet.int > 0.02 * N && bullet.tip > 0.5 * N, `tips ${bullet.tip}, interceptions ${bullet.int}`); // a reaction pick of a bullet is rare
  const lob = lane('lob', 10);
  assert.equal(lob.tip + lob.int, 0, 'the lob clears him');
  assert.ok(lob.catch > 0.9 * N);
  const touch = lane('touch', 10);
  assert.equal(touch.tip + touch.int, 0, 'so does a touch pass at this depth');
  // deeper underneath the ball has come down into reach of a touch pass too, but never the lob
  assert.ok(lane('touch', 14).tip > 0.5 * N);
  assert.equal(lane('lob', 14).tip, 0);
  // out of the lane by more than his reach: untouched
  assert.equal(lane('bullet', 10, { dy: 2.2 }).tip, 0);
  // reach matters: a short defender 1.3 yd off the line of the ball cannot get there, a long one can
  const short = lane('bullet', 12, { dy: 1.05, body: { heightIn: 68, armIn: 29 } });
  const long = lane('bullet', 12, { dy: 1.05, body: { heightIn: 78, armIn: 36 } });
  assert.ok(long.tip + long.int > short.tip + short.int + 0.3 * N, `long ${long.tip + long.int}, short ${short.tip + short.int}`);
  // and the Coaching-Lab reach slider
  const wide = lane('bullet', 12, { dy: 1.3, world: { params: { tipReachScale: 1.5 } } });
  const narrow = lane('bullet', 12, { dy: 1.3, world: { params: { tipReachScale: 0.6 } } });
  assert.ok(wide.tip + wide.int > narrow.tip + narrow.int + 0.3 * N);
  assert.equal(narrow.tip + narrow.int, 0);

  // a tip: the ball is deflected (slower, new direction), stays live, and the event carries the numbers
  const w = bullet.world;
  for (let s = 1; s <= 30; s++) {
    place(w, WR, 50, QB_Y, { id: 'X' });
    setAttrs(w, DB, { bsk: 60 }, { heightIn: 73, armIn: 32 });
    place(w, DB, 40, QB_Y, { heading: Math.PI, pos: 'ILB', id: 'MIKE' });
    hold(w, s);
    const th = throwTo(w, 50, QB_Y, { targetIdx: WR });
    const v0 = Math.hypot(w.ball.vx, w.ball.vy);
    let tippedAt = null;
    flyOut(w, {
      onTick: (ww) => {
        if (ww.ball.throw.tipped && !tippedAt) tippedAt = { state: ww.ball.state, v: Math.hypot(ww.ball.vx, ww.ball.vy), z: ww.ball.z, dead: ww.dead };
      },
    });
    const e = lastOf(w, 'tip');
    if (!e || !tippedAt) continue;
    assert.equal(tippedAt.state, 'air', 'a tipped ball stays live');
    assert.equal(tippedAt.dead, null);
    assert.ok(tippedAt.v < 0.6 * v0, 'it lost most of its pace');
    assert.equal(th.tipped, true);
    assert.equal(th.tippedByIdx, DB);
    assert.equal(e.actor, 'MIKE');
    assert.match(e.text, /MIKE is in the throwing lane and tips the pass 5\.\d yd downfield \(interception chance was \d+%\)/);
    assert.ok(e.data.roll >= e.data.prob && e.data.sawBall === true);
    const inc = lastOf(w, 'incomplete');
    assert.equal(inc.data.tipped, true);
    assert.match(inc.text, /deflected pass falls incomplete/);
    assert.ok(Math.abs(w.dead.x - 50) > 3, 'it never got to the receiver');
    return;
  }
  assert.fail('no tip in 30 seeds');
});

test('a tipped ball is live for anybody: receivers and defenders near it can come down with it', () => {
  // a linebacker 10 yd deep tips a 20 yd throw; it pops up and comes down about 5 yd behind him, where X and a
  // safety are waiting
  const w = makeBallWorld({});
  let caught = 0;
  let picked = 0;
  let fell = 0;
  const M = 500;
  for (let s = 1; s <= M; s++) {
    setAttrs(w, WR, { cth: 90, ctc: 95 });
    place(w, WR, 44.8, QB_Y - 0.3, { id: 'X', heading: Math.PI });
    setAttrs(w, DB, { bsk: 30 });
    place(w, DB, 40, QB_Y, { heading: Math.PI, pos: 'ILB', id: 'MIKE' });
    setAttrs(w, DL, { bsk: 90 });
    place(w, DL, 45, QB_Y + 1, { heading: Math.PI, pos: 'S', id: 'FS' });
    hold(w, s * 31);
    throwTo(w, 50, QB_Y, { targetIdx: -1, error: true });
    const types = flyOut(w);
    const firstTouch = types.find((t) => t === 'tip' || t === 'pbu' || t === 'interception' || t === 'catch');
    if (firstTouch !== 'tip') continue;
    if (w.ball.state === 'held') {
      if (w.ball.carrier === WR) {
        caught++;
        assert.match(lastOf(w, 'catch').text, /grabs the deflection/);
        assert.equal(lastOf(w, 'catch').data.tipped, true);
      } else {
        picked++;
        assert.notEqual(w.ball.carrier, DB, 'the man who tipped it does not get a second go');
      }
    } else {
      fell++;
      assert.ok(w.dead && w.dead.reason === 'incomplete');
    }
  }
  assert.ok(caught > 0, `receiver caught ${caught} deflections`);
  assert.ok(picked > 0, `defender picked ${picked} deflections`);
  assert.ok(fell > caught + picked, `most deflections fall incomplete: ${fell}`);
});

test('rushers with their hands up bat passes at the line: low throws, not lobs; only when they saw the throwing motion', () => {
  const rush = (type, o = {}) => tally(N, (w) => {
    place(w, WR, 45, QB_Y, { id: 'X' });
    setAttrs(w, DL, { bsk: 40 }, { heightIn: 77, armIn: 34 });
    place(w, DL, 32.5, QB_Y + (o.dy ?? 0), { heading: o.heading ?? Math.PI, pos: 'DE', id: 'LE', state: 'rush', engagedWith: o.engaged ? 5 : -1 });
  }, (w) => {
    if (o.windup !== false) w.ball.windupTick = w.tick - 30;
    throwTo(w, 45, QB_Y, { targetIdx: WR, type });
  });
  const bullet = rush('bullet');
  assert.ok(bullet.tip > 0.2 * N, `batted ${bullet.tip}/${N}`);
  assert.ok(bullet.tip < 0.8 * N, 'a hand does not always find it');
  assert.equal(bullet.int, 0, 'a lineman with his arms up does not catch a ball 2.5 yd out of the hand');
  assert.equal(rush('lob').tip, 0, 'a lob is over his hands');
  assert.equal(rush('bullet', { windup: false }).tip, 0, 'no time to get the hands up without seeing the motion');
  assert.equal(rush('bullet', { heading: 0 }).tip, 0, 'nor when he is not looking at the passer');
  const free = rush('bullet', { dy: 0.3 });
  const engaged = rush('bullet', { dy: 0.3, engaged: true });
  assert.ok(free.tip > 0 && engaged.tip < free.tip, `locked up with a blocker he reaches less: ${engaged.tip} vs ${free.tip}`);
  // the event
  const w = bullet.world;
  for (let s = 1; s <= 40; s++) {
    place(w, DL, 32.5, QB_Y, { heading: Math.PI, pos: 'DE', id: 'LE', state: 'rush', engagedWith: -1 });
    hold(w, s);
    w.ball.windupTick = w.tick - 30;
    throwTo(w, 45, QB_Y, { targetIdx: WR });
    flyOut(w);
    const e = lastOf(w, 'tip');
    if (!e) continue;
    assert.equal(e.actor, 'LE');
    assert.match(e.text, /LE gets his hands up and bats the pass -2\.5 yd from the line \(ball \d\.\d yd high, his reach \d\.\d yd\)/);
    assert.ok(e.data.height <= w.players[DL].d.standingReach + 1e-6);
    assert.equal(w.ball.throw.tipped, true);
    return;
  }
  assert.fail('no batted ball in 40 seeds');
});

test('a ball that comes down 4 yd from anybody is incomplete, untouched, with a geometric reason', () => {
  const w = makeBallWorld({});
  place(w, WR, 45, QB_Y, { id: 'X' });
  place(w, DB, 45, QB_Y - 8, { heading: Math.PI });
  hold(w, 3);
  const s0 = w.rng.s;
  throwTo(w, 45, QB_Y + 4, { targetIdx: WR, type: 'touch' });
  const s1 = w.rng.s;
  const types = flyOut(w);
  assert.deepEqual(types, ['throw_release', 'incomplete']);
  assert.notEqual(s0, s1);
  assert.equal(w.rng.s, s1, 'no catch draw when nobody can reach it');
  const e = lastOf(w, 'incomplete');
  assert.equal(e.data.reason, 'wide');
  assert.match(e.text, /intended for X: wide by [345]\.\d yd/);
  assert.ok(Math.abs(e.data.missBy - 4) < 0.3);
  assert.equal(w.dead.reason, 'incomplete');
  assert.equal(w.ball.state, 'loose');
  assert.deepEqual(w.ball.throw.tried, []);
  assert.equal(w.stats.catchTick, -1);
  // the classifier used for the text is exported and pure
  const out = classifyThrowMiss({ fromX: 30, fromY: QB_Y, targetX: 45, targetY: QB_Y, ballX: 45, ballY: QB_Y + 4, ballZ: 1.4, landX: 45.6, landY: QB_Y + 4 }, {});
  assert.equal(out.kind, 'wide');
  assert.ok(Math.abs(out.missBy - 4) < 1e-9);
});

test('feet in bounds: a catch carried over the sideline or the end line is incomplete; a toe-tap needs agility', () => {
  // drifting out over the right sideline at the catch
  const out = tally(100, (w) => {
    setAttrs(w, WR, { cth: 95 });
    place(w, WR, 45, 0.45, { vx: 0, vy: -6, id: 'X' });
  }, (w) => {
    const th = throwTo(w, 45, 0.3, { targetIdx: WR });
    w.players[WR].y = 0.45 + 6 * th.eta; // he arrives at the sideline with the ball, still drifting out
  });
  assert.equal(out.catch, 0, 'never a completion');
  const w = out.world;
  const e = lastOf(w, 'incomplete');
  assert.match(e.text, /X makes the catch but cannot get his feet down inside the sideline: incomplete/);
  assert.equal(w.dead.reason, 'incomplete');
  assert.equal(w.stats.catchTick, -1, 'not a catch in the book');
  assert.equal(w.ball.carrier, -1);
  // standing a yard inside: complete
  const inb = tally(100, (w) => {
    setAttrs(w, WR, { cth: 95 });
    place(w, WR, 45, 1.0, { id: 'X' });
  }, (w) => throwTo(w, 45, 1.0, { targetIdx: WR }));
  assert.ok(inb.catch > 90);
  // already standing out of bounds
  const oob = tally(50, (w) => {
    setAttrs(w, WR, { cth: 95 });
    place(w, WR, 45, FIELD.WIDTH + 0.3, { id: 'X' });
  }, (w) => throwTo(w, 45, FIELD.WIDTH + 0.2, { targetIdx: WR }));
  assert.equal(oob.catch, 0);
  // the back of the end zone
  const endLine = tally(50, (w) => {
    setAttrs(w, WR, { cth: 95 });
    place(w, WR, 119.6, QB_Y, { vx: 7, vy: 0, id: 'X' });
  }, (w) => {
    const th = throwTo(w, 119.8, QB_Y, { targetIdx: WR });
    w.players[WR].x = 119.6 - 7 * th.eta;
  }, { qbX: 100 });
  assert.equal(endLine.catch, 0);
  assert.match(lastOf(endLine.world, 'incomplete').text, /end line/);
  // the toe-tap window comes from agility
  const p = { x: 45, y: 0.5, vx: 0, vy: -5, attrs: { agi: 99 } };
  assert.equal(feetInBounds(p), true, '0.05 s of drift: 0.25 yd, still inside');
  p.attrs.agi = 5;
  assert.equal(feetInBounds(p), false, '0.145 s of drift: 0.72 yd, out');
  assert.equal(feetInBounds({ x: 45, y: -0.1, vx: 0, vy: 3, attrs: { agi: 99 } }), false);
  // an interception carried out of bounds does not count either
  let seen = false;
  for (let s = 1; s <= 80 && !seen; s++) {
    setAttrs(w, DB, { bsk: 99 });
    place(w, WR, 45, 3, { id: 'X' });
    place(w, DB, 42, 0.4, { vx: 0, vy: -6, heading: Math.PI, lookAt: 'ball', id: 'CB1' });
    hold(w, s);
    const th = throwTo(w, 42, 0.3, { targetIdx: WR });
    w.players[DB].y = 0.45 + 6 * th.eta;
    flyOut(w);
    const inc = lastOf(w, 'incomplete');
    if (inc && /gets his hands on it but cannot get his feet down/.test(inc.text)) {
      seen = true;
      assert.equal(w.stats.interceptedByIdx, -1);
    }
    assert.notEqual(w.ball.state, 'held');
  }
  assert.ok(seen);
});

test('only players who can legally and physically play the ball do: ineligible, engaged, stunned and downed men do not', () => {
  const w = makeBallWorld({});
  const attempt = (mut) => {
    setAttrs(w, WR, { cth: 99 });
    const p = place(w, WR, 45, QB_Y, { id: 'X', eligible: true, engagedWith: -1, state: 'route' });
    p.stun = 0;
    mut(p);
    hold(w, 2);
    toReceiver()(w);
    const types = flyOut(w);
    p.stun = 0;
    p.engagedWith = -1;
    return types;
  };
  assert.deepEqual(attempt(() => {}), ['throw_release', 'catch']);
  assert.deepEqual(attempt((p) => { p.eligible = false; }), ['throw_release', 'incomplete']);
  assert.deepEqual(attempt((p) => { p.engagedWith = 15; }), ['throw_release', 'incomplete']);
  assert.deepEqual(attempt((p) => { p.stun = 0.5; }), ['throw_release', 'incomplete']);
  assert.deepEqual(attempt((p) => { p.state = 'down'; }), ['throw_release', 'incomplete']);
  // the passer cannot catch his own pass the moment it leaves his hand
  place(w, WR, 3, 2);
  hold(w, 2);
  w.players[QB].eligible = true;
  throwTo(w, 45, QB_Y, {});
  assert.deepEqual(flyOut(w), ['throw_release', 'incomplete']);
  w.players[QB].eligible = false;
});

test('time to find the ball: a receiver looking back at the passer is ready for a quick throw; one with his back turned needs his reaction time', () => {
  // an 8 yd throw is on him in about a third of a second
  const quick = (o) => tally(N, (w) => {
    setAttrs(w, WR, { cth: 85, rea: o.rea ?? 50 });
    place(w, WR, 38, QB_Y, { id: 'X', heading: o.heading });
  }, (w) => {
    if (o.windup) w.ball.windupTick = w.tick - 24;
    throwTo(w, 38, QB_Y, { targetIdx: WR });
  });
  const looking = quick({ heading: Math.PI, windup: true });
  const backTurned = quick({ heading: 0, windup: true });
  assert.ok(looking.catch > 0.9 * N, `eyes on the passer through his motion: ${looking.catch}/${N}`);
  assert.ok(backTurned.catch < looking.catch - 0.2 * N, `back turned: ${backTurned.catch}/${N}`);
  // with his back turned his reaction time decides how ready he is
  const sharp = quick({ heading: 0, windup: true, rea: 99 });
  const dull = quick({ heading: 0, windup: true, rea: 15 });
  assert.ok(sharp.catch > dull.catch + 0.15 * N, `rea 99: ${sharp.catch}, rea 15: ${dull.catch}`);
  // on a longer throw everybody has found it
  const far = tally(N, (w) => {
    setAttrs(w, WR, { cth: 85, rea: 15 });
    place(w, WR, 50, QB_Y, { id: 'X', heading: 0 });
  }, (w) => throwTo(w, 50, QB_Y, { targetIdx: WR }));
  assert.ok(far.catch > 0.9 * N);
});

test('determinism: the same seed gives the same catch-point story; two interleaved worlds do not disturb each other', () => {
  const setup = (w) => {
    openReceiver({ ctc: 60 })(w);
    setAttrs(w, DB, { bsk: 70 });
    place(w, DB, 45.3, QB_Y + 0.5, { heading: Math.PI, id: 'CB1' });
  };
  const story = (seed) => {
    const w = makeBallWorld({});
    setup(w);
    hold(w, seed);
    throwTo(w, 45, QB_Y, { targetIdx: WR, error: true });
    flyOut(w);
    return JSON.stringify([w.events, w.ball, w.stats, w.dead]);
  };
  const outcomes = new Set();
  for (let s = 1; s <= 25; s++) {
    const a = story(s);
    assert.equal(story(s), a);
    outcomes.add(JSON.parse(a)[0].map((e) => e.type).join(','));
  }
  assert.ok(outcomes.size >= 3, 'different seeds, different stories');
  // interleaved
  const a = makeBallWorld({});
  const b = makeBallWorld({});
  setup(a);
  setup(b);
  hold(a, 11);
  hold(b, 12);
  throwTo(a, 45, QB_Y, { targetIdx: WR, error: true });
  throwTo(b, 45, QB_Y, { targetIdx: WR, error: true });
  for (let i = 0; i < 200; i++) {
    for (const w of [a, b]) {
      if (w.dead || w.ball.state !== 'air') continue;
      flyOut(w, { maxTicks: 1 });
    }
  }
  assert.equal(JSON.stringify([a.events, a.ball, a.stats, a.dead]), story(11));
  assert.equal(JSON.stringify([b.events, b.ball, b.stats, b.dead]), story(12));
});

test('real plays: every pass is resolved by the catch model, the result agrees with the events, and replays are identical', () => {
  const play = defaultPlay();
  const seen = { complete: 0, incomplete: 0, interception: 0 };
  let thrown = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const r = runPlayLight(play, seed);
    const types = r.events.map((e) => e.type);
    const res = r.result;
    if (seed <= 8) {
      const again = runPlayLight(play, seed);
      assert.equal(JSON.stringify(again.events), JSON.stringify(r.events), `seed ${seed} replays identically`);
      assert.equal(JSON.stringify(again.result), JSON.stringify(res));
    }
    if (!types.includes('throw_release')) continue;
    thrown++;
    if (seen[res.outcome] !== undefined) seen[res.outcome]++;
    const rel = r.events.find((e) => e.type === 'throw_release');
    assert.match(rel.text, /^Ball released toward the anticipated catch point/);
    assert.ok(rel.data.speed > 8 && rel.data.eta > 0 && rel.data.dist > 0);
    if (res.outcome === 'complete') {
      const c = r.events.filter((e) => e.type === 'catch');
      assert.equal(c.length, 1, `seed ${seed}: one catch`);
      assert.equal(c[0].actor, res.receiverId);
      assert.ok(c[0].data.roll <= c[0].data.prob || c[0].data.catchProb !== undefined);
      assert.ok(c[0].data.offset <= 2 && c[0].data.height > 0.05 && c[0].data.height < 4.2, 'caught within a human reach');
      assert.ok(r.world.stats.catchTick >= 0 && r.world.stats.interceptedByIdx === -1);
      assert.ok(Number.isFinite(res.catchX) && res.catchX >= 0 && res.catchX <= FIELD.LENGTH && res.catchY >= 0 && res.catchY <= FIELD.WIDTH);
    } else if (res.outcome === 'interception') {
      assert.equal(count(types, 'interception'), 1, `seed ${seed}`);
      const e = r.events.find((x) => x.type === 'interception');
      assert.equal(e.actor, res.interceptedById);
      assert.ok(r.world.stats.interceptedByIdx >= 11);
      assert.equal(res.turnover, true);
    } else if (res.outcome === 'incomplete') {
      assert.ok(types.includes('incomplete'), `seed ${seed}: an incompletion is explained`);
      assert.equal(count(types, 'catch') + count(types, 'interception'), 0);
      const inc = r.events.filter((e) => e.type === 'incomplete').pop();
      assert.ok(typeof inc.text === 'string' && inc.text.length > 10);
    }
    for (const e of r.events) {
      if (e.type === 'catch' || e.type === 'drop' || e.type === 'pbu' || e.type === 'interception') {
        assert.ok(e.data && e.data.prob >= 0 && e.data.prob <= 1 && Number.isFinite(e.data.x) && Number.isFinite(e.data.y), e.type);
      }
    }
  }
  assert.ok(thrown >= 40, `${thrown} passes in 60 plays`);
  assert.ok(seen.complete >= 10, `completions: ${seen.complete}`);
  assert.ok(seen.incomplete + seen.interception >= 3, 'and some that are not');
});

test('real play: stepping the engine, the ball in the air is only ever touched within somebody\'s reach', () => {
  const play = defaultPlay();
  for (const seed of [3, 10, 21]) {
    const w = createWorld(play, { seed, record: false });
    let guard = 0;
    let prevState = w.ball.state;
    while (w.phase !== 'dead' && guard++ < 1200) {
      step(w);
      const b = w.ball;
      assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z) && b.z >= 0, 'ball stays finite and above the turf');
      if (prevState === 'air' && b.state === 'held') {
        const c = w.players[b.carrier];
        assert.ok(Math.hypot(c.x - b.x, c.y - b.y) < 0.5, 'the ball is with the man who caught it');
        assert.ok(c.state === 'carrier' || c.state === 'down');
      }
      prevState = b.state;
    }
    assert.equal(w.phase, 'dead');
  }
});

test('a catch in the end zone is a touchdown through the engine', () => {
  // goal-to-go from the 3: some seed completes a pass across the goal line
  const play = defaultPlay();
  play.situation.losX = 107;
  play.situation.distance = 3;
  let td = 0;
  let inEndZone = 0;
  for (let seed = 1; seed <= 80 && td < 2; seed++) {
    const r = runPlayLight(play, seed);
    const c = r.events.find((e) => e.type === 'catch');
    if (!c || r.result.outcome !== 'complete') continue;
    if (r.result.catchX >= FIELD.GOAL_FAR) {
      inEndZone++;
      assert.equal(r.result.touchdown, true, `seed ${seed}: caught at x=${r.result.catchX}`);
      assert.ok(r.events.some((e) => e.type === 'touchdown'));
      td++;
    }
  }
  assert.ok(inEndZone > 0, 'at least one end-zone catch in 80 goal-line plays');
});
