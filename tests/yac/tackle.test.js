// The tackle (src/sim/pursuit.js resolveTackles / tackleProbability): outcome from closing geometry, momentum,
// tackler control and attributes - one seeded draw at contact, logged with its probability.

import test from 'node:test';
import assert from 'node:assert/strict';

import { FIELD } from '../../src/core/constants.js';
import {
  tackleProbability, resolveTackles, TACKLE_PROB_MIN, TACKLE_PROB_MAX, TACKLE_PROB_MAX_GANG, GANG_RADIUS, OPEN_FIELD_RADIUS,
} from '../../src/sim/pursuit.js';
import { scene, miniStep, runScene, runStraight, rated, eventsOf, allFinite } from './helpers.js';

const AVG = rated(70);
const DUMB = { noCarrier: true, carrierBrain: runStraight };

// carrier at (50, 26) with velocity cv, the tackler 0.7 yd in front of him with velocity dv
function contact(o) {
  const c = o || {};
  const cv = c.cv || [7, 0];
  const dv = c.dv || [-3, 0];
  const at = c.at || [0.7, 0];
  const w = scene({
    params: c.params,
    carrier: { x: 50, y: 26, vx: cv[0], vy: cv[1], attrs: c.ca || AVG, body: c.cb, fatigue: c.cf },
    defenders: [{ x: 50 + at[0], y: 26 + at[1], vx: dv[0], vy: dv[1], attrs: c.da || AVG, body: c.db, fatigue: c.df }, ...(c.extra || [])],
  });
  // an established runner unless the case asks for a receiver hit in the act of catching (c.catchAge, seconds)
  w.stats.catchTick = w.tick - Math.round((c.catchAge === undefined ? 2 : c.catchAge) * 60);
  const out = {};
  const prob = tackleProbability(w, w.scene.defenders[0], w.scene.carrier, out);
  return { w, prob, out };
}

function attempts(w) {
  return eventsOf(w, 'tackle').length + eventsOf(w, 'broken_tackle').length + eventsOf(w, 'missed_tackle').length;
}

function fails(w) {
  return eventsOf(w, 'broken_tackle').length + eventsOf(w, 'missed_tackle').length;
}

// 1-on-1 in the open field: carrier with his own brain against one defender coming downhill. Rate over seeds.
function oneOnOne(ca, da, n, params) {
  let a = 0;
  let f = 0;
  let td = 0;
  for (let s = 1; s <= n; s++) {
    const w = scene({ seed: s, params, carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: ca }, defenders: [{ x: 60, y: 27, vx: -4, vy: 0, attrs: da }] });
    const r = runScene(w, 700);
    a += attempts(w);
    f += fails(w);
    if (r.reason === 'touchdown') td++;
  }
  return { attempts: a, fails: f, rate: f / a, td };
}

test('tackleProbability is side-effect free and returns the factors it used', () => {
  const { w, prob, out } = contact();
  assert.equal(out.prob, prob);
  for (const k of ['dist', 'reachFrac', 'closingSpeed', 'angleDeg', 'cosA', 'lateral', 'control', 'momentumRatio', 'evade', 'power', 'skill', 'missShare']) {
    assert.ok(Number.isFinite(out[k]), `${k} is finite`);
  }
  assert.equal(out.helpers, 0);
  assert.equal(out.openField, true);
  assert.equal(out.kind, 'wrap');
  assert.ok(out.angleDeg < 20, 'head-on');
  assert.ok(Math.abs(out.closingSpeed - 10) < 1e-9);
  const snap = JSON.stringify({ p: w.players, r: w.rng.s, e: w.events, s: w.stats });
  for (let k = 0; k < 5; k++) assert.equal(tackleProbability(w, w.scene.defenders[0], w.scene.carrier, {}), prob);
  assert.equal(tackleProbability(w, w.scene.defenders[0], w.scene.carrier), prob, 'the out argument is optional');
  assert.equal(JSON.stringify({ p: w.players, r: w.rng.s, e: w.events, s: w.stats }), snap);
});

test('probability rises monotonically with tak / oft and stays away from 0 and 1', () => {
  const ratings = [10, 25, 40, 55, 70, 85, 99];
  for (const cv of [[7, 0], [5, 5]]) {
    const probs = ratings.map((r) => contact({ da: rated(70, { tak: r, oft: r }), cv }).prob);
    for (let i = 1; i < probs.length; i++) assert.ok(probs[i] > probs[i - 1], `tak/oft ${ratings[i]}: ${probs[i]} > ${probs[i - 1]}`);
    assert.ok(probs[0] > 0.3, `even a poor tackler in position usually gets him down some of the time (${probs[0]})`);
    assert.ok(probs[probs.length - 1] < 0.98, `even an elite tackler can miss (${probs[probs.length - 1]})`);
    assert.ok(probs[probs.length - 1] - probs[0] > 0.1, 'the ratings matter');
  }
});

test('probability falls monotonically with the carrier\'s agi / str', () => {
  const ratings = [10, 25, 40, 55, 70, 85, 99];
  for (const cv of [[7, 0], [5, 5]]) {
    const probs = ratings.map((r) => contact({ ca: rated(70, { agi: r, str: r }), cv }).prob);
    for (let i = 1; i < probs.length; i++) assert.ok(probs[i] < probs[i - 1], `agi/str ${ratings[i]}: ${probs[i]} < ${probs[i - 1]}`);
    assert.ok(probs[probs.length - 1] > 0.4);
    assert.ok(probs[0] < 0.98);
  }
});

test('each tackling and ball-carrying attribute matters on its own', () => {
  const base = contact({ cv: [5, 5] }).prob;
  assert.ok(contact({ cv: [5, 5], da: rated(70, { tak: 99 }) }).prob > base, 'tak');
  assert.ok(contact({ cv: [5, 5], da: rated(70, { oft: 99 }) }).prob > base, 'oft');
  assert.ok(contact({ da: rated(70, { hit: 99 }) }).prob > contact().prob, 'hit (head-on)');
  assert.ok(contact({ cv: [5, 5], ca: rated(70, { agi: 99 }) }).prob < base, 'agi');
  assert.ok(contact({ ca: rated(70, { str: 99 }) }).prob < contact().prob, 'str');
  // open field leans on oft, traffic on tak
  const help = [{ x: 52.5, y: 26.5, attrs: AVG }]; // within 3 yd: not open field, but not at the ball either
  const open = contact({ cv: [5, 5], da: rated(70, { oft: 95, tak: 45 }) });
  const openRev = contact({ cv: [5, 5], da: rated(70, { oft: 45, tak: 95 }) });
  assert.equal(open.out.openField, true);
  assert.ok(open.prob > openRev.prob, 'in space the open-field tackler is the better one');
  const traffic = contact({ cv: [5, 5], da: rated(70, { oft: 95, tak: 45 }), extra: help });
  const trafficRev = contact({ cv: [5, 5], da: rated(70, { oft: 45, tak: 95 }), extra: help });
  assert.equal(traffic.out.openField, false);
  assert.equal(traffic.out.helpers, 0);
  assert.ok(trafficRev.prob > traffic.prob, 'in traffic the sure tackler is');
  assert.ok(OPEN_FIELD_RADIUS > GANG_RADIUS);
});

test('gang tackle: a second defender at the ball raises the probability sharply', () => {
  const solo = contact({ ca: rated(70, { agi: 95, str: 95 }), cv: [5, 5] });
  const gang = contact({ ca: rated(70, { agi: 95, str: 95 }), cv: [5, 5], extra: [{ x: 50.3, y: 27, attrs: AVG }] });
  const three = contact({ ca: rated(70, { agi: 95, str: 95 }), cv: [5, 5], extra: [{ x: 50.3, y: 27, attrs: AVG }, { x: 49.5, y: 25.2, attrs: AVG }] });
  assert.equal(gang.out.helpers, 1);
  assert.equal(three.out.helpers, 2);
  assert.ok(gang.prob > solo.prob + 0.08, `${gang.prob} vs solo ${solo.prob}`);
  assert.ok(three.prob > gang.prob);
  assert.ok(three.prob <= TACKLE_PROB_MAX_GANG);
  // a team-mate lying on the ground is no help
  const downed = contact({ ca: rated(70, { agi: 95, str: 95 }), cv: [5, 5], extra: [{ x: 50.3, y: 27, attrs: AVG, state: 'down' }] });
  assert.equal(downed.out.helpers, 0);
  assert.equal(downed.prob, solo.prob);
});

test('gang tackles succeed more often than solo tackles when played out', () => {
  const run = (second) => {
    let a = 0;
    let f = 0;
    for (let s = 1; s <= 80; s++) {
      const defenders = [{ x: 58, y: 26.6, vx: -4, vy: 0, attrs: rated(70, { tak: 50, oft: 50 }) }];
      if (second) defenders.push({ x: 58.2, y: 25.2, vx: -4, vy: 0, attrs: rated(70, { tak: 50, oft: 50 }) });
      const w = scene({ seed: s, carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: rated(70, { agi: 90, str: 90 }) }, defenders });
      // first attempt only
      let k = 0;
      while (w.phase !== 'dead' && k++ < 400 && attempts(w) === 0) miniStep(w, DUMB);
      a += attempts(w);
      f += fails(w);
    }
    return f / a;
  };
  const solo = run(false);
  const gang = run(true);
  assert.ok(gang < solo - 0.05, `first-contact failure rate ${gang.toFixed(3)} with help vs ${solo.toFixed(3)} alone`);
});

test('approach geometry: head-on beats a side-on arm tackle; a trailing tackler who is not gaining struggles', () => {
  const headOn = contact();
  const side = contact({ at: [0, 0.7], dv: [0, -3] }); // carrier runs +x, the tackler comes from his left
  assert.ok(side.out.angleDeg > 70 && side.out.angleDeg < 110);
  assert.ok(headOn.prob > side.prob, `${headOn.prob} vs ${side.prob}`);
  const behindGaining = contact({ at: [-0.7, 0], dv: [9, 0], cv: [7, 0] });
  const behindLosing = contact({ at: [-0.7, 0], dv: [6, 0], cv: [8.5, 0] });
  assert.ok(behindGaining.out.angleDeg > 160);
  assert.ok(behindGaining.prob > behindLosing.prob + 0.03, `${behindGaining.prob} vs ${behindLosing.prob}`);
});

test('tackler control: flying by a carrier who is moving across him costs reach and success', () => {
  const control = contact({ cv: [2, 7], dv: [-4, 0] });
  const flying = contact({ cv: [2, 7], dv: [-9.5, 0] });
  assert.equal(control.out.control, 0);
  assert.ok(flying.out.control > 0.3, `control index ${flying.out.control}`);
  assert.ok(flying.prob < control.prob - 0.1, `${flying.prob} vs ${control.prob}`);
  assert.ok(flying.out.missShare > control.out.missShare, 'and when it fails it is a clean miss, not a broken tackle');
  // against a carrier coming straight at him speed is just a bigger hit, not a loss of control
  const straight = contact({ cv: [7, 0], dv: [-9.5, 0] });
  assert.ok(straight.out.control < 0.05);
  // an agile open-field tackler keeps control at a higher speed
  const agile = contact({ cv: [2, 7], dv: [-8, 0], da: rated(70, { oft: 99, agi: 99 }) });
  const stiff = contact({ cv: [2, 7], dv: [-8, 0], da: rated(70, { oft: 30, agi: 30, spd: 70 }) });
  assert.ok(agile.out.control <= stiff.out.control);
});

test('the carrier outside the tackler\'s reach is a low-percentage dive', () => {
  const inReach = contact({ at: [0.2, 0.7], cv: [8, 0], dv: [0, -1] });
  const lunge = contact({ at: [-0.4, 1.5], cv: [8.5, 0], dv: [5, -1] });
  assert.equal(lunge.out.kind, 'dive');
  assert.ok(lunge.out.reachFrac > 1);
  assert.ok(lunge.prob < inReach.prob - 0.2, `${lunge.prob} vs ${inReach.prob}`);
  assert.ok(lunge.prob >= TACKLE_PROB_MIN);
});

test('momentum: a big tackler / big hitter wins the frontal collision more often than a small one', () => {
  const big = contact({ db: { weightLb: 250 }, cb: { weightLb: 185 } });
  const small = contact({ db: { weightLb: 185 }, cb: { weightLb: 250 } });
  assert.ok(big.out.momentumRatio > small.out.momentumRatio * 1.5);
  assert.ok(big.prob > small.prob, `${big.prob} vs ${small.prob}`);
  // a carrier at speed is harder to stop than one standing still
  const moving = contact({ cv: [9, 0] });
  const still = contact({ cv: [0.5, 0] });
  assert.ok(still.prob > moving.prob);
});

test('fatigue, balance and the tackleDifficulty slider all move the probability', () => {
  const base = contact().prob;
  assert.ok(contact({ df: 0.9 }).prob < base, 'a tired tackler');
  assert.ok(contact({ cf: 0.9 }).prob > base, 'a tired carrier');
  const stumbling = contact();
  stumbling.w.players[stumbling.w.scene.carrier].balance = 0.4;
  assert.ok(tackleProbability(stumbling.w, stumbling.w.scene.defenders[0], stumbling.w.scene.carrier) > base, 'a carrier off balance');
  const easy = contact({ params: { tackleDifficulty: 0.5 } }).prob;
  const hard = contact({ params: { tackleDifficulty: 2 } }).prob;
  assert.ok(easy > base && base > hard, `tackleDifficulty 0.5 / 1 / 2 -> ${easy} / ${base} / ${hard}`);
});

test('bounds: never certain, never hopeless', () => {
  const best = contact({ da: rated(99), ca: rated(1), cv: [0.2, 0], extra: [{ x: 50.2, y: 26.5, attrs: rated(99) }, { x: 49.6, y: 25.6, attrs: rated(99) }] });
  const worst = contact({ da: rated(1), ca: rated(99), cv: [3, 9], dv: [-9, 0], at: [1.2, 0.9], df: 1 });
  assert.ok(best.prob <= TACKLE_PROB_MAX_GANG && best.prob > 0.97);
  assert.ok(worst.prob >= TACKLE_PROB_MIN && worst.prob < 0.3, `${worst.prob}`);
  assert.ok(TACKLE_PROB_MIN > 0 && TACKLE_PROB_MAX < 1 && TACKLE_PROB_MAX_GANG < 1);
  assert.ok(contact({ da: rated(99), ca: rated(1) }).prob <= TACKLE_PROB_MAX);
});

test('one seeded draw per attempt, logged with its probability; the outcome follows the draw', () => {
  let seenFail = false;
  let seenOk = false;
  for (let s = 1; s <= 40; s++) {
    const w = scene({ seed: s, carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: rated(70, { agi: 90, str: 90 }) }, defenders: [{ x: 57, y: 26.5, vx: -4, vy: 0, attrs: rated(70, { tak: 45, oft: 45 }) }] });
    let before = w.rng.s;
    let k = 0;
    while (w.phase !== 'dead' && k++ < 300) {
      const n0 = attempts(w);
      before = w.rng.s;
      miniStep(w, DUMB);
      const n1 = attempts(w);
      if (n1 === n0) {
        assert.equal(w.rng.s, before, 'no draw without an attempt');
        continue;
      }
      assert.equal(n1, n0 + 1, 'at most one attempt per tick');
      assert.notEqual(w.rng.s, before, 'the attempt consumed a draw');
      const e = w.events[w.events.length - 1];
      assert.ok(['tackle', 'broken_tackle', 'missed_tackle'].includes(e.type));
      assert.ok(e.data.prob >= TACKLE_PROB_MIN && e.data.prob <= TACKLE_PROB_MAX_GANG);
      assert.ok(e.data.roll >= 0 && e.data.roll < 1);
      for (const key of ['dist', 'closingSpeed', 'angleDeg', 'x', 'y', 'momentumRatio', 'reachFrac', 'control']) assert.ok(Number.isFinite(e.data[key]), key);
      assert.ok(typeof e.text === 'string' && e.text.length > 10);
      if (e.type === 'tackle') {
        assert.ok(e.data.roll <= e.data.prob + 0.0006, 'tackle <=> roll under the probability');
        seenOk = true;
      } else {
        assert.ok(e.data.roll >= e.data.prob - 0.0006, 'failure <=> roll over the probability');
        seenFail = true;
      }
    }
  }
  assert.ok(seenOk && seenFail, 'both outcomes occur across seeds');
});

test('a tackle ends the play at the spot where the carrier goes down, with the tackler credited', () => {
  let checked = 0;
  for (let s = 1; s <= 12; s++) {
    const w = scene({ seed: s, carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: rated(70, { agi: 30, str: 30 }) }, defenders: [{ x: 57, y: 26, vx: -4, vy: 0, attrs: rated(70, { tak: 99, oft: 99 }) }] });
    const r = runScene(w, 300, DUMB);
    if (fails(w) > 0) continue;
    checked++;
    assert.equal(r.reason, 'tackle');
    const c = w.players[w.scene.carrier];
    assert.equal(c.state, 'down');
    assert.equal(w.stats.tacklerIdx, w.scene.defenders[0]);
    assert.equal(w.dead.byIdx, w.scene.defenders[0]);
    assert.ok(Math.abs(w.dead.x - c.x) < 1e-9 && Math.abs(w.dead.y - c.y) < 1e-9, 'the dead-ball spot is where he is');
    const t = eventsOf(w, 'tackle')[0];
    assert.ok(Math.abs(c.x - t.data.x) <= 2.5, `he goes down within a couple of yards of the hit (${(c.x - t.data.x).toFixed(2)})`);
    assert.ok(r.gain > 3 && r.gain < 9, `met about half way (${r.gain.toFixed(1)})`);
    // nothing more happens after the whistle
    const n = w.events.length;
    resolveTackles(w);
    assert.equal(w.events.length, n);
  }
  assert.ok(checked >= 9);
});

test('momentum decides the fall: a 250-lb carrier at speed falls forward against a 185-lb defender, not the reverse', () => {
  const fall = (cb, db) => {
    let sum = 0;
    let n = 0;
    let max = -Infinity;
    let min = Infinity;
    for (let s = 1; s <= 80; s++) {
      const w = scene({ seed: s, carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: AVG, body: cb }, defenders: [{ x: 56, y: 26, vx: -5, vy: 0, attrs: AVG, body: db }] });
      const r = runScene(w, 300, DUMB);
      const t = eventsOf(w, 'tackle')[0];
      if (r.reason !== 'tackle' || !t || fails(w) > 0) continue;
      const d = r.endX - t.data.x;
      sum += d;
      n++;
      max = Math.max(max, d);
      min = Math.min(min, d);
    }
    return { mean: sum / n, n, max, min };
  };
  const heavy = fall({ weightLb: 250 }, { weightLb: 185 });
  const light = fall({ weightLb: 185 }, { weightLb: 250 });
  assert.ok(heavy.n > 50 && light.n > 50);
  assert.ok(heavy.mean > light.mean + 0.25, `heavy carrier falls forward ${heavy.mean.toFixed(2)} yd, light one ${light.mean.toFixed(2)} yd`);
  assert.ok(heavy.mean > 0.3, 'the big back falls forward');
  assert.ok(light.mean < 0.25, 'the small one is stopped where he is hit (or driven back)');
  assert.ok(heavy.max <= 2.5 && light.min >= -2.5, 'within a couple of yards either way');
});

test('a broken tackle costs the carrier speed and balance and puts the tackler on the ground', () => {
  let found = 0;
  for (let s = 1; s <= 200 && found < 5; s++) {
    const w = scene({ seed: s, carrier: { x: 50, y: 26, vx: 8.5, vy: 0, attrs: rated(70, { str: 99, agi: 60 }), body: { weightLb: 240 } }, defenders: [{ x: 57, y: 26, vx: -4, vy: 0, attrs: rated(70, { tak: 35, oft: 35 }) }] });
    const c = w.players[w.scene.carrier];
    const d = w.players[w.scene.defenders[0]];
    let k = 0;
    let speedBefore = c.speed;
    while (w.phase !== 'dead' && k++ < 300 && attempts(w) === 0) {
      speedBefore = c.speed;
      miniStep(w, DUMB);
    }
    if (eventsOf(w, 'broken_tackle').length === 0) continue;
    found++;
    const e = eventsOf(w, 'broken_tackle')[0];
    assert.equal(e.actor, c.id);
    assert.equal(e.target, d.id);
    assert.ok(c.speed < speedBefore * 0.9, `he loses speed (${speedBefore.toFixed(1)} -> ${c.speed.toFixed(1)})`);
    assert.ok(c.balance < 1, 'and balance');
    assert.ok(c.stun > 0 && c.stun < 0.3, 'a short stumble');
    assert.ok(d.stun >= 1, 'the tackler is on the ground for a second or more');
    assert.notEqual(c.state, 'down');
    assert.equal(w.dead, null, 'the play goes on');
    // the stun is counted down by kinematics alone (one DT per tick), and the fallen tackler cannot tackle
    const stun0 = d.stun;
    miniStep(w, DUMB);
    assert.ok(Math.abs(stun0 - d.stun - 1 / 60) < 1e-9, 'exactly one tick of stun per tick');
    const n = attempts(w);
    for (let j = 0; j < 20; j++) miniStep(w, DUMB);
    assert.equal(attempts(w), n, 'no second attempt from the ground');
    // balance recovers with time
    for (let j = 0; j < 120 && w.phase !== 'dead'; j++) miniStep(w, DUMB);
    assert.equal(c.balance, 1);
  }
  assert.ok(found >= 3, `broken tackles found: ${found}`);
});

test('a missed tackle leaves the tackler overrunning the play while the carrier keeps most of his speed', () => {
  let found = 0;
  for (let s = 1; s <= 200 && found < 5; s++) {
    const w = scene({ seed: s, carrier: { x: 50, y: 20, vx: 3, vy: 8, attrs: rated(70, { agi: 99, cod: 99 }) }, defenders: [{ x: 58, y: 27, vx: -8, vy: 0, attrs: rated(70, { tak: 40, oft: 40 }) }] });
    const c = w.players[w.scene.carrier];
    const d = w.players[w.scene.defenders[0]];
    let k = 0;
    let speedBefore = c.speed;
    while (w.phase !== 'dead' && k++ < 300 && attempts(w) === 0) {
      speedBefore = c.speed;
      miniStep(w, DUMB);
    }
    if (eventsOf(w, 'missed_tackle').length === 0) continue;
    found++;
    assert.ok(c.speed > speedBefore * 0.85, 'the carrier barely slows');
    assert.ok(d.stun > 0.3, 'the tackler has to recover');
    assert.equal(c.stun, 0);
    assert.equal(w.dead, null);
  }
  assert.ok(found >= 3, `missed tackles found: ${found}`);
});

test('1-on-1 open-field tackle rates: average players fail about 5-25 % of the time', () => {
  const avg = oneOnOne(AVG, AVG, 150);
  assert.ok(avg.attempts >= 150);
  assert.ok(avg.rate > 0.04 && avg.rate < 0.25, `average vs average: ${avg.fails}/${avg.attempts} = ${avg.rate.toFixed(3)}`);
  const fifty = oneOnOne(rated(50), rated(50), 150);
  assert.ok(fifty.rate > 0.05 && fifty.rate < 0.3, `50 vs 50: ${fifty.rate.toFixed(3)}`);
});

test('1-on-1 sweep: failures fall with the tackler\'s tak / oft and rise with the carrier\'s agi / str', () => {
  const n = 150;
  const byTackler = [35, 70, 99].map((r) => oneOnOne(AVG, rated(70, { tak: r, oft: r }), n).rate);
  assert.ok(byTackler[0] > byTackler[1] && byTackler[1] > byTackler[2], `by tackler rating: ${byTackler.map((x) => x.toFixed(3))}`);
  const byCarrier = [35, 70, 99].map((r) => oneOnOne(rated(70, { agi: r, str: r }), AVG, n).rate);
  assert.ok(byCarrier[0] < byCarrier[1] && byCarrier[1] < byCarrier[2], `by carrier rating: ${byCarrier.map((x) => x.toFixed(3))}`);
  for (const r of [...byTackler, ...byCarrier]) assert.ok(r > 0.005 && r < 0.6, `bounded away from 0 and 1 (${r})`);
});

test('an elite elusive carrier against a poor tackler evades clearly more than the reverse', () => {
  const n = 150;
  const elite = oneOnOne(rated(70, { agi: 95, str: 95 }), rated(70, { tak: 45, oft: 45 }), n);
  const reverse = oneOnOne(rated(70, { agi: 45, str: 45 }), rated(70, { tak: 95, oft: 95 }), n);
  assert.ok(elite.rate > reverse.rate * 2.5 && elite.rate > reverse.rate + 0.1, `${elite.rate.toFixed(3)} vs ${reverse.rate.toFixed(3)}`);
  assert.ok(elite.td > reverse.td, `and scores more often (${elite.td} vs ${reverse.td})`);
  assert.ok(elite.rate < 0.6, 'but the poor tackler still makes most of them');
});

test('a carrier wrapped up at the sideline is ruled out of bounds when the tackle carries him over it', () => {
  // running up the sideline 0.3 yd in bounds; the defender hits him from the field side at speed
  let out = 0;
  let tackled = 0;
  for (let s = 1; s <= 30; s++) {
    const w = scene({ seed: s, carrier: { x: 50, y: 0.3, vx: 8, vy: 0, attrs: AVG }, defenders: [{ x: 55.5, y: 4.0, vx: -4, vy: -6, attrs: rated(70, { hit: 95, str: 95 }), body: { weightLb: 240 } }] });
    const r = runScene(w, 240, DUMB);
    if (r.reason === 'out_of_bounds') {
      out++;
      assert.ok(r.endY <= 0);
      assert.ok(eventsOf(w, 'tackle').length + fails(w) >= 1, 'he was hit before going out');
    } else if (r.reason === 'tackle') tackled++;
  }
  assert.ok(out >= 8, `forced out in ${out}/30 (tackled in bounds ${tackled})`);
});

test('the sack is not this module\'s: a quarterback behind the line in a live play is left alone', () => {
  const w = scene({ qb: true, carrier: { x: 28, y: 26, vx: 0, vy: 3, attrs: AVG }, defenders: [{ x: 28.5, y: 26.3, vx: -2, vy: 0, attrs: AVG }] });
  assert.ok(w.players[w.scene.carrier].x < w.losX);
  for (let k = 0; k < 10; k++) resolveTackles(w);
  assert.equal(w.events.length, 0);
  assert.equal(w.dead, null);
  // past the line he is a runner like anybody else
  const w2 = scene({ qb: true, carrier: { x: w.losX + 3, y: 26, vx: 6, vy: 0, attrs: AVG }, defenders: [{ x: w.losX + 3.6, y: 26.1, vx: -3, vy: 0, attrs: AVG }] });
  let k = 0;
  while (attempts(w2) === 0 && k++ < 30) resolveTackles(w2);
  assert.equal(attempts(w2), 1);
});

test('no NaN through any contact outcome, including two bodies on the same spot', () => {
  for (let s = 1; s <= 25; s++) {
    const w = scene({
      seed: s,
      carrier: { x: 50, y: 26, vx: s % 3 === 0 ? 0 : 7, vy: 0, attrs: AVG },
      defenders: [{ x: s % 2 ? 50 : 50.6, y: 26, vx: 0, vy: 0, attrs: AVG }, { x: 53, y: 25, vx: -5, vy: 1, attrs: AVG }],
    });
    for (let k = 0; k < 200 && w.phase !== 'dead'; k++) {
      miniStep(w);
      assert.ok(allFinite(w), `seed ${s} step ${k}`);
      const c = w.players[w.scene.carrier];
      assert.ok(Number.isFinite(c.balance) && Number.isFinite(c.stun));
      assert.ok(c.y > -3 && c.y < FIELD.WIDTH + 3);
    }
    for (const e of w.events) if (e.data && e.data.prob !== undefined) assert.ok(Number.isFinite(e.data.prob) && Number.isFinite(e.data.dist));
  }
});

test('hit as he catches it: a receiver is easier to get down in the first moment after the catch, fading out', () => {
  const runner = contact();
  const atCatch = contact({ catchAge: 0 });
  const half = contact({ catchAge: 0.3 });
  const late = contact({ catchAge: 0.7 });
  assert.ok(atCatch.prob > half.prob && half.prob > runner.prob, `${atCatch.prob} > ${half.prob} > ${runner.prob}`);
  assert.equal(late.prob, runner.prob, 'the bonus is gone once the ball is tucked away');
  // it belongs to the man who caught it only
  const other = contact({ catchAge: 0 });
  other.w.stats.catcherIdx = -1;
  assert.equal(tackleProbability(other.w, other.w.scene.defenders[0], other.w.scene.carrier), runner.prob);
});
