// The block / rush contest: statistics over seeds, attribute sweeps, Coaching-Lab sliders, one-on-one reps.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultPlay, playWith, normalizePlay, clonePlay, setAttrs, linemen, rushers, labWorld, labStep, labStats, duelPlay, duelStats, dist, DT,
} from './helpers.js';
import { BASE_SHED_SEC, BLOCK_WIN_SEC, DISENGAGE_DIST } from '../../src/sim/linePlay.js';

const N = 40;
const fx = (v) => v.toFixed(2);

function withParams(play, params) {
  return normalizePlay({ ...clonePlay(play), params });
}

test('four-man rush against five linemen: average time to pressure is in the realistic band', () => {
  for (const scheme of ['half_slide_l', 'man']) {
    const s = labStats(playWith(defaultPlay(), (p) => {
      p.offense.protection.scheme = scheme;
    }), N);
    assert.ok(s.mean >= 2.4 && s.mean <= 3.6, `${scheme}: mean time to pressure ${fx(s.mean)} s`);
    assert.ok(s.pressureRate > 0.8, 'a quarterback who never throws is eventually pressured');
    // it is a spread, not a clock
    const lo = Math.min(...s.times);
    const hi = Math.max(...s.times);
    assert.ok(hi - lo > 0.8, `times spread from ${fx(lo)} to ${fx(hi)}`);
    assert.ok(new Set(s.times.map((t) => t.toFixed(2))).size >= 10);
  }
});

test('elite line vs weak rush holds clearly longer than weak line vs elite rush', () => {
  const elite = playWith(defaultPlay(), (p) => {
    setAttrs(linemen(p), { pbk: 95, anc: 95, ftw: 95, str: 95 });
    setAttrs(rushers(p), { pmv: 60, fmv: 60, bsh: 60, str: 60 });
  });
  const weak = playWith(defaultPlay(), (p) => {
    setAttrs(linemen(p), { pbk: 60, anc: 60, ftw: 60, str: 60 });
    setAttrs(rushers(p), { pmv: 95, fmv: 95, bsh: 95, str: 95 });
  });
  const a = labStats(elite, N);
  const b = labStats(weak, N);
  const mid = labStats(defaultPlay(), N);
  assert.ok(a.mean - b.mean >= 0.8, `mean time to pressure ${fx(a.mean)} vs ${fx(b.mean)}`);
  assert.ok(a.mean > mid.mean && mid.mean > b.mean, 'the default matchup sits between them');
  assert.ok(b.sackRate >= a.sackRate + 0.5, `sack rate ${a.sackRate} vs ${b.sackRate}`);
  assert.ok(b.sackRate > 0.9);
  assert.ok(b.mean > 0.9, 'even a total mismatch is not instant: the rusher still has to get there');
});

test('blockers do not hold forever against elite rushers', () => {
  const play = playWith(defaultPlay(), (p) => setAttrs(rushers(p), { pmv: 97, fmv: 97, bsh: 97, str: 95 }));
  const s = labStats(play, N, { seconds: 6 });
  assert.equal(s.pressureRate, 1);
  assert.ok(Math.max(...s.times) < 4.5, `slowest pressure ${fx(Math.max(...s.times))} s`);
});

test('every blocker attribute buys time when swept 50 -> 95 (pbk, anc, ftw, str)', () => {
  for (const a of ['pbk', 'anc', 'ftw', 'str']) {
    const lo = labStats(playWith(defaultPlay(), (p) => setAttrs(linemen(p), { [a]: 50 })), N);
    const hi = labStats(playWith(defaultPlay(), (p) => setAttrs(linemen(p), { [a]: 95 })), N);
    assert.ok(hi.mean > lo.mean + 0.25, `${a}: time to pressure ${fx(lo.mean)} -> ${fx(hi.mean)}`);
    assert.ok(hi.sackRate <= lo.sackRate, `${a}: sack rate ${lo.sackRate} -> ${hi.sackRate}`);
  }
});

test('every rusher attribute costs time when swept 50 -> 95 (bsh, pmv, fmv, str)', () => {
  for (const a of ['bsh', 'pmv', 'fmv', 'str']) {
    const lo = labStats(playWith(defaultPlay(), (p) => setAttrs(rushers(p), { [a]: 50 })), N);
    const hi = labStats(playWith(defaultPlay(), (p) => setAttrs(rushers(p), { [a]: 95 })), N);
    assert.ok(hi.mean < lo.mean - 0.05, `${a}: time to pressure ${fx(lo.mean)} -> ${fx(hi.mean)}`);
    assert.ok(hi.sackRate > lo.sackRate + 0.1, `${a}: sack rate ${lo.sackRate} -> ${hi.sackRate}`);
  }
});

test('bull rush: power move, strength and block shedding beat the anchor; the pocket is driven back', () => {
  const duel = (opts) => duelStats(duelPlay('DT1', 'C', { move: 'power', ...opts }), 30);
  for (const a of ['pmv', 'str', 'bsh']) {
    const lo = duel({ rusher: { [a]: 50 } });
    const hi = duel({ rusher: { [a]: 95 } });
    assert.ok(hi.tWin < lo.tWin - 0.4, `rusher ${a}: time to win ${fx(lo.tWin)} -> ${fx(hi.tWin)}`);
    assert.ok(hi.push >= lo.push, `rusher ${a}: blocker driven back ${fx(lo.push)} -> ${fx(hi.push)} yd`);
  }
  for (const a of ['anc', 'str', 'pbk']) {
    const lo = duel({ blocker: { [a]: 50 } });
    const hi = duel({ blocker: { [a]: 95 } });
    assert.ok(hi.tWin > lo.tWin + 0.4, `blocker ${a}: time to win ${fx(lo.tWin)} -> ${fx(hi.tWin)}`);
    assert.ok(hi.push < lo.push, `blocker ${a}: driven back ${fx(lo.push)} -> ${fx(hi.push)} yd`);
  }
  // finesse skill and footwork are irrelevant to a pure bull rush
  const f0 = duel({ rusher: { fmv: 50 } });
  const f1 = duel({ rusher: { fmv: 95 } });
  assert.equal(f0.tWin, f1.tWin);
  // the anchor decides how far the pocket collapses
  const soft = duel({ blocker: { anc: 40, str: 45 }, rusher: { pmv: 95, str: 95 } });
  const firm = duel({ blocker: { anc: 95, str: 95 }, rusher: { pmv: 60, str: 60 } });
  assert.ok(soft.push > firm.push + 0.8, `pocket depth lost: ${fx(soft.push)} vs ${fx(firm.push)} yd`);
});

test('speed rush: finesse move against footwork and agility decides the edge', () => {
  const duel = (opts) => duelStats(duelPlay('RE', 'LT', { move: 'finesse', ...opts }), 30, { blockerId: 'LT' });
  const fLo = duel({ rusher: { fmv: 50 } });
  const fHi = duel({ rusher: { fmv: 95 } });
  assert.ok(fHi.tWin < fLo.tWin - 0.4, `rusher fmv: ${fx(fLo.tWin)} -> ${fx(fHi.tWin)}`);
  const wLo = duel({ blocker: { ftw: 50 } });
  const wHi = duel({ blocker: { ftw: 95 } });
  assert.ok(wHi.tWin > wLo.tWin + 0.4, `blocker ftw: ${fx(wLo.tWin)} -> ${fx(wHi.tWin)}`);
  const aLo = duel({ blocker: { agi: 40, ftw: 60 } });
  const aHi = duel({ blocker: { agi: 95, ftw: 60 } });
  assert.ok(aHi.tWin >= aLo.tWin, `blocker agi: ${fx(aLo.tWin)} -> ${fx(aHi.tWin)}`);
  // a tackle with poor feet loses the edge outright: the win is a corner turned, with the rusher beside him
  const w = labWorld(duelPlay('RE', 'LT', { move: 'finesse', rusher: { fmv: 97, acc: 95, agi: 95 }, blocker: { ftw: 45, agi: 45 } }), { seed: 2 });
  for (let k = 0; k < 300 && !w.events.some((e) => e.type === 'rush_win'); k++) labStep(w);
  const ev = w.events.find((e) => e.type === 'rush_win');
  assert.ok(ev, 'he wins');
  assert.equal(ev.data.move, 'finesse');
  assert.equal(ev.data.how, 'edge');
  assert.match(ev.text, /turns the corner on LT/);
});

test('the rusher picks his move from his own skills and the blocker in front of him', () => {
  const moveOf = (opts) => {
    const w = labWorld(duelPlay('RE', 'LT', opts), { seed: 1 });
    const r = w.players[w.byId.RE];
    for (let k = 0; k < 200 && r.engagedWith < 0; k++) labStep(w);
    assert.ok(r.engagedWith >= 0, 'they lock up');
    return r.brain.lp.move;
  };
  assert.equal(moveOf({ rusher: { pmv: 97, str: 95, fmv: 40 }, blocker: { anc: 55, ftw: 90 } }), 'power');
  assert.equal(moveOf({ rusher: { pmv: 40, str: 55, fmv: 97 }, blocker: { anc: 95, str: 95, ftw: 55 } }), 'finesse');
  // the assignment can call it
  assert.equal(moveOf({ move: 'power', rusher: { pmv: 40, fmv: 97 } }), 'power');
  assert.equal(moveOf({ move: 'finesse', rusher: { pmv: 97, fmv: 40 } }), 'finesse');
});

test('a stalled rusher counters with his other move and keeps only part of his progress', () => {
  // power is hopeless against this anchor, the edge is there for the taking: but he starts with whatever is quicker
  // at first contact (momentum flatters the bull rush) and has to find the counter
  let countered = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const w = labWorld(duelPlay('RE', 'LT', { rusher: { pmv: 80, fmv: 82, str: 80 }, blocker: { anc: 80, ftw: 78, pbk: 85 } }), { seed });
    const r = w.players[w.byId.RE];
    let first = null;
    let prevShed = 0;
    for (let k = 0; k < 420 && w.phase !== 'dead'; k++) {
      labStep(w);
      if (r.engagedWith < 0) {
        prevShed = 0;
        continue;
      }
      if (first === null) first = r.brain.lp.move;
      else if (r.brain.lp.move !== first) {
        countered++;
        assert.ok(r.brain.lp.shed <= prevShed + 0.02, 'the counter does not add progress');
        break;
      }
      prevShed = r.brain.lp.shed;
    }
  }
  assert.ok(countered >= 1, `a counter move happened on ${countered}/20 seeds`);
});

test('a double team sums resistance: the same rusher needs much longer against two', () => {
  const solo = duelStats(duelPlay('DT1', 'C'), 30);
  const dbl = duelStats(duelPlay('DT1', 'C', { helpers: ['LG'] }), 30);
  assert.ok(solo.winRate > 0.9);
  assert.ok(dbl.tWin > solo.tWin + 1.0, `time to win ${fx(solo.tWin)} -> ${fx(dbl.tWin)}`);
  assert.ok(dbl.push < solo.push, `pocket push ${fx(solo.push)} -> ${fx(dbl.push)} yd`);
  assert.ok(dbl.blockWins > 0.6, 'the double team is credited block wins');
});

test('momentum: a rusher who arrives with a run-up drives the blocker further than one who starts chest to chest', () => {
  // same rusher, same blocker: MIKE blitzing from depth vs MIKE walked up onto the line
  const pushOf = (depth) => {
    let sum = 0;
    let mom = 0;
    const n = 20;
    for (let seed = 1; seed <= n; seed++) {
      const play = duelPlay('MIKE', 'C', {
        move: 'power',
        rusher: { pmv: 85, str: 85, bsh: 60 },
        edit: (p) => {
          const m = p.defense.players.find((d) => d.id === 'MIKE');
          m.assignment = { type: 'blitz', lane: 'A_R', move: 'power' };
          m.align = { dx: depth, dy: -0.3 };
          // the tackles are dropping in this drill: stand them out of the blitzer's way
          p.defense.players.find((d) => d.id === 'DT1').align = { dx: 1, dy: 6 };
          p.defense.players.find((d) => d.id === 'DT2').align = { dx: 1, dy: -6 };
        },
      });
      const w = labWorld(play, { seed });
      const r = w.players[w.byId.MIKE];
      const b = w.players[w.byId.C];
      let x0 = null;
      let t0 = -1;
      for (let k = 0; k < 300 && w.phase !== 'dead'; k++) {
        labStep(w);
        if (x0 === null && r.engagedWith === b.idx) {
          x0 = b.x;
          t0 = w.tick;
          mom += r.brain.lp.mom;
        }
        if (x0 !== null && w.tick - t0 === 45) {
          sum += x0 - b.x;
          break;
        }
      }
    }
    return { push: sum / n, mom: mom / n };
  };
  const near = pushOf(1.0);
  const far = pushOf(5.5);
  assert.ok(far.mom > near.mom + 0.05, `momentum bonus at contact ${fx(near.mom)} -> ${fx(far.mom)}`);
  assert.ok(far.push > near.push, `blocker driven ${fx(near.push)} -> ${fx(far.push)} yd in 0.75 s`);
});

test('fatigue weakens whoever is tired', () => {
  const run = (who) => duelStats(duelPlay('DT1', 'C', { move: 'power' }), 20, {
    hooks: {
      after: (w) => {
        if (who) w.players[w.byId[who]].fatigue = 1;
      },
    },
  });
  const fresh = run(null);
  const tiredBlocker = run('C');
  const tiredRusher = run('DT1');
  assert.ok(tiredBlocker.tWin < fresh.tWin - 0.2, `tired blocker: ${fx(fresh.tWin)} -> ${fx(tiredBlocker.tWin)}`);
  assert.ok(tiredRusher.tWin > fresh.tWin + 0.2, `tired rusher: ${fx(fresh.tWin)} -> ${fx(tiredRusher.tWin)}`);
});

test('the contest is continuous with small seeded variance: no coin flip per rep', () => {
  const s = duelStats(duelPlay('DT1', 'C', { move: 'power' }), 40);
  const lo = Math.min(...s.times);
  const hi = Math.max(...s.times);
  assert.ok(hi > lo + 0.3, 'rep quality varies with the seed');
  assert.ok(hi < lo * 2.2, `but an even matchup stays an even matchup (${fx(lo)} .. ${fx(hi)} s)`);
  assert.ok(Math.abs(s.tWin - BASE_SHED_SEC) < 1.2, `an average rep lasts about BASE_SHED_SEC (${fx(s.tWin)} s)`);
  // variance.rush = 0 removes the rep-quality draw (per-play player variance is separate and also seeded)
  const flat = duelPlay('DT1', 'C', { move: 'power', edit: (p) => {
    p.variance = { ...p.variance, rush: 0 };
  } });
  const f = duelStats(flat, 40);
  assert.ok(Math.max(...f.times) - Math.min(...f.times) < 0.6 * (hi - lo),
    `the rush-variance slider narrows the spread (${fx(Math.min(...f.times))} .. ${fx(Math.max(...f.times))} s)`);
  // shed progress is monotone within a move (no resets by dice)
  const w = labWorld(duelPlay('DT1', 'C', { move: 'power' }), { seed: 5 });
  const r = w.players[w.byId.DT1];
  let prev = 0;
  let ticks = 0;
  for (let k = 0; k < 400 && !w.events.some((e) => e.type === 'rush_win'); k++) {
    labStep(w);
    if (r.engagedWith < 0) continue;
    assert.ok(r.brain.lp.shed >= prev - 1e-9);
    assert.ok(r.brain.lp.shed - prev < 0.05, 'progress accumulates gradually');
    prev = r.brain.lp.shed;
    ticks++;
  }
  assert.ok(ticks > 60);
});

test('a block that stalemates is credited a block_win once, with plain-English text', () => {
  const w = labWorld(duelPlay('DT1', 'C', { blocker: { pbk: 97, anc: 97, str: 97, ftw: 95 }, rusher: { pmv: 55, fmv: 50, bsh: 50, str: 55 } }), { seed: 1 });
  for (let k = 0; k < 420; k++) labStep(w);
  const wins = w.events.filter((e) => e.type === 'block_win');
  assert.equal(wins.length, 1);
  assert.equal(wins[0].actor, 'C');
  assert.equal(wins[0].target, 'DT1');
  assert.ok(wins[0].t >= BLOCK_WIN_SEC);
  assert.match(wins[0].text, /C has stoned DT1's rush/);
  assert.equal(w.events.filter((e) => e.type === 'rush_win').length, 0);
  assert.equal(w.stats.pressured, false);
});

test('engaged pairs stay in body contact: no interpenetration, no jitter, blocker between rusher and quarterback', () => {
  for (const play of [defaultPlay(), duelPlay('DT1', 'C', { move: 'power' }), duelPlay('RE', 'LT', { move: 'finesse' })]) {
    for (let seed = 1; seed <= 6; seed++) {
      const w = labWorld(play, { seed });
      const q = w.players[w.qb.idx];
      const prev = new Map();
      const since = new Map();
      for (let k = 0; k < 300 && w.phase !== 'dead'; k++) {
        labStep(w);
        for (const r of w.players) {
          if (r.team !== 'D' || r.engagedWith < 0) {
            prev.delete(r.idx);
            since.delete(r.idx);
            continue;
          }
          const b = w.players[r.engagedWith];
          assert.equal(b.engagedWith, r.idx, 'engagement is symmetric');
          assert.equal(b.team, 'O');
          const c = r.d.bodyRadius + b.d.bodyRadius;
          const d = dist(r, b);
          const held = (since.get(r.idx) ?? 0) + 1;
          since.set(r.idx, held);
          assert.ok(d < DISENGAGE_DIST);
          if (held > 12) {
            assert.ok(d > c - 0.06, `bodies overlap: ${fx(d)} < ${fx(c)}`);
            assert.ok(d < c + 0.25, `bodies drift apart: ${fx(d)}`);
            // the blocker is on the quarterback's side of the rusher
            assert.ok(dist(b, q) < dist(r, q) + 0.05, 'blocker stays between rusher and quarterback');
          }
          const was = prev.get(r.idx);
          if (was) {
            const step = Math.hypot(r.x - was.rx, r.y - was.ry);
            const stepB = Math.hypot(b.x - was.bx, b.y - was.by);
            assert.ok(step < 0.2 && stepB < 0.2, `no teleporting (${fx(step)}, ${fx(stepB)} yd in a tick)`);
            if (was.pdx !== undefined && held > 12) {
              // no jitter: the rusher does not reverse direction with a visible step tick after tick
              const dot = (r.x - was.rx) * was.pdx + (r.y - was.ry) * was.pdy;
              assert.ok(dot > -0.0025, 'the pair does not oscillate');
            }
            prev.set(r.idx, { rx: r.x, ry: r.y, bx: b.x, by: b.y, pdx: r.x - was.rx, pdy: r.y - was.ry });
          } else prev.set(r.idx, { rx: r.x, ry: r.y, bx: b.x, by: b.y });
        }
      }
    }
  }
});

test('Coaching-Lab sliders are live: rush win rate, block strength', () => {
  const base = labStats(defaultPlay(), N);
  const rushUp = labStats(withParams(defaultPlay(), { rushWinRateScale: 1.5 }), N);
  const rushDown = labStats(withParams(defaultPlay(), { rushWinRateScale: 0.7 }), N);
  assert.ok(rushUp.mean < base.mean - 0.4 && rushDown.mean > base.mean + 0.4,
    `rushWinRateScale 0.7 / 1 / 1.5: ${fx(rushDown.mean)} / ${fx(base.mean)} / ${fx(rushUp.mean)}`);
  const blockUp = labStats(withParams(defaultPlay(), { blockStrengthScale: 1.5 }), N);
  const blockDown = labStats(withParams(defaultPlay(), { blockStrengthScale: 0.7 }), N);
  assert.ok(blockUp.mean > base.mean + 0.4 && blockDown.mean < base.mean - 0.4,
    `blockStrengthScale 0.7 / 1 / 1.5: ${fx(blockDown.mean)} / ${fx(base.mean)} / ${fx(blockUp.mean)}`);
  assert.ok(rushUp.sackRate >= base.sackRate && blockUp.sackRate < base.sackRate);
});

test('determinism: the same seed gives the same reps, different seeds differ', () => {
  const snap = (seed) => {
    const w = labWorld(defaultPlay(), { seed });
    for (let k = 0; k < 330 && w.phase !== 'dead'; k++) labStep(w);
    return JSON.stringify({
      p: w.players.map((p) => [p.x, p.y, p.vx, p.vy, p.engagedWith, p.state]),
      e: w.events,
      s: w.stats,
      q: w.qb.pressure,
      t: w.tick,
    });
  };
  assert.equal(snap(11), snap(11));
  assert.equal(snap(12), snap(12));
  assert.notEqual(snap(11), snap(12));
  assert.ok(DT > 0);
});
