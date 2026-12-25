// ball.js - the throw as executed: launch errors from the passer's attributes and situation, wind, the snap, the carry,
// the ground. Statistical tests run the same seeds through both arms of a comparison.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DT, FIELD } from '../../src/core/constants.js';
import { throwBall, update as updateBall, snapBall, init as initBall, CARRY_HEIGHT, releaseHeight } from '../../src/sim/ball.js';
import { classifyThrowMiss } from '../../src/sim/catch.js';
import { makeBallWorld, setAttrs, place, hold, throwTo, flyOut, lastOf, QB, WR, DB } from './helpers.js';

const QB_Y = 26.67;
const N = 240;

// Mean 3D miss (yd) at the target over N seeds for a throw of `dist` yards.
function scatter(world, dist, o = {}) {
  let sum = 0;
  let lat = 0;
  for (let seed = 1; seed <= (o.n ?? N); seed++) {
    hold(world, seed);
    if (o.before) o.before(world);
    const th = throwBall(world, { targetIdx: -1, aimX: 30 + dist * 0.96, aimY: QB_Y + dist * 0.28, type: o.type ?? 'bullet', hit: o.hit });
    sum += th.missYd;
    lat += Math.abs(th.errLat);
  }
  return { miss: sum / (o.n ?? N), lat: lat / (o.n ?? N) };
}

function qbWorld(attrs, params, play) {
  const w = makeBallWorld({ params, play });
  w.losX = 30; // the passer stands on the line: depth past the line = distance downfield
  setAttrs(w, QB, { thp: 99, sac: 60, mac: 60, dac: 60, tup: 60, awr: 60, ...attrs });
  return w;
}

test('accuracy scatter grows with distance', () => {
  const w = qbWorld({});
  const s8 = scatter(w, 8);
  const s20 = scatter(w, 20);
  const s40 = scatter(w, 40);
  assert.ok(s8.miss > 0.05, 'there is some error on a short throw');
  assert.ok(s20.miss > s8.miss * 1.4, `20 yd (${s20.miss.toFixed(2)}) scatters more than 8 yd (${s8.miss.toFixed(2)})`);
  assert.ok(s40.miss > s20.miss * 1.4, `40 yd (${s40.miss.toFixed(2)}) scatters more than 20 yd (${s20.miss.toFixed(2)})`);
  assert.ok(s8.lat < s20.lat && s20.lat < s40.lat);
  // sanity: an average quarterback's 20 yd throw is off by about a yard, not ten
  assert.ok(s20.miss > 0.4 && s20.miss < 2.5, `20 yd mean miss ${s20.miss.toFixed(2)} yd`);
});

test('short / medium / deep accuracy each tighten their own depth bucket', () => {
  for (const [attr, dist] of [['sac', 8], ['mac', 20], ['dac', 40]]) {
    const good = scatter(qbWorld({ [attr]: 95 }), dist).miss;
    const poor = scatter(qbWorld({ [attr]: 30 }), dist).miss;
    assert.ok(poor > good * 1.6, `${attr} at ${dist} yd: ${poor.toFixed(2)} yd (30) vs ${good.toFixed(2)} yd (95)`);
  }
  // and the other two ratings do nothing at that depth (8 yd is all short accuracy, 20 all medium, 40 all deep).
  // The rating is chosen on (air distance + depth past the line) / 2; scatter() throws from the line at a slight
  // angle (depth = 0.96 x distance), so that is 0.98 x the distance thrown.
  const base = scatter(qbWorld({}), 8).miss;
  assert.ok(Math.abs(scatter(qbWorld({ mac: 99, dac: 99 }), 8).miss - base) < 1e-6);
  const base20 = scatter(qbWorld({}), 20 / 0.98).miss;
  assert.ok(Math.abs(scatter(qbWorld({ sac: 99, dac: 99 }), 20 / 0.98).miss - base20) < 1e-4);
  const base40 = scatter(qbWorld({}), 40 / 0.98).miss;
  assert.ok(Math.abs(scatter(qbWorld({ sac: 99, mac: 99 }), 40 / 0.98).miss - base40) < 1e-4);
});

test('pressure widens the scatter, and throw-under-pressure decides by how much', () => {
  const calm = scatter(qbWorld({}), 20).miss;
  const pressured = scatter(qbWorld({}), 20, { before: (w) => { w.qb.pressure = 1; } }).miss;
  const half = scatter(qbWorld({}), 20, { before: (w) => { w.qb.pressure = 0.5; } }).miss;
  assert.ok(pressured > calm * 1.3, `full pressure ${pressured.toFixed(2)} vs clean ${calm.toFixed(2)} yd`);
  assert.ok(half > calm * 1.1 && half < pressured);
  const poised = scatter(qbWorld({ tup: 95 }), 20, { before: (w) => { w.qb.pressure = 1; } }).miss;
  const rattled = scatter(qbWorld({ tup: 15 }), 20, { before: (w) => { w.qb.pressure = 1; } }).miss;
  assert.ok(rattled > poised * 1.5, `tup 15 ${rattled.toFixed(2)} vs tup 95 ${poised.toFixed(2)} yd under pressure`);
  // with a clean pocket tup does not matter
  assert.equal(scatter(qbWorld({ tup: 95 }), 20).miss, scatter(qbWorld({ tup: 15 }), 20).miss);
  // pressureSensitivity slider is live
  const numb = scatter(qbWorld({}, { pressureSensitivity: 0 }), 20, { before: (w) => { w.qb.pressure = 1; } }).miss;
  assert.equal(numb, calm);
});

test('platform, a hit during the motion, rain, the accuracy slider and per-play variance all scale the error', () => {
  const calm = scatter(qbWorld({}), 20).miss;
  const onTheRun = scatter(qbWorld({}), 20, { before: (w) => { w.players[QB].vx = 0; w.players[QB].vy = 6; } }).miss;
  assert.ok(onTheRun > calm * 1.2, `on the run ${onTheRun.toFixed(2)} vs set ${calm.toFixed(2)} yd`);
  const scramble = scatter(qbWorld({}), 20, { before: (w) => { w.qb.scramble = true; } }).miss;
  assert.ok(scramble > calm * 1.08);
  const hit = scatter(qbWorld({}), 20, { hit: true }).miss;
  assert.ok(hit > calm * 1.8, `hit as he throws ${hit.toFixed(2)} vs ${calm.toFixed(2)} yd`);
  const rainy = scatter(qbWorld({}, undefined, { situation: { weather: { windX: 0, windY: 0, rain: 1 } } }), 20).miss;
  assert.ok(rainy > calm * 1.2);
  const sharp = scatter(qbWorld({}, { throwAccuracyScale: 2 }), 20).miss;
  assert.ok(sharp < calm * 0.6 && sharp > calm * 0.4, 'throwAccuracyScale 2 halves the error');
  const wild = scatter(qbWorld({}), 20, { before: (w) => { w.players[QB].variance.qbAccuracy = 1.5; } }).miss;
  assert.ok(wild > calm * 1.35 && wild < calm * 1.65);

  // the flutter: a hit passer cannot drive the ball, and a defender's body on him counts as a hit
  const w = qbWorld({});
  hold(w, 5);
  const clean = throwTo(w, 50, QB_Y, { error: true });
  hold(w, 5);
  const struck = throwTo(w, 50, QB_Y, { error: true, hit: true });
  assert.equal(clean.flutter, false);
  assert.equal(struck.flutter, true);
  assert.ok(struck.speed < clean.speed * 0.8);
  assert.ok(struck.eta > clean.eta);
  hold(w, 5);
  place(w, DB, w.players[QB].x + 0.5, QB_Y + 0.3);
  assert.equal(throwTo(w, 50, QB_Y, { error: true }).flutter, true, 'a rusher on the passer at the release');
  hold(w, 5);
  w.players[DB].engagedWith = 4; // locked up with a blocker: not on the quarterback
  assert.equal(throwTo(w, 50, QB_Y, { error: true }).flutter, false);
  // fading away from the target costs pace
  const w2 = qbWorld({});
  hold(w2, 5);
  const set = throwTo(w2, 50, QB_Y).speed;
  hold(w2, 5);
  w2.players[QB].vx = -5;
  assert.ok(throwTo(w2, 50, QB_Y).speed < set - 1.5);
});

test('with no execution error the ball flies exactly where the throw record says, for every type', () => {
  for (const type of ['bullet', 'lead', 'touch', 'lob', 'back_shoulder', 'high', 'low']) {
    const w = qbWorld({});
    hold(w, 3);
    const th = throwTo(w, 52, 18, { type });
    assert.ok(th.missYd < 0.01, `${type}: zero sigma, zero miss (${th.missYd})`);
    assert.ok(Math.hypot(th.aimX - 52, th.aimY - 18) < 0.02 && Math.abs(th.aimZ - th.intendedZ) < 0.02);
    assert.equal(th.inRange, true);
    assert.equal(th.type, type);
    let best = Infinity;
    let peak = 0;
    let ticks = 0;
    flyOut(w, {
      onTick: () => {
        const b = w.ball;
        if (b.state !== 'air') return;
        ticks++;
        best = Math.min(best, Math.hypot(b.x - th.aimX, b.y - th.aimY, b.z - th.aimZ));
        peak = Math.max(peak, b.z);
      },
    });
    assert.ok(best < 0.3, `${type}: the flown ball passes ${best.toFixed(3)} yd from the recorded arrival point`);
    assert.ok(Math.abs(peak - th.apex) < 0.3 || peak > th.apex, `${type}: apex ${th.apex.toFixed(2)}`);
    if (type !== 'high') assert.ok(Math.abs(ticks * DT - th.landT) < 0.25, `${type}: in the air ${(ticks * DT).toFixed(2)} s, predicted ${th.landT.toFixed(2)} s`);
    assert.equal(w.dead.reason, 'incomplete', 'nobody there: it hits the ground');
    assert.equal(w.ball.state, 'loose');
    assert.equal(w.ball.z, 0);
  }
});

test('throwBall records the throw, writes the stats and logs the numbers', () => {
  const w = qbWorld({ sac: 92, mac: 92 }); // accurate passer: this throw must reach the intended range (not skip in short)
  w.losX = 35; // a 5 yd drop
  place(w, WR, 48, 20, { id: 'Z' });
  w.players[WR].route = { name: 'dig', points: [] };
  hold(w, 11);
  w.qb.pressure = 0.3;
  const rng0 = w.rng.s;
  const th = throwBall(w, { targetIdx: WR, aimX: 49, aimY: 20, type: 'bullet' });
  assert.equal(w.ball.throw, th);
  assert.equal(w.ball.state, 'air');
  assert.equal(w.ball.carrier, -1);
  for (const k of ['tick', 'fromX', 'fromY', 'fromZ', 'aimX', 'aimY', 'aimZ', 'eta', 'speed', 'angle', 'yaw', 'apex', 'landX', 'landY', 'landT', 'intendedX', 'intendedY', 'intendedZ', 'errLat', 'errVert', 'errLong', 'missYd', 'sigma']) {
    assert.ok(Number.isFinite(th[k]), `throw.${k} is a number`);
  }
  assert.equal(th.type, 'bullet');
  assert.equal(th.targetIdx, WR);
  assert.equal(th.passerIdx, QB);
  assert.equal(th.tipped, false);
  assert.deepEqual(th.tried, []);
  assert.equal(th.intendedX, 49);
  assert.equal(th.fromZ, releaseHeight(w.players[QB]));
  assert.ok(th.eta > 0.5 && th.eta < 1.2);
  assert.ok(Math.abs(Math.hypot(th.aimX - th.intendedX, th.aimY - th.intendedY) - Math.abs(th.errLat)) < 0.05, 'aim* is the ball at the intended range');
  assert.equal(w.stats.throwTick, w.tick);
  assert.equal(w.stats.targetIdx, WR);
  assert.equal(w.stats.throwType, 'bullet');
  assert.equal(w.stats.throwaway, false);
  assert.equal(w.stats.throwX, w.players[QB].x);
  const e = lastOf(w, 'throw_release');
  assert.equal(e.actor, 'QB');
  assert.equal(e.target, 'Z');
  assert.match(e.text, /^Ball released toward the anticipated catch point 14\.0 yd downfield for Z \(dig\): bullet pass, \d+\.\d yd\/s, \d\.\d\d s flight/);
  for (const k of ['speed', 'angleDeg', 'dist', 'eta', 'aimX', 'aimY', 'errX', 'errY', 'sigma', 'pressure', 'depth', 'apex', 'errLat', 'errVert', 'accDist']) {
    assert.ok(Number.isFinite(e.data[k]), `data.${k}`);
  }
  assert.equal(e.data.type, 'bullet');
  assert.equal(e.data.inRange, true);
  assert.equal(e.data.pressure, 0.3);
  assert.ok(e.data.sigma > 0);
  // exactly 6 uniform draws, whatever the throw
  const after = w.rng.s;
  for (const spec of [{ type: 'lob', aimX: 70, aimY: 5 }, { throwaway: true, aimX: 40, aimY: -4 }, { type: 'touch', aimX: 33, aimY: 30, clearance: { dist: 2, height: 3 } }]) {
    hold(w, 11);
    assert.equal(w.rng.s, rng0);
    throwBall(w, { targetIdx: -1, ...spec });
    assert.equal(w.rng.s, after, 'same number of draws');
  }
  assert.equal(throwBall(w, { targetIdx: WR, aimX: 40, aimY: 20 }), null, 'a ball in the air cannot be thrown again');
});

test('wind moves the landing point; the passer allows for part of it by awareness; windEffect 0 removes it', () => {
  const play = (windY) => ({ situation: { weather: { windX: 0, windY, rain: 0 } } });
  const land = (attrs, windY, params) => {
    const w = qbWorld(attrs, params, play(windY));
    hold(w, 1);
    const th = throwTo(w, 68, QB_Y, { type: 'touch' });
    flyOut(w);
    return { th, y: w.dead.y, x: w.dead.x };
  };
  const calm = land({ awr: 50 }, 0);
  const windy = land({ awr: 50 }, 8);
  const gale = land({ awr: 50 }, 16);
  assert.ok(Math.abs(calm.th.landY - QB_Y) < 0.05);
  assert.ok(windy.th.landY > QB_Y + 0.25, `an 8 yd/s cross wind lands the ball ${(windy.th.landY - QB_Y).toFixed(2)} yd downwind`);
  assert.ok(gale.th.landY - QB_Y > (windy.th.landY - QB_Y) * 1.6);
  assert.ok(windy.y > calm.y + 0.25, 'and the flown ball really comes down there');
  assert.ok(Math.abs(windy.th.errLat) > 0.2, 'the miss is recorded');
  const aware = land({ awr: 99 }, 8);
  const naive = land({ awr: 5 }, 8);
  assert.ok(aware.th.landY - QB_Y < (naive.th.landY - QB_Y) * 0.5, 'a savvy passer leans it into the wind');
  assert.ok(aware.th.yaw < naive.th.yaw && naive.th.yaw < 1e-9);
  const off = land({ awr: 50 }, 8, { windEffect: 0 });
  assert.ok(Math.abs(off.th.landY - calm.th.landY) < 1e-9);
  const strong = land({ awr: 50 }, 8, { windEffect: 2 });
  assert.ok(strong.th.landY > windy.th.landY + 0.2);
  // a head wind shortens the same throw
  const wHead = qbWorld({ awr: 5 }, undefined, { situation: { weather: { windX: -10, windY: 0, rain: 0 } } });
  hold(wHead, 1);
  assert.ok(throwTo(wHead, 68, QB_Y, { type: 'touch' }).errLong < -0.3);
});

test('a throwaway lands out of bounds, out of everyone\'s reach', () => {
  for (const aimY of [-4, FIELD.WIDTH + 4, 10, 40]) {
    const w = qbWorld({});
    // receivers and defenders standing on the sideline where it will cross
    place(w, WR, 42, aimY < 26 ? 0.6 : FIELD.WIDTH - 0.6);
    place(w, DB, 41, aimY < 26 ? 0.8 : FIELD.WIDTH - 0.8, { heading: Math.PI });
    hold(w, 2);
    const th = throwBall(w, { targetIdx: WR, aimX: 31, aimY, type: 'bullet', throwaway: true });
    assert.equal(th.throwaway, true);
    assert.equal(th.targetIdx, -1);
    assert.ok(th.intendedY < 0 || th.intendedY > FIELD.WIDTH, 'aimed outside the sideline');
    assert.ok(th.intendedX >= w.losX + 2, 'and past the line of scrimmage');
    assert.equal(w.stats.throwaway, true);
    assert.ok(lastOf(w, 'throwaway'));
    assert.equal(lastOf(w, 'throw_release'), undefined);
    const types = flyOut(w);
    assert.deepEqual(types, ['throwaway', 'incomplete']);
    const inc = lastOf(w, 'incomplete');
    assert.equal(inc.data.reason, 'thrown_away');
    assert.equal(inc.data.outOfBounds, true);
    assert.equal(w.dead.reason, 'incomplete');
    assert.ok(w.dead.y < 0 || w.dead.y > FIELD.WIDTH);
  }
});

test('a throw beyond his arm is released as a heave, reported out of range, and falls short', () => {
  const w = qbWorld({ thp: 40 });
  place(w, WR, 88, QB_Y);
  hold(w, 4);
  const th = throwTo(w, 88, QB_Y, { targetIdx: WR, type: 'bullet' });
  assert.equal(th.inRange, false);
  assert.match(lastOf(w, 'throw_release').text, /beyond his arm/);
  assert.equal(lastOf(w, 'throw_release').data.inRange, false);
  flyOut(w);
  const inc = lastOf(w, 'incomplete');
  assert.equal(inc.data.reason, 'underthrown');
  assert.match(inc.text, /underthrown by \d+\.\d yd/);
  assert.ok(w.dead.x < 80 && w.dead.x > 60);
});

test('incompletions are explained geometrically: overthrown, underthrown, wide, behind, high', () => {
  const run = (setup, aim, o) => {
    const w = qbWorld({});
    setup(w);
    hold(w, 9);
    throwTo(w, aim[0], aim[1], { targetIdx: WR, type: 'lob', ...o });
    const types = flyOut(w);
    return { w, types, inc: lastOf(w, 'incomplete') };
  };
  const still = (w) => place(w, WR, 55, QB_Y, { id: 'X' });
  const over = run(still, [59, QB_Y]);
  assert.deepEqual(over.types, ['throw_release', 'incomplete'], 'a ball 4 yd past him is nobody\'s');
  assert.equal(over.inc.data.reason, 'overthrown');
  assert.match(over.inc.text, /intended for X: overthrown/);
  assert.equal(over.inc.target, 'X');
  assert.ok(Math.abs(over.w.dead.x - 59) < 1.5, 'it came down about 4 yd behind him');
  const under = run(still, [51, QB_Y]);
  assert.equal(under.inc.data.reason, 'underthrown');
  assert.match(under.inc.text, /underthrown by \d\.\d yd/);
  const wide = run(still, [55, QB_Y + 4]);
  assert.equal(wide.inc.data.reason, 'wide');
  assert.match(wide.inc.text, /wide by [34]\.\d yd/);
  // a crossing receiver: the ball arrives where he was 4 yd ago / where he will be 4 yd from now
  const crossing = () => (w) => place(w, WR, 50, QB_Y + 10, { vx: 0, vy: -7, id: 'X' });
  const behind = run(crossing(), [50, QB_Y + 8.5], { type: 'bullet' });
  assert.equal(behind.inc.data.reason, 'behind');
  assert.match(behind.inc.text, /behind him by/);
  const led = run(crossing(), [50, QB_Y - 2], { type: 'bullet' });
  assert.equal(led.inc.data.reason, 'overled');
  // sailed over his head: within his frame horizontally, above his jump
  const high = run(still, [55, QB_Y], { type: 'bullet', aimZ: 4.6 });
  assert.equal(high.inc.data.reason, 'high');
  assert.match(high.inc.text, /too high/);
  // the pure classifier
  const geo = { fromX: 0, fromY: 0, targetX: 20, targetY: 0, targetVx: 0, targetVy: 0, ballX: 20, ballY: 0.4, ballZ: 0.1, landX: 20.3, landY: 0.4, reach: 1.1, jumpReach: 3.3 };
  assert.equal(classifyThrowMiss(geo, {}).kind, 'low');
  assert.equal(classifyThrowMiss({ ...geo, ballZ: 1.4 }, {}).kind, 'catchable');
  assert.equal(classifyThrowMiss({ ...geo, tipped: true }, {}).kind, 'deflected');
  assert.equal(classifyThrowMiss({ ...geo, throwaway: true }, {}).kind, 'thrown_away');
  assert.equal(classifyThrowMiss({ ...geo, ballX: 23, ballY: 0, ballZ: 6, landX: 26, landY: 0 }, {}).kind, 'overthrown');
  assert.equal(classifyThrowMiss({ ...geo, ballX: 17, ballY: 0, ballZ: 0.5, landX: 16, landY: 0 }, {}).kind, 'underthrown');
  assert.equal(classifyThrowMiss({ ...geo, ballX: 20, ballY: -3, ballZ: 1.4, landX: 20.5, landY: -3 }, {}).kind, 'wide');
  assert.equal(classifyThrowMiss({ ...geo, targetVy: 7, ballX: 20, ballY: -3, ballZ: 1.4, landX: 20.5, landY: -3 }, {}).kind, 'behind');
});

test('the snap: real time from the shotgun, an immediate exchange under center; a held ball rides with its carrier', () => {
  const snapTime = (qbDepth) => {
    const w = makeBallWorld({ qbX: 35 - qbDepth });
    const b = w.ball;
    b.state = 'dead_presnap';
    b.carrier = -1;
    b.x = 35;
    b.y = QB_Y;
    b.z = 0.15;
    initBall(w);
    updateBall(w);
    assert.equal(b.state, 'dead_presnap', 'nothing happens before the snap');
    snapBall(w);
    assert.equal(b.state, 'snap');
    let ticks = 0;
    let maxZ = 0;
    const q = w.players[QB];
    while (b.state === 'snap' && ticks < 100) {
      updateBall(w);
      ticks++;
      w.tick++;
      assert.ok(Number.isFinite(b.x + b.y + b.z + b.vx + b.vy + b.vz));
      assert.ok(b.x <= 35 + 1e-9 && b.x >= q.x - 1e-9, 'between the center and the quarterback');
      maxZ = Math.max(maxZ, b.z);
    }
    assert.equal(b.state, 'held');
    assert.equal(b.carrier, QB);
    assert.ok(maxZ < 2);
    return ticks * DT;
  };
  assert.ok(snapTime(1) <= DT + 1e-9, 'under center: he has it on the snap tick');
  const gun = snapTime(5);
  assert.ok(gun >= 0.25 && gun <= 0.4, `shotgun snap takes ${gun.toFixed(2)} s`);
  const pistol = snapTime(4);
  assert.ok(pistol >= 0.25 && pistol <= gun);
  const deep = snapTime(9);
  assert.ok(deep <= 0.4 + DT, 'a deep punt-formation snap is still quick');

  // held: the ball stays in the carrier's hands and comes up during the throwing motion
  const w = makeBallWorld();
  const q = w.players[QB];
  for (let i = 0; i < 30; i++) {
    q.x -= 0.1;
    q.vx = -6;
    w.tick++;
    updateBall(w);
    assert.ok(Math.hypot(w.ball.x - q.x, w.ball.y - q.y) < 0.3);
    assert.equal(w.ball.z, CARRY_HEIGHT);
    assert.equal(w.ball.vx, -6);
  }
  q.state = 'qb_windup';
  for (let i = 0; i < 30; i++) {
    w.tick++;
    updateBall(w);
  }
  assert.ok(w.ball.z > CARRY_HEIGHT + 0.5 && w.ball.z <= releaseHeight(q) + 1e-9);
  assert.equal(w.ball.windupTick, w.tick - 29, 'the start of the throwing motion is remembered (defenders see it)');
  const th = throwTo(w, 50, QB_Y);
  assert.equal(th.windupTick, w.tick - 29);
  assert.equal(w.ball.windupTick, -1);
});

test('determinism: same seed, same throw, same flight; two interleaved worlds do not disturb each other', () => {
  const run = (seed, interleave) => {
    const w = qbWorld({}, undefined, { situation: { weather: { windX: 3, windY: -4, rain: 0.4 } } });
    const other = interleave ? qbWorld({ mac: 20 }) : null;
    place(w, WR, 50, 20);
    hold(w, seed);
    w.qb.pressure = 0.6;
    if (other) { hold(other, seed + 77); throwBall(other, { targetIdx: -1, aimX: 60, aimY: 40, type: 'lob' }); }
    throwBall(w, { targetIdx: WR, aimX: 50, aimY: 20, type: 'touch' });
    flyOut(w, { onTick: () => { if (other && other.ball.state === 'air') { other.tick++; updateBall(other); } } });
    return JSON.stringify([w.events, w.ball, w.stats, w.dead, w.rng]);
  };
  assert.equal(run(21, false), run(21, false));
  assert.equal(run(21, false), run(21, true));
  assert.notEqual(run(21, false), run(22, false));
});

test('which accuracy rating applies follows depth past the line as well as air distance: a wide hitch is a short throw', () => {
  // 5 yd past the line, 19 yd wide, from a 6 yd drop: 22 yd in the air
  const hitch = (attrs) => {
    const w = qbWorld(attrs);
    w.losX = 36;
    let sum = 0;
    for (let seed = 1; seed <= N; seed++) {
      hold(w, seed);
      sum += throwBall(w, { targetIdx: -1, aimX: 41, aimY: QB_Y - 19, type: 'bullet' }).missYd;
    }
    return { miss: sum / N, acc: lastOf(w, 'throw_release').data.accDist, dist: lastOf(w, 'throw_release').data.dist };
  };
  const base = hitch({});
  assert.ok(base.dist > 21 && base.dist < 23);
  assert.ok(Math.abs(base.acc - (base.dist + 5) / 2) < 0.02, `rated as a ${base.acc} yd throw`);
  const sharp = hitch({ sac: 95 });
  const wild = hitch({ sac: 30 });
  assert.ok(wild.miss > sharp.miss * 1.25, `short accuracy matters on it: ${wild.miss.toFixed(2)} v ${sharp.miss.toFixed(2)}`);
  assert.ok(Math.abs(hitch({ dac: 99 }).miss - base.miss) < 1e-6, 'deep accuracy does not');
  // a screen behind the line is rated on half its air distance
  const w = qbWorld({});
  w.losX = 36;
  hold(w, 1);
  throwBall(w, { targetIdx: -1, aimX: 33, aimY: QB_Y - 12, type: 'touch' });
  const d = lastOf(w, 'throw_release').data;
  assert.ok(Math.abs(d.accDist - d.dist / 2) < 0.02);
});
