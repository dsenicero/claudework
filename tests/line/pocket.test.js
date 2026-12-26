// Unblocked rushers, the pocket / pressure telemetry, quarterback contact, behaviour after the throw, hygiene.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  defaultPlay, buildPlay, playWith, normalizePlay, clonePlay, offPlayer, defPlayer, setAttrs, labWorld, labStep, runLab, labStats, dropBack, dist, DT,
} from './helpers.js';
import {
  pressureOn, getPressure, pocketInfo, timeToQb, nearestFreeRusher, reachOf, isActiveRusher, isBlocking, qbHitTick,
  PRESSURE_EVENT_LEVEL, QB_HIT_WINDOW_TICKS,
} from '../../src/sim/linePlay.js';
import * as engine from '../../src/sim/engine.js';
import * as perception from '../../src/sim/perception.js';

const fx = (v) => v.toFixed(2);

/** The demo play with one edge left unblocked: that side's tackle and guard both sit on the defensive tackle. */
function freeEdge(side = 'R', edit) {
  return playWith(defaultPlay(), (p) => {
    p.offense.protection.scheme = 'man';
    const dt = side === 'R' ? 'DT2' : 'DT1';
    offPlayer(p, side === 'R' ? 'RT' : 'LT').block = { rule: 'man', targetId: dt };
    offPlayer(p, side === 'R' ? 'RG' : 'LG').block = { rule: 'man', targetId: dt };
    offPlayer(p, 'RB').role = 'route';
    if (edit) edit(p);
  });
}

/** Lab hook: the quarterback drops, then throws at `atSec` (the lab fakes the release; ball.js is not under test). */
function throwAt(atSec, windupSec = 0.3) {
  return {
    qb: (w, q) => {
      const t = (w.tick - w.snapTick) * DT;
      if (q.state === 'down') return;
      dropBack(w, q);
      if (t >= atSec - windupSec && t < atSec && w.ball.state === 'held') {
        q.state = 'qb_windup';
        w.qb.windup = 1;
      } else if (t >= atSec && w.ball.state === 'held' && !w.dead) {
        q.state = 'qb_follow';
        w.qb.windup = 0;
        w.ball.state = 'air';
        w.ball.carrier = -1;
        w.ball.x = q.x + 30;
        w.ball.y = q.y;
        w.ball.z = 3;
        w.stats.throwTick = w.tick;
        w.phase = 'ball_in_air';
      }
    },
  };
}

test('an unblocked edge rusher gets home fast on every seed (integrity rule 6)', () => {
  for (const side of ['R', 'L']) {
    const end = side === 'R' ? 'LE' : 'RE';
    for (let seed = 1; seed <= 40; seed++) {
      const r = runLab(freeEdge(side), { seed });
      assert.ok(r.tPressure !== null && r.tPressure < 2.3, `${side} seed ${seed}: pressure at ${r.tPressure}`);
      assert.ok(r.tPressure > 0.6, 'not before he could physically be a threat');
      const p = r.events.find((e) => e.type === 'pressure');
      assert.equal(p.actor, end);
      assert.equal(p.data.free, true);
      // a 7-yard drop: he reaches the quarterback in roughly 1.6 - 2.2 s
      const contact = r.events.find((e) => (e.type === 'sack' || e.type === 'missed_tackle') && e.actor === end);
      assert.ok(contact, `${side} seed ${seed}: he gets to the quarterback`);
      assert.ok(contact.t >= 1.5 && contact.t <= 2.3, `${side} seed ${seed}: contact at ${contact.t} s`);
      assert.ok(!r.events.some((e) => e.type === 'rush_win' && e.actor === end), 'nobody ever blocked him');
    }
  }
});

test('the free rusher runs a direct pursuit line at full speed; speed gets him there sooner', () => {
  const w = labWorld(freeEdge('R'), { seed: 3 });
  const le = w.players[w.byId.LE];
  const q = w.players[w.qb.idx];
  let path = 0;
  let px = le.x;
  let py = le.y;
  let top = 0;
  const start = { x: le.x, y: le.y };
  for (let k = 0; k < 200 && !w.dead; k++) {
    labStep(w);
    path += Math.hypot(le.x - px, le.y - py);
    px = le.x;
    py = le.y;
    top = Math.max(top, le.speed);
  }
  const chord = Math.hypot(le.x - start.x, le.y - start.y);
  assert.ok(path < chord * 1.25, `path ${fx(path)} yd for a ${fx(chord)} yd chord`);
  assert.ok(top > 0.75 * le.d.maxSpeed, `top speed ${fx(top)} of ${fx(le.d.maxSpeed)}`);
  assert.ok(dist(le, q) < 1.6);
  const tOf = (spd) => {
    let s = 0;
    for (let seed = 1; seed <= 10; seed++) {
      s += runLab(freeEdge('R', (p) => setAttrs([defPlayer(p, 'LE')], { spd, acc: spd })), { seed }).tPressure;
    }
    return s / 10;
  };
  assert.ok(tOf(95) < tOf(60) - 0.1, `pressure by a fast end ${fx(tOf(95))} s, a slow one ${fx(tOf(60))} s`);
});

test('a contain rusher keeps outside leverage and does not run past the quarterback', () => {
  for (const [side, end, sgn] of [['R', 'LE', -1], ['L', 'RE', 1]]) {
    for (let seed = 1; seed <= 8; seed++) {
      const w = labWorld(freeEdge(side), { seed });
      const e = w.players[w.byId[end]];
      const q = w.players[w.qb.idx];
      assert.equal(e.assignment.contain, true);
      for (let k = 0; k < 200 && !w.dead; k++) {
        labStep(w);
        const d = dist(e, q);
        if (e.x < w.losX - 0.5 && d > 2.0) {
          assert.ok((e.y - q.y) * sgn > 0.3, `${end} stays outside the quarterback (${fx((e.y - q.y) * sgn)} yd)`);
          assert.ok(e.x > q.x - 0.4, `${end} never gets deeper than the quarterback (${fx(e.x - q.x)})`);
        }
      }
    }
  }
});

test('telemetry: per-rusher distance, time and free flags; pocket integrity, pressure level and direction', () => {
  const w = labWorld(defaultPlay(), { seed: 2 });
  const q = w.players[w.qb.idx];
  const pk = {};
  let prevP = null;
  let dropTick = -100;
  let sawEngagedTime = false;
  for (let k = 0; k < 300 && !w.dead; k++) {
    labStep(w);
    const m = w.metrics;
    assert.equal(pocketInfo(w, pk), pk);
    assert.equal(w.qb.pressure, m.qbPressure);
    assert.equal(pressureOn(w), w.qb.pressure);
    assert.equal(getPressure(w), w.qb.pressure);
    assert.equal(pk.pressure, w.qb.pressure);
    assert.ok(pk.pressure >= 0 && pk.pressure <= 1);
    assert.ok(pk.integrity >= 0 && pk.integrity <= 1);
    for (const key of ['front', 'left', 'right']) assert.ok(pk[key] >= 0 && pk[key] <= 1);
    assert.ok(['front', 'left', 'right', 'none'].includes(pk.side));
    assert.ok(['interior', 'edge', 'none'].includes(pk.kind));
    assert.ok(pk.depth > 0 && pk.widthL > 0 && pk.widthR > 0);
    if (w.tick - 1 < w.snapTick) continue;
    assert.equal(pk.rushers, 4);
    let free = 0;
    for (const p of w.players) {
      if (p.team !== 'D') continue;
      if (isActiveRusher(w, p)) {
        assert.ok(Math.abs(m.rusherDist[p.idx] - dist(p, q)) < 0.3, 'rusherDist is the true distance');
        assert.ok(m.rusherTime[p.idx] >= 0 && Number.isFinite(m.rusherTime[p.idx]));
        assert.equal(timeToQb(w, p.idx), m.rusherTime[p.idx]);
        if (p.engagedWith >= 0) {
          assert.equal(m.rusherFree[p.idx], 0, 'a locked-up rusher is not free');
          if (p.brain.lp.shed < 0.5) {
            assert.ok(m.rusherTime[p.idx] > 1, 'a blocked rusher is more than a second away');
            sawEngagedTime = true;
          }
        }
        free += m.rusherFree[p.idx];
      } else {
        assert.equal(m.rusherDist[p.idx], -1);
        assert.equal(m.rusherTime[p.idx], -1);
        assert.equal(m.rusherFree[p.idx], 0);
        assert.equal(timeToQb(w, p.idx), Infinity);
      }
    }
    assert.equal(pk.freeCount, free);
    if (pk.freeCount > 0) {
      assert.ok(pk.nearestFreeIdx >= 11);
      assert.ok(pk.minTimeToQb >= 0);
      assert.equal(m.rusherFree[pk.nearestFreeIdx], 1);
    } else {
      assert.equal(pk.nearestFreeIdx, -1);
      assert.equal(pk.minTimeToQb, -1);
    }
    if (pk.side !== 'none') assert.ok(Math.abs(Math.hypot(pk.dirX, pk.dirY) - 1) < 1e-6);
    // a rusher coming free is a jump up; what must not happen is pressure dropping out and coming straight back
    if (prevP !== null && prevP - pk.pressure > 0.5) dropTick = w.tick;
    if (prevP !== null && pk.pressure - prevP > 0.5) assert.ok(w.tick - dropTick > 15, 'pressure does not flicker between extremes');
    prevP = pk.pressure;
  }
  assert.ok(sawEngagedTime);
  const nf = nearestFreeRusher(w, {});
  assert.ok(nf.idx === -1 ? nf.dist === Infinity : nf.dist >= 0);
});

test('pressure direction: right edge, left edge, up the middle', () => {
  const sideAtPressure = (play, seed) => {
    const w = labWorld(play, { seed });
    for (let k = 0; k < 300 && !w.dead && w.stats.pressureTick < 0; k++) labStep(w);
    assert.ok(w.stats.pressureTick >= 0);
    const pk = pocketInfo(w);
    const ev = w.events.find((e) => e.type === 'pressure');
    assert.equal(ev.data.side, pk.side);
    assert.equal(ev.data.kind, pk.kind);
    return { pk, ev };
  };
  for (let seed = 1; seed <= 5; seed++) {
    const r = sideAtPressure(freeEdge('R'), seed);
    assert.equal(r.pk.side, 'right'); // the offense's right is -y
    assert.equal(r.pk.kind, 'edge');
    assert.ok(r.pk.dirY < -0.3 && r.pk.right > r.pk.left);
    assert.match(r.ev.text, /Pressure off the right edge: LE is loose/);
    const l = sideAtPressure(freeEdge('L'), seed);
    assert.equal(l.pk.side, 'left');
    assert.ok(l.pk.dirY > 0.3 && l.pk.left > l.pk.right);
    assert.match(l.ev.text, /off the left edge: RE/);
  }
  // nobody blocks the nose: pressure straight up the middle
  const mid = playWith(defaultPlay(), (p) => {
    p.offense.protection.scheme = 'man';
    offPlayer(p, 'C').block = { rule: 'man', targetId: 'DT2' };
    offPlayer(p, 'LG').block = { rule: 'man', targetId: 'RE' };
    offPlayer(p, 'RG').block = { rule: 'man', targetId: 'LE' }; // (and the guard next to him is sent away too)
    offPlayer(p, 'RB').role = 'route';
  });
  const m = sideAtPressure(mid, 1);
  assert.equal(m.pk.side, 'front');
  assert.equal(m.pk.kind, 'interior');
  assert.match(m.ev.text, /up the middle/);
  assert.ok(m.ev.t < 1.6, `a free tackle is on him at once (${m.ev.t} s)`);
});

test('pocket integrity falls as the pocket is squeezed; pressure rises; the stats record when', () => {
  let early = 0;
  let late = 0;
  let pEarly = 0;
  let pLate = 0;
  const n = 20;
  for (let seed = 1; seed <= n; seed++) {
    const w = labWorld(defaultPlay(), { seed });
    for (let k = 0; k < 330 && !w.dead; k++) {
      labStep(w);
      const t = (w.tick - w.snapTick) * DT;
      if (Math.abs(t - 1.0) < 0.009) {
        early += pocketInfo(w).integrity;
        pEarly += w.qb.pressure;
      }
      if (Math.abs(t - 3.5) < 0.009) {
        late += pocketInfo(w).integrity;
        pLate += w.qb.pressure;
      }
    }
    const st = w.stats;
    if (st.pressureTick >= 0) {
      assert.equal(st.pressured, true);
      assert.equal(w.events.filter((e) => e.type === 'pressure').length, 1, 'the pressure event fires once');
      assert.equal(w.events.find((e) => e.type === 'pressure').tick, st.pressureTick);
    }
    if (st.sacked) {
      assert.ok(st.pocketEndTick >= 0 && st.pocketEndTick <= w.dead.tick, 'the pocket broke before the sack');
      assert.ok(st.pressureTick <= st.pocketEndTick, 'pressure comes before the collapse');
    }
  }
  assert.ok(early / n > 0.55, `integrity at 1.0 s: ${fx(early / n)}`);
  assert.ok(late / n < early / n - 0.2, `integrity at 3.5 s: ${fx(late / n)}`);
  assert.ok(pEarly / n < 0.3 && pLate / n > pEarly / n + 0.25, `pressure ${fx(pEarly / n)} -> ${fx(pLate / n)}`);
});

test('pressure with blockers holding is felt but partial: a collapsing pocket without a free rusher', () => {
  // elite line: nobody gets loose in 3 s, pressure stays under the event level
  const play = playWith(defaultPlay(), (p) => setAttrs(p.offense.players.filter((o) => o.pos === 'OL'), { pbk: 97, anc: 97, ftw: 97, str: 97 }));
  const w = labWorld(play, { seed: 1 });
  let maxP = 0;
  for (let k = 0; k < 180; k++) {
    labStep(w);
    maxP = Math.max(maxP, w.qb.pressure);
  }
  assert.ok(maxP > 0.02 && maxP < PRESSURE_EVENT_LEVEL, `max pressure ${fx(maxP)}`);
  assert.equal(w.stats.pressured, false);
  assert.equal(pocketInfo(w).freeCount, 0);
});

test('events read as plain English and carry the numbers behind them', () => {
  const seen = { pressure: 0, rush_win: 0, block_win: 0, sack: 0 };
  for (let seed = 1; seed <= 12; seed++) {
    const r = runLab(defaultPlay(), { seed, seconds: 6 });
    for (const e of r.events) {
      if (!(e.type in seen)) continue;
      seen[e.type]++;
      assert.ok(typeof e.text === 'string' && e.text.length > 15 && /[a-z] [a-z]/.test(e.text), e.text);
      assert.ok(e.data && typeof e.data === 'object');
      assert.doesNotThrow(() => JSON.stringify(e));
      if (e.type === 'rush_win') {
        assert.ok(['power', 'finesse'].includes(e.data.move));
        assert.ok(['shed', 'edge', 'leverage'].includes(e.data.how));
        assert.ok(e.data.held > 0);
        assert.match(e.text, /(sheds|turns the corner on|slips) /);
      }
      if (e.type === 'sack') {
        assert.match(e.text, /sacks QB for a loss of \d+\.\d yd/);
        assert.ok(e.data.loss > 0 && e.data.prob > 0 && e.data.prob <= 1);
      }
    }
  }
  for (const k of Object.keys(seen)) assert.ok(seen[k] > 0, `saw ${k}`);
});

test('the sack: a free rusher in reach of a quarterback holding the ball ends the play through the contract', () => {
  const r = runLab(freeEdge('R'), { seed: 1 });
  const w = r.world;
  assert.equal(r.sacked, true);
  assert.equal(w.stats.sacked, true);
  assert.equal(w.stats.qbHit, true);
  assert.ok(w.dead && w.dead.reason === 'sack');
  const sacker = w.players[w.dead.byIdx];
  assert.equal(w.stats.tacklerIdx, sacker.idx);
  const q = w.players[w.qb.idx];
  assert.equal(q.state, 'down');
  assert.ok(Math.abs(w.dead.x - q.x) < 1e-9 && w.dead.x < w.losX);
  assert.ok(dist(sacker, q) <= sacker.d.tackleRange * w.P.sackRange + 0.05);
  assert.equal(sacker.engagedWith, -1, 'only a free defender sacks');
  assert.equal(w.qb.pressure, 1);
  const ev = r.events.find((e) => e.type === 'sack');
  assert.ok(Math.abs(ev.data.loss - (w.losX - q.x)) < 0.01);
});

test('sack range slider is live and never makes the quarterback untouchable', () => {
  const withRange = (v) => normalizePlay({ ...clonePlay(defaultPlay()), params: { sackRange: v } });
  const small = labStats(withRange(0.4), 30);
  const base = labStats(defaultPlay(), 30);
  const big = labStats(withRange(2), 30);
  assert.ok(small.sackRate > 0.5, `body contact still sacks at sackRange 0.4 (${small.sackRate})`);
  assert.ok(big.sackRate >= base.sackRate && base.sackRate >= small.sackRate, `${small.sackRate} <= ${base.sackRate} <= ${big.sackRate}`);
  assert.ok(big.meanSack < small.meanSack, `longer reach = earlier sacks (${fx(small.meanSack)} -> ${fx(big.meanSack)})`);
  // the sack distance respects the slider
  const far = runLab(withRange(2), { seed: 1 });
  const ev = far.events.find((e) => e.type === 'sack');
  assert.ok(ev.data.dist > 1.2, `sacked from ${ev.data.dist} yd with double reach`);
});

test('sack attempts are physical: better tacklers finish, slippery quarterbacks escape more, a thrower cannot', () => {
  const count = (edit, hooks, n = 60) => {
    let missed = 0;
    let firstTry = 0;
    for (let seed = 1; seed <= n; seed++) {
      const r = runLab(freeEdge('R', edit), { seed, hooks, seconds: 4 });
      const first = r.events.find((e) => e.type === 'sack' || e.type === 'missed_tackle' || e.type === 'qb_hit');
      if (first && first.type === 'sack') firstTry++;
      if (r.events.some((e) => e.type === 'missed_tackle')) missed++;
    }
    return { missed, firstTry };
  };
  const good = count((p) => setAttrs([defPlayer(p, 'LE')], { tak: 97, hit: 97 }));
  const bad = count((p) => setAttrs([defPlayer(p, 'LE')], { tak: 35, hit: 35 }));
  assert.ok(good.firstTry > bad.firstTry + 5, `first-contact sacks: tak 97 ${good.firstTry}/60, tak 35 ${bad.firstTry}/60`);
  const statue = count((p) => setAttrs([offPlayer(p, 'QB')], { agi: 35, cod: 35, str: 40, acc: 40 }));
  const houdini = count((p) => setAttrs([offPlayer(p, 'QB')], { agi: 99, cod: 99, str: 95, acc: 95 }));
  assert.ok(houdini.missed > statue.missed, `missed sacks: elusive QB ${houdini.missed}/60, statue ${statue.missed}/60`);
  // missed sacks carry the probability and the geometry they were drawn from
  const r = runLab(freeEdge('R', (p) => setAttrs([defPlayer(p, 'LE')], { tak: 30 })), { seed: 1 });
  const all = [];
  for (let seed = 1; seed <= 30; seed++) all.push(...runLab(freeEdge('R', (p) => setAttrs([defPlayer(p, 'LE')], { tak: 30 })), { seed }).events);
  const miss = all.find((e) => e.type === 'missed_tackle');
  assert.ok(miss && miss.data.sack === true && miss.data.prob < 1 && miss.data.roll >= miss.data.prob, 'a miss is a roll above the odds');
  assert.match(miss.text, /QB slips out of LE's sack attempt/);
  assert.ok(r.world.tick > 0);
});

test('a miss carries the rusher past: he cannot try again at once', () => {
  let checked = 0;
  for (let seed = 1; seed <= 40 && checked < 3; seed++) {
    const w = labWorld(freeEdge('R', (p) => setAttrs([defPlayer(p, 'LE')], { tak: 30 })), { seed });
    let missTick = -1;
    for (let k = 0; k < 300 && !w.dead; k++) {
      labStep(w);
      if (missTick < 0 && w.events.some((e) => e.type === 'missed_tackle')) missTick = w.tick - 1;
    }
    if (missTick < 0) continue;
    checked++;
    const again = w.events.find((e) => (e.type === 'sack' || e.type === 'missed_tackle') && e.actor === 'LE' && e.tick > missTick);
    if (again) assert.ok(again.tick - missTick >= 45, `second attempt ${again.tick - missTick} ticks later`);
  }
  assert.ok(checked > 0);
});

test('hit as he throws: contact during the throwing motion that does not bring him down is a qb_hit', () => {
  let hits = 0;
  let sacks = 0;
  let during = 0;
  for (let seed = 1; seed <= 60; seed++) {
    // the free end arrives at about 1.8 s; the quarterback starts his motion just before that
    const r = runLab(freeEdge('R', (p) => setAttrs([defPlayer(p, 'LE')], { tak: 40 })), { seed, hooks: throwAt(2.05, 0.45), seconds: 3 });
    const hit = r.events.find((e) => e.type === 'qb_hit');
    if (hit) {
      hits++;
      assert.equal(hit.actor, 'LE');
      assert.equal(r.world.stats.qbHit, true);
      assert.equal(qbHitTick(r.world), hit.tick);
      assert.match(hit.text, /LE hits QB (as he throws|just after the throw)/);
      if (hit.data.duringThrow) {
        during++;
        assert.equal(r.world.events.filter((e) => e.type === 'missed_tackle' && e.tick === hit.tick).length, 0);
      } else assert.ok(hit.data.ticksAfterRelease <= QB_HIT_WINDOW_TICKS);
    }
    if (r.sacked) {
      sacks++;
      assert.equal(r.events.find((e) => e.type === 'sack').data.throwing, true, 'sacked in his motion');
    }
    assert.ok(!(r.sacked && r.world.stats.throwTick >= 0), 'never sacked after the ball is gone');
  }
  assert.ok(hits >= 5, `${hits} hits`);
  assert.ok(during >= 1, `${during} hits during the motion`);
  assert.ok(sacks >= 5, `${sacks} strip-sack style sacks in the motion`);
});

test('hit just after the release: an arriving rusher still hits the quarterback, but there is no sack', () => {
  let hits = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const r = runLab(freeEdge('R'), { seed, hooks: throwAt(1.72, 0), seconds: 3 });
    assert.equal(r.sacked, false, 'the ball is out');
    assert.equal(r.world.stats.sacked, false);
    const hit = r.events.find((e) => e.type === 'qb_hit');
    if (hit) {
      hits++;
      assert.equal(hit.data.duringThrow, false);
      assert.ok(hit.data.ticksAfterRelease >= 0 && hit.data.ticksAfterRelease <= QB_HIT_WINDOW_TICKS);
      assert.ok(hit.data.closingSpeed >= 1);
      assert.equal(r.events.filter((e) => e.type === 'qb_hit').length, 1);
    }
  }
  assert.ok(hits >= 10, `${hits}/20 late hits`);
  // a throw well before he arrives: no hit
  const clean = runLab(freeEdge('R'), { seed: 1, hooks: throwAt(1.0, 0), seconds: 3 });
  assert.equal(clean.events.some((e) => e.type === 'qb_hit'), false);
  assert.equal(qbHitTick(clean.world), -1);
});

test('after the throw the contests stop: pairs let go, nobody new locks up, rushers turn to the ball', () => {
  const w = labWorld(defaultPlay(), { seed: 1 });
  const hooks = throwAt(1.6, 0);
  let engagedAtThrow = 0;
  let shedAtThrow = null;
  for (let k = 0; k < 220; k++) {
    labStep(w, hooks);
    const since = w.stats.throwTick >= 0 ? w.tick - 1 - w.stats.throwTick : -1;
    const engaged = w.players.filter((p) => p.team === 'D' && p.engagedWith >= 0);
    if (since === 0) {
      engagedAtThrow = engaged.length;
      shedAtThrow = engaged.map((p) => [p, p.brain.lp.shed]);
    }
    if (since > 0) {
      assert.ok(engaged.length <= engagedAtThrow, 'no new lock-ups once the ball is out');
      assert.equal(w.qb.pressure, 0, 'no pressure on a quarterback without the ball');
      for (const [p, s] of shedAtThrow) assert.ok(p.brain.lp.shed <= s + 1e-9, 'the fight stops: no shed progress');
    }
    if (since === 6) assert.ok(engaged.length > 0, 'they do not let go on the very tick of the release (reaction)');
    if (since > 45) {
      assert.equal(engaged.length, 0, 'everybody has let go within 0.75 s');
      for (const p of w.players) if (p.team === 'O' && p.pos === 'OL') assert.equal(isBlocking(p), false);
    }
  }
  assert.ok(engagedAtThrow >= 3);
  assert.equal(w.events.some((e) => e.type === 'rush_win' && e.tick > w.stats.throwTick), false);
  assert.equal(w.events.some((e) => e.type === 'sack'), false);
  const pursuing = w.players.filter((p) => p.team === 'D' && p.state === 'pursue');
  assert.ok(pursuing.length >= 3, 'the rushers turn and chase the ball');
  for (const p of pursuing) assert.ok(p.intent.tx > p.x, 'downfield, toward the ball');
});

test('reachOf: hands are in the fight until the throw, then they go up (free rushers higher)', () => {
  const w = labWorld(defaultPlay(), { seed: 1 });
  for (let k = 0; k < 70; k++) labStep(w);
  const dt = w.players[w.byId.DT1];
  const q = w.players[w.qb.idx];
  const before = reachOf(w, dt.idx);
  assert.ok(before > 1 && before < dt.d.standingReach);
  q.state = 'qb_windup';
  // he does not know the instant the motion starts: the hands go up once he has SEEN the windup (his reaction time)
  assert.equal(reachOf(w, dt.idx), before, 'no reaction to a windup he has not seen yet');
  for (let k = 0; k <= perception.reactionTicks(dt); k++) {
    w.tick += 1;
    perception.record(w);
  }
  const locked = reachOf(w, dt.idx);
  assert.ok(locked > before);
  const save = dt.engagedWith;
  dt.engagedWith = -1;
  const free = reachOf(w, dt.idx);
  dt.engagedWith = save;
  assert.ok(free > locked && free <= dt.d.jumpReach + 1e-9, `reach ${fx(before)} -> ${fx(locked)} locked / ${fx(free)} free`);
  dt.state = 'down';
  assert.equal(reachOf(w, dt.idx), 0);
  assert.equal(reachOf(w, 99), 0);
});

test('a stunt in the assignment sends the rusher to another lane', () => {
  const yAt = (stunt) => {
    const w = labWorld(freeEdge('L', (p) => {
      const re = defPlayer(p, 'RE');
      re.assignment = { ...re.assignment, contain: false, ...(stunt ? { stunt } : {}) };
    }), { seed: 1 });
    const re = w.players[w.byId.RE];
    let y = null;
    for (let k = 0; k < 120 && !w.dead; k++) {
      labStep(w);
      if (y === null && re.x <= w.losX - 0.2) y = re.y - w.ballY;
    }
    return y;
  };
  const straight = yAt(null);
  const twist = yAt({ lane: 'B_L', delay: 0.1 });
  assert.ok(straight > 2.5, `edge rush crosses the line at y ${fx(straight)}`);
  assert.ok(twist < straight - 0.8, `the twist brings him inside (${fx(twist)})`);
});

test('nothing goes NaN, nobody is launched, engagement stays symmetric across schemes, fronts and coverages', () => {
  const plays = [];
  for (const cov of ['cover3', 'cover0_blitz', 'zone_blitz', 'cover1', 'cover2']) {
    for (const scheme of ['man', 'slide_l', 'slide_r', 'half_slide_l', 'half_slide_r', 'max']) {
      plays.push(playWith(buildPlay({ defense: { coverageId: cov } }), (p) => {
        p.offense.protection.scheme = scheme;
      }));
    }
  }
  plays.push(buildPlay({ formationId: 'i_form', personnel: '21', defense: { personnel: '4-3' } }));
  plays.push(buildPlay({ defense: { personnel: '3-4' } }));
  plays.push(buildPlay({ defense: { personnel: 'dime' } }));
  let seed = 1;
  for (const play of plays) {
    const w = labWorld(play, { seed: seed++ });
    const prev = w.players.map((p) => [p.x, p.y]);
    for (let k = 0; k < 300 && !w.dead; k++) {
      labStep(w);
      assert.ok(Number.isFinite(w.qb.pressure));
      for (const p of w.players) {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.vx) && Number.isFinite(p.vy) && Number.isFinite(p.speed),
          `${p.id} is finite`);
        const step = Math.hypot(p.x - prev[p.idx][0], p.y - prev[p.idx][1]);
        assert.ok(step < 0.45, `${p.id} moved ${fx(step)} yd in one tick`);
        prev[p.idx][0] = p.x;
        prev[p.idx][1] = p.y;
        if (p.engagedWith >= 0) {
          const o = w.players[p.engagedWith];
          assert.equal(o.engagedWith, p.idx);
          assert.notEqual(o.team, p.team);
          assert.notEqual(p.pos, 'QB');
        }
      }
      for (const t of w.metrics.rusherTime) assert.ok(Number.isFinite(t));
    }
  }
});

test('full engine on real plays: line play events are consistent with the result, and replays are identical', () => {
  const outcomes = {};
  let sacks = 0;
  for (const cov of ['cover3', 'cover0_blitz', 'zone_blitz']) {
    for (let seed = 1; seed <= 12; seed++) {
      const play = buildPlay({ defense: { coverageId: cov } });
      const run = () => {
        const w = engine.createWorld(play, { seed, record: false });
        for (let g = 0; g < 1500 && w.phase !== 'dead'; g++) engine.step(w);
        return w;
      };
      const w = run();
      assert.equal(w.phase, 'dead');
      outcomes[w.result.outcome] = (outcomes[w.result.outcome] || 0) + 1;
      const sack = w.events.find((e) => e.type === 'sack');
      assert.equal(w.result.outcome === 'sack', !!sack);
      if (sack) {
        sacks++;
        assert.equal(w.stats.sacked, true);
        assert.ok(w.stats.throwTick < 0, 'a sack means the ball was never thrown');
        assert.ok(w.stats.pressured, 'a sack is preceded by pressure');
      }
      for (const e of w.events) {
        if (e.type === 'rush_win' || e.type === 'block_win') assert.ok(w.stats.throwTick < 0 || e.tick <= w.stats.throwTick + 1, 'no contest results after the throw');
      }
      for (const p of w.players) {
        if (p.engagedWith >= 0) assert.equal(w.players[p.engagedWith].engagedWith, p.idx);
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
      }
      const again = run();
      assert.deepEqual(again.events, w.events);
      assert.deepEqual(again.players.map((p) => [p.x, p.y]), w.players.map((p) => [p.x, p.y]));
    }
  }
  assert.ok(Object.keys(outcomes).length >= 2, JSON.stringify(outcomes));
  assert.ok(sacks < 30, 'the quarterback usually gets the ball out');
});

test('source hygiene: deterministic, no omniscience, no stub header', () => {
  const src = readFileSync(new URL('../../src/sim/linePlay.js', import.meta.url), 'utf8');
  assert.ok(!/BASELINE STUB/.test(src));
  assert.ok(!/Math\.random|Date\.now|performance\.now|new Date/.test(src));
  // the brains never read routes, waypoints or the quarterback's chosen target
  const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/targetIdx|routeWaypoints|\.wps\b|\.route\.points|world\.qb\.(order|read|lastEval|mode)/.test(code));
  assert.ok(!/export default/.test(src));
  // only kinematics moves players: no direct position writes
  assert.ok(!/\b[a-z]+\.(x|y)\s*(\+|-)?=[^=]/.test(code.replace(/\b(EST|OBS|OBS2|BOBS|o|out|pk|p)\.(x|y)\s*=/g, '')), 'no direct writes to player positions');
});
