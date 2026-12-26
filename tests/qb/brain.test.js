// qbBrain: the decision cycle - pre-snap read, drop, progression, throw / hot / throwaway / scramble - and the
// decision log that explains it. Staged pictures (helpers.stage + runQb) isolate the quarterback: only perception and
// his brain tick, everybody else stands where the test put him. Real plays cover the integrated behaviour.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DT, defaultPlay, quiet, stage, runQb, standardPicture, laneSpot, withProgression, withSituation, withAttrs, withQb,
  withDefense, withBlockers, withOverrides, parkedZone, runPlay, seedList, readOrder, firstEvent, mean, TERMINAL_QB_EVENTS,
} from './helpers.js';
import { describeDecision, decisionLog, QB_DECISION_EVENTS } from '../../src/sim/qbBrain.js';

const BASE = quiet(withProgression(defaultPlay(), ['Z', 'X', ['RB', 'checkdown']]));
const thrown = (w) => firstEvent(w.events, 'throw_release');
const committed = (w) => firstEvent(w.events, 'throw_commit');

test('integrity rule 4: an underneath linebacker in the lane - no bullet to the wide-open first read, a lane_blocked event names him, the QB progresses', () => {
  const probe = stage(BASE, standardPicture());
  const spot = laneSpot(probe, 2);

  // control: nobody in the lane -> he throws it to Z on the first read
  const clear = runQb(stage(BASE, standardPicture()), 6);
  const rel = thrown(clear);
  assert.ok(rel, 'with the lane clear he throws');
  assert.equal(rel.target, 'Z');
  assert.equal(committed(clear).data.how, 'read');
  assert.equal(clear.events.filter((e) => e.type === 'lane_blocked').length, 0, 'no lane event when the lane is clear');
  assert.deepEqual(readOrder(clear.events), ['Z'], 'thrown on the first read');
  assert.ok(rel.t < 1.6, `on time (${rel.t}s)`);

  // the same picture, the same 5 yd of separation, MIKE standing on the line from the passer to the receiver
  const lane = runQb(stage(BASE, standardPicture({ MIKE: spot })), 6);
  const ev = firstEvent(lane.events, 'lane_blocked');
  assert.ok(ev, 'a lane_blocked decision event is logged');
  assert.equal(ev.target, 'Z');
  assert.match(ev.text, /MIKE/, 'the text names the linebacker');
  assert.match(ev.text, /lane/i);
  assert.equal(ev.data.laneBlockerId, 'MIKE');
  assert.equal(ev.data.laneBlocked, true);
  assert.ok(Math.abs(ev.data.sep - 5) < 0.3, `the receiver had ${ev.data.sep} yd of separation and it did not matter`);
  const order = readOrder(lane.events);
  assert.deepEqual(order.slice(0, 2), ['Z', 'X'], 'he progresses to the next read');
  assert.ok(ev.t < 1.3, `he gets off the blocked read in rhythm (${ev.t}s)`);
  for (const c of lane.events.filter((e) => e.type === 'throw_commit' || e.type === 'throw_release')) {
    assert.notEqual(c.target, 'Z', 'the ball is never thrown into the linebacker');
  }
  // moving him a few yards off the line re-opens the throw
  const off = runQb(stage(BASE, standardPicture({ MIKE: [spot[0], spot[1] + 6] })), 6);
  assert.equal(thrown(off).target, 'Z');
});

test('progression order is honoured, and the read time scales with processing (pro)', () => {
  const covered = {
    keep: [],
    place: { Z: [10, -6], CB2: [10.3, -6.3], X: [9, 12], CB1: [9.3, 12.3], H: [4, 7], NB: [4.3, 7.3], RB: [-3, -8], SS: [-3, -8.4], Y: [22, -3], FS: [22.3, -3] },
  };
  for (const order of [['Z', 'X', 'H'], ['H', 'Z', 'X'], ['X', 'H', 'Z']]) {
    const w = runQb(stage(quiet(withProgression(defaultPlay(), order)), covered), 2.6);
    assert.deepEqual(readOrder(w.events).slice(0, 3), order, `reads ${order.join(' > ')} in the designed order`);
    assert.equal(thrown(w), null, 'nobody is open: no throw in the first cycle');
    const rejects = w.events.filter((e) => e.type === 'read_reject');
    assert.ok(rejects.length >= 2);
    assert.ok(order.indexOf(rejects[0].target) >= 0 && rejects[0].text.indexOf(rejects[0].target) >= 0 && /covered|coverage|leverage|window/.test(rejects[0].text),
      `each rejection is explained (${rejects[0].text})`);
  }
  // third read open: the faster processor gets there - and throws - sooner
  const thirdOpen = JSON.parse(JSON.stringify(covered));
  thirdOpen.place.NB = [4, 15];
  const play = quiet(withProgression(defaultPlay(), ['Z', 'X', 'H']));
  const fast = runQb(stage(withAttrs(play, 'QB', { pro: 97 }), thirdOpen), 6);
  const slow = runQb(stage(withAttrs(play, 'QB', { pro: 35 }), thirdOpen), 6);
  const dFast = fast.players[fast.qb.idx].d;
  const dSlow = slow.players[slow.qb.idx].d;
  assert.ok(dSlow.readTime > dFast.readTime * 1.4, `derived read time ${dFast.readTime} vs ${dSlow.readTime}`);
  for (const w of [fast, slow]) {
    assert.deepEqual(readOrder(w.events).slice(0, 3), ['Z', 'X', 'H']);
    assert.equal(thrown(w).target, 'H', 'the open third read gets the ball');
  }
  const at = (w, id) => w.events.find((e) => e.type === 'read_start' && e.target === id).t;
  assert.ok(at(slow, 'X') > at(fast, 'X') + 0.15, `2nd read starts ${at(fast, 'X')}s vs ${at(slow, 'X')}s`);
  assert.ok(at(slow, 'H') > at(fast, 'H') + 0.3, `3rd read starts ${at(fast, 'H')}s vs ${at(slow, 'H')}s`);
  assert.ok(thrown(slow).t > thrown(fast).t + 0.3, `release ${thrown(fast).t}s vs ${thrown(slow).t}s`);
  // the Coaching-Lab processing scale stretches the same reads
  const scaled = JSON.parse(JSON.stringify(withAttrs(play, 'QB', { pro: 97 })));
  scaled.params = Object.assign({}, scaled.params, { qbProcessingScale: 2 });
  const lab = runQb(stage(scaled, thirdOpen), 6);
  assert.ok(thrown(lab).t > thrown(fast).t + 0.3, 'P.qbProcessingScale slows the progression');
});

test('down & distance: 3rd & 8 passes up the open 4-yd route for the one past the sticks; 1st & 10 takes it', () => {
  const play = quiet(withProgression(defaultPlay(), ['H', 'Z']));
  const pic = { keep: [], place: { Z: [11, -6], CB2: [11, -14], H: [4, 7], NB: [4, 15], X: [9, 12], CB1: [9, 12.5], RB: [-3, -8], SS: [-3, -8.5], Y: [30, 15], FS: [30, 15.5] } };
  const first = runQb(stage(withSituation(play, { down: 1, distance: 10 }), pic), 6);
  assert.equal(thrown(first).target, 'H', '1st & 10: the open short throw is taken');
  assert.deepEqual(readOrder(first.events), ['H']);

  const third = runQb(stage(withSituation(play, { down: 3, distance: 8 }), pic), 6);
  assert.equal(thrown(third).target, 'Z', '3rd & 8: he works to the route past the marker');
  assert.deepEqual(readOrder(third.events), ['H', 'Z']);
  const passUp = third.events.find((e) => e.type === 'read_progress' && e.target === 'H');
  assert.ok(passUp, 'the pass-up is logged');
  assert.match(passUp.text, /short of the sticks on 3rd & 8/);
  assert.ok(firstEvent(third.events, 'window_open', (e) => e.target === 'H'), 'H was open - it was a choice');

  // 3rd & 3: the same 4-yd route IS the first down
  const short = runQb(stage(withSituation(play, { down: 3, distance: 3 }), pic), 6);
  assert.equal(thrown(short).target, 'H');
  // 3rd & 8 with nothing open past the sticks: he comes back to the short one rather than take a sack
  const only = JSON.parse(JSON.stringify(pic));
  only.place.CB2 = [11.3, -6.3];
  const back = runQb(stage(withSituation(play, { down: 3, distance: 8 }), only), 6);
  assert.equal(thrown(back).target, 'H', 'the short completion beats no completion');
  assert.ok(thrown(back).t > thrown(first).t, 'but only after looking for the first down');
});

test('the ball never leaves before the wind-up is complete; while winding up he is committed', () => {
  const w = stage(BASE, standardPicture());
  let commitTick = -1;
  let windupTicks = 0;
  runQb(w, 6, (world) => {
    if (world.qb.mode === 'windup') {
      if (commitTick < 0) commitTick = world.tick;
      windupTicks++;
      assert.equal(world.ball.state, 'held', 'ball still in his hand during the wind-up');
    }
    return false;
  });
  const c = committed(w);
  const r = thrown(w);
  const rel = w.players[w.qb.idx].d.releaseTime;
  assert.ok(c && r && commitTick >= 0);
  assert.ok(r.t - c.t >= rel - 2 * DT, `release ${r.t} - commit ${c.t} >= release time ${rel}`);
  assert.ok(windupTicks >= Math.round(rel / DT) - 1);
  // a slower release (attribute) takes longer
  const quick = runQb(stage(withAttrs(BASE, 'QB', { pro: 99, agi: 99, thp: 99 }), standardPicture()), 6);
  const slow = runQb(stage(withAttrs(BASE, 'QB', { pro: 30, agi: 30, thp: 60 }), standardPicture()), 6);
  const gap = (x) => thrown(x).t - committed(x).t;
  assert.ok(gap(slow) > gap(quick) + 0.05, `wind-up ${gap(quick)}s vs ${gap(slow)}s`);

  // real plays, every coverage: commit always precedes the release by (nearly) the full release time - hot throws
  // use the compact motion, never less than 85 % of it
  let n = 0;
  for (const coverageId of ['cover3', 'cover1', 'cover0_blitz']) {
    for (const seed of seedList(30)) {
      const { events, world } = runPlay(withDefense(defaultPlay(), { coverageId }), { seed, record: false });
      const out = events.find((e) => e.type === 'throw_release' || e.type === 'throwaway');
      if (!out) continue;
      const commits = events.filter((e) => e.type === 'throw_commit' && e.t <= out.t);
      assert.ok(commits.length > 0, `${coverageId} seed ${seed}: a release without a commit`);
      const last = commits[commits.length - 1];
      const need = world.players[world.qb.idx].d.releaseTime;
      assert.ok(out.t - last.t >= 0.85 * need - 2 * DT, `${coverageId} seed ${seed}: released ${out.t - last.t}s after the commit (needs ${need}s)`);
      n++;
    }
  }
  assert.ok(n > 60);
});

test('anticipation: a high-ant quarterback releases the dig before the break, a low-ant one waits to see it', () => {
  const mk = (ant) => {
    let play = withBlockers(defaultPlay(), ['H', 'RB', 'Y']);
    play = withProgression(play, ['Z', 'X']);
    play = withAttrs(play, 'QB', { ant, awr: 80 });
    // the coverage is parked away from the dig so the only question is WHEN he lets it go
    return withOverrides(play, {
      MIKE: parkedZone(5, 14, 3), WILL: parkedZone(5, 20, 3), NB: parkedZone(5, 8, 3), SS: parkedZone(25, 20, 4),
      FS: parkedZone(30, 0, 4), CB2: parkedZone(25, -22, 4),
      CB1: { type: 'man', targetId: 'X', technique: 'off', leverage: 'inside', cushion: 5 },
    });
  };
  // when Z's dig breaks (measured with a quarterback who is slow enough for the break to happen first)
  const breaks = [];
  const low = [];
  const high = [];
  const seeds = seedList(8);
  for (const seed of seeds) {
    const lo = runPlay(mk(30), { seed, record: false });
    const hi = runPlay(mk(99), { seed, record: false });
    const br = lo.events.find((e) => e.type === 'route_break' && e.actor === 'Z');
    const rl = lo.events.find((e) => e.type === 'throw_release' && e.target === 'Z');
    const rh = hi.events.find((e) => e.type === 'throw_release' && e.target === 'Z');
    if (!br || !rl || !rh) continue; // a rusher in the lane / a sack on that seed
    // (a rusher who jumps the lane during the windup makes him pull the ball down: not a timing sample either)
    if (hi.events.some((e) => e.type === 'window_closed' && e.t < rh.t && /pulls the ball down/.test(e.text))) continue;
    breaks.push(br.t);
    low.push(rl.t);
    high.push(rh.t);
    assert.ok(rh.t < br.t + 0.05, `seed ${seed}: ant 99 released at ${rh.t}s, before the break at ${br.t}s`);
    assert.ok(rl.t > br.t, `seed ${seed}: ant 30 released at ${rl.t}s, after the break at ${br.t}s`);
    const antic = hi.events.find((e) => e.type === 'anticipation');
    assert.ok(antic && antic.target === 'Z', 'the anticipation throw is logged');
    assert.match(antic.text, /before his break/);
    assert.equal(hi.events.find((e) => e.type === 'throw_commit').data.how, 'anticipation');
    assert.ok(hi.world.players[hi.world.qb.idx].d.anticipationLead > lo.world.players[lo.world.qb.idx].d.anticipationLead + 0.2);
  }
  assert.ok(breaks.length >= 6, `enough clean samples (${breaks.length})`);
  assert.ok(mean(low) - mean(high) > 0.3, `mean release ${mean(high)}s (ant 99) vs ${mean(low)}s (ant 30)`);
  // the plan's anticipation slider scales how early he may let it go
  const early = runPlay(withQb(mk(99), { anticipation: 1 }), { seed: seeds[0], record: false }).events.find((e) => e.type === 'throw_release');
  const late = runPlay(withQb(mk(99), { anticipation: 0 }), { seed: seeds[0], record: false }).events.find((e) => e.type === 'throw_release');
  assert.ok(early && late && early.target === 'Z' && late.target === 'Z');
  assert.ok(late.t > early.t + 0.15, `anticipation slider 1 -> released ${early.t}s, slider 0 -> ${late.t}s`);
});

test('a free rusher gets the ball out faster: hot throws and throwaways against the blitz', () => {
  const seeds = seedList(30);
  const run = (coverageId) => seeds.map((seed) => runPlay(withDefense(defaultPlay(), { coverageId }), { seed, record: false }));
  const out = (r) => r.events.find((e) => e.type === 'throw_release' || e.type === 'throwaway');
  const blitz = run('cover0_blitz');
  const clean = run('cover1');
  const tb = blitz.map(out).filter(Boolean).map((e) => e.t);
  const tc = clean.map(out).filter(Boolean).map((e) => e.t);
  assert.ok(tb.length >= 15 && tc.length >= 20);
  assert.ok(mean(tb) < mean(tc) - 0.25, `ball out in ${mean(tb)}s against the blitz vs ${mean(tc)}s from a clean pocket`);
  const hot = (rs) => rs.filter((r) => r.events.some((e) => (e.type === 'throw_commit' && (e.data.how === 'hot' || e.data.how === 'throwaway')) || e.type === 'throwaway' || e.type === 'hot_read')).length;
  assert.ok(hot(blitz) >= hot(clean) + 8, `hot throws / throwaways: ${hot(blitz)} against the blitz, ${hot(clean)} without`);
  // the hot throw explains itself: it names the free rusher and how long the QB had
  const hotCommit = blitz.map((r) => r.events.find((e) => e.type === 'throw_commit' && e.data.how === 'hot')).filter(Boolean);
  assert.ok(hotCommit.length >= 5, `hot throws against the blitz (${hotCommit.length}/30)`);
  for (const e of hotCommit) assert.match(e.text, /Free rusher [A-Z0-9]+ \d\.\ds away: QB throws hot to/);
  // hot throws come out earlier than progression throws on the same play call
  const hotT = hotCommit.map((e) => e.t);
  assert.ok(mean(hotT) < mean(tc) - 0.3, `hot commits at ${mean(hotT)}s`);
});

test('disguise: a two-high show that rotates to Cover 3 misleads the pre-snap read and costs time; an honest shell does not', () => {
  const seeds = seedList(12);
  let fooled = 0;
  let caught = 0;
  let honestChanged = 0;
  const delays = [];
  for (const seed of seeds) {
    const honest = runPlay(withDefense(defaultPlay(), { coverageId: 'cover3', disguiseId: null }), { seed, record: false });
    const disg = runPlay(withDefense(defaultPlay(), { coverageId: 'cover3', disguiseId: 'cover2_shell' }), { seed, record: false });
    const hp = honest.events.find((e) => e.type === 'presnap_read');
    const dp = disg.events.find((e) => e.type === 'presnap_read');
    assert.equal(hp.data.shell, 'single-high');
    assert.equal(hp.data.guess, 'Cover 3', 'honest shell: he reads the call');
    assert.equal(dp.data.shell, 'two-high', 'he can only read what they show');
    if (dp.data.guess !== 'Cover 3') fooled++;
    if (honest.events.some((e) => e.type === 'postsnap_confirm' && e.data.changed)) honestChanged++;
    const turn = disg.events.find((e) => e.type === 'postsnap_confirm' && e.data.changed);
    if (turn) {
      caught++;
      delays.push(turn.data.delay);
      assert.equal(turn.data.shell, 'single-high');
      assert.equal(turn.data.was, 'two-high');
      assert.ok(turn.data.delay > 0, 'being fooled costs processing time');
      assert.match(turn.text, /disguise/);
      assert.ok(turn.t > 0.4, 'he finds out only after the snap, when the safeties declare');
    }
  }
  assert.equal(fooled, seeds.length, 'the two-high show is never read as Cover 3 before the snap');
  assert.equal(honestChanged, 0, 'an honest shell is confirmed, never "rotates"');
  assert.ok(caught >= seeds.length - 2, `the rotation is recognised after the snap (${caught}/${seeds.length})`);
  // a better pre-/post-snap reader (awr) recovers faster
  const delayFor = (awr) => {
    const r = runPlay(withAttrs(withDefense(defaultPlay(), { coverageId: 'cover3', disguiseId: 'cover2_shell' }), 'QB', { awr, pro: awr }), { seed: seeds[0], record: false });
    const e = r.events.find((x) => x.type === 'postsnap_confirm' && x.data.changed);
    return e ? e.data.delay : null;
  };
  const sharp = delayFor(99);
  const green = delayFor(30);
  assert.ok(sharp !== null && green !== null && green > sharp + 0.08, `re-set time ${sharp}s (awr 99) vs ${green}s (awr 30)`);
});

test('decision log: every default play has a timestamped presnap_read, read_start and a terminal QB event (40 seeds)', () => {
  const terminals = {};
  for (const seed of seedList(40)) {
    const { events, result } = runPlay(defaultPlay(), { seed, record: false });
    const qbEvents = events.filter((e) => QB_DECISION_EVENTS.indexOf(e.type) >= 0 || e.type === 'sack');
    const pre = qbEvents.find((e) => e.type === 'presnap_read');
    const rs = qbEvents.find((e) => e.type === 'read_start');
    const term = qbEvents.filter((e) => TERMINAL_QB_EVENTS.indexOf(e.type) >= 0);
    assert.ok(pre, `seed ${seed}: presnap_read`);
    assert.ok(rs, `seed ${seed}: read_start`);
    assert.ok(term.length > 0, `seed ${seed}: terminal event (outcome ${result.outcome})`);
    terminals[term[term.length - 1].type] = (terminals[term[term.length - 1].type] || 0) + 1;
    assert.ok(pre.t <= rs.t && rs.t <= term[0].t, `seed ${seed}: in order (${pre.t} <= ${rs.t} <= ${term[0].t})`);
    assert.ok(pre.t >= 0, 'nothing is decided before the snap');
    for (const e of qbEvents) {
      assert.ok(Number.isFinite(e.t) && Number.isFinite(e.tick), `${e.type} is timestamped`);
      assert.ok(typeof e.text === 'string' && e.text.length > 10, `${e.type} is explained in plain language`);
    }
    assert.match(pre.text, /(single|two|zero|three)[- ]/i);
    // every throw decision carries the evaluation that justified it
    const commit = qbEvents.find((e) => e.type === 'throw_commit' && e.target);
    if (commit) {
      for (const k of ['sep', 'projSep', 'compProb', 'intRisk', 'flightTime', 'throwType', 'laneBlocked', 'expYards', 'sticks']) {
        assert.ok(k in commit.data, `throw_commit data.${k}`);
      }
    }
    // formatted log
    const log = decisionLog(events);
    assert.ok(log.length >= 4);
    assert.ok(log.every((line) => /^\d+\.\d\ds: /.test(line)), 'each line starts with the time');
  }
  assert.ok(terminals.throw_release >= 25, `most plays end with a throw (${JSON.stringify(terminals)})`);
});

test('describeDecision formats an event with its numbers; the decision is deterministic', () => {
  const a = runPlay(defaultPlay(), { seed: 77, record: false });
  const b = runPlay(defaultPlay(), { seed: 77, record: false });
  assert.deepEqual(decisionLog(a.events), decisionLog(b.events), 'same seed, same decisions, same words');
  const c = runPlay(defaultPlay(), { seed: 78, record: false });
  assert.ok(decisionLog(c.events).length > 0);
  assert.equal(describeDecision(null), '');
  assert.equal(describeDecision({ t: 1.5, type: 'read_start' }), '1.50s: read_start');
  const line = describeDecision({
    t: 2.03, type: 'throw_commit', text: 'QB commits to Z.',
    data: { compProb: 0.71, intRisk: 0.04, throwType: 'bullet', dist: 18.2, flightTime: 0.74, sep: 3.1, projSep: 1.9, laneBlocked: true, laneBlockerId: 'MIKE', expYards: 12.4, sticks: 1.25, score: 0.61 },
  });
  assert.match(line, /^2\.03s: QB commits to Z\./);
  assert.match(line, /completion 71%/);
  assert.match(line, /interception 4%/);
  assert.match(line, /lane blocked by MIKE/);
  assert.match(line, /sep 3\.1 -> 1\.9 yd/);
  // the staged lane read reads well end to end
  const probe = stage(BASE, standardPicture());
  const w = runQb(stage(BASE, standardPicture({ MIKE: laneSpot(probe, 2) })), 3);
  const text = decisionLog(w.events).join('\n');
  assert.match(text, /MIKE/);
  assert.match(text, /lane blocked by MIKE/);
});
