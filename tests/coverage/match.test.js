// Pattern matching (SPEC section 5, docs/COVERAGES.md): Quarters Match and the Cover-3 match rules as a rule engine
// driven by PERCEIVED releases. Synthetic routes exercise every branch; real plays check the integration.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DT } from '../../src/core/constants.js';
import { matchRuleSpec, MATCH_WHEN } from '../../src/defense/coverages.js';
import { makeZone } from '../../src/defense/zones.js';
import {
  resolve, classifyRelease, receiverNumbers, matchState, describeMatch, matchRecognitionTicks,
  DEFAULT_CARRY_DEPTH, DEFAULT_UNDER_DEPTH, BLOWN_CALL_SEC,
} from '../../src/sim/matchRules.js';
import { currentResponsibility, describeDefender, coverageTargetIdx } from '../../src/sim/coverageBrain.js';
import { createWorld, step, runPlay } from '../../src/sim/engine.js';
import { buildPlay } from '../../src/offense/playbuilder.js';
import { buildWorld, run, P, LOS, BALL_Y, eventsOf } from './helpers.js';

const NO_ERRORS = { mentalErrorScale: 0, defCommErrorRate: 0, perceptionNoise: 0 };
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mt = (rule, dx, dy, zone, extra) => ({ type: 'match', rule, side: 'L', landmark: { dx, dy }, zone, call: 'base', ...(extra ?? {}) });

// Offense's left: X (#1, on the line, 18 yd outside the ball) and H (#2, slot, 9 yd outside). Optional back.
// Defense: the left half of Quarters - corner, safety, apex, hook.
function quarters(paths, opts = {}) {
  const receivers = [
    { id: 'X', x: LOS, y: BALL_Y + 18, onLine: true, rating: 78, attrs: opts.wr, path: paths.X, after: paths.X === HITCH ? 'stop' : 'continue' },
    { id: 'H', x: LOS - 1, y: BALL_Y + 9, rating: 78, attrs: opts.wr, path: paths.H },
  ];
  if (paths.RB) receivers.push({ id: 'RB', pos: 'RB', x: LOS - 5, y: BALL_Y + 1.5, rating: 78, path: paths.RB, delay: paths.RBdelay ?? 0, after: paths.RBafter ?? 'continue' });
  const a = opts.attrs ?? {};
  return buildWorld({
    seed: opts.seed ?? 1,
    params: opts.params ?? NO_ERRORS,
    receivers,
    defenders: [
      { id: 'CB', x: LOS + 7, y: BALL_Y + 19, rating: 80, attrs: { ...a, ...(opts.cb ?? {}) }, assignment: mt('q_corner', 13, 17.67, 'deep_quarter_1', { technique: opts.tech ?? 'MOD', params: opts.matchParams }) },
      { id: 'FS', pos: 'S', x: LOS + 10, y: BALL_Y + 8, rating: 80, attrs: { ...a, ...(opts.fs ?? {}) }, assignment: mt('q_safety', 13, 6.67, 'deep_quarter_2', { params: opts.matchParams }) },
      { id: 'NB', pos: 'NB', x: LOS + 5, y: BALL_Y + 7, rating: 80, attrs: { ...a, ...(opts.nb ?? {}) }, assignment: mt('q_apex', 10, 11, 'curl_flat_L', { params: opts.matchParams }) },
      { id: 'MIKE', pos: 'ILB', x: LOS + 5, y: BALL_Y, rating: 80, attrs: { ...a, ...(opts.mike ?? {}) }, assignment: mt('q_hook', 11, 0, 'middle_hook', { params: opts.matchParams }) },
    ],
  });
}

const GO = (dy) => [{ x: LOS + 70, y: BALL_Y + dy }];
const DIG = (dy, depth = 14) => [{ x: LOS + depth, y: BALL_Y + dy, sharp: true, cutSpeed: 3 }, { x: LOS + depth + 0.5, y: BALL_Y - 22 }];
const SHALLOW = [{ x: LOS + 1.5, y: BALL_Y + 8, sharp: true, cutSpeed: 5 }, { x: LOS + 3, y: BALL_Y - 25 }];
const OUT = [{ x: LOS + 4, y: BALL_Y + 10, sharp: true, cutSpeed: 4 }, { x: LOS + 5, y: BALL_Y + 25 }];
// an arrow: flat from the snap (an out that breaks at the top of a short vertical stem is read as vertical first)
const FLAT = [{ x: LOS + 1.5, y: BALL_Y + 12 }, { x: LOS + 2.5, y: BALL_Y + 26 }];
const HITCH = [{ x: LOS + 4.5, y: BALL_Y + 18, sharp: true, cutSpeed: 0.5 }, { x: LOS + 4, y: BALL_Y + 17 }];
const WHEEL = [{ x: LOS + 3, y: BALL_Y + 16 }, { x: LOS + 9, y: BALL_Y + 21 }, { x: LOS + 70, y: BALL_Y + 22 }];

const recog = (w, id) => eventsOf(w, 'recognition').filter((e) => e.actor === id && e.data.rule);

test('receivers are numbered from the snap alignment (outside-in), never from what they run', () => {
  const w = quarters({ X: GO(18), H: SHALLOW, RB: [{ x: LOS + 2, y: BALL_Y + 20 }] });
  const n = receiverNumbers(w);
  assert.deepEqual(n.L, [P(w, 'X').idx, P(w, 'H').idx]);
  assert.deepEqual(n.R, []);
  assert.deepEqual(n.backs, [P(w, 'RB').idx]);
  const s = matchState(w, P(w, 'FS').idx);
  assert.deepEqual(s.keys, { '#1': P(w, 'X').idx, '#2': P(w, 'H').idx, '#3': P(w, 'RB').idx }, 'the back is the final #3');
  assert.equal(s.fired, false);
  assert.match(describeMatch(w, P(w, 'FS').idx), /FS \(quarters safety\) is reading #2 \(H\)/);
  // numbering is the same whatever the routes are
  const v = quarters({ X: SHALLOW, H: GO(9), RB: [{ x: LOS + 30, y: BALL_Y }] });
  assert.deepEqual(receiverNumbers(v).L, n.L);
});

test('classifyRelease: the contract vocabulary, from perception (delayed), with the rule thresholds', () => {
  assert.equal(DEFAULT_CARRY_DEPTH, matchRuleSpec('q_safety').carryDepth);
  assert.equal(DEFAULT_UNDER_DEPTH, matchRuleSpec('q_safety').underDepth);
  const w = quarters({ X: GO(18), H: SHALLOW, RB: [{ x: LOS - 4.5, y: BALL_Y + 2, sharp: true, cutSpeed: 0.3 }], RBafter: 'stop' }, {});
  const fs = P(w, 'FS').idx;
  const seen = { X: new Set(), H: new Set(), RB: new Set() };
  let vertTick = -1;
  let trueTick = -1;
  let underTick = -1;
  let cutTick = -1;
  run(w, 3, (wd) => {
    const hh = P(wd, 'H');
    if (cutTick < 0 && Math.abs(hh.vy) > Math.abs(hh.vx) && hh.speed > 1.5) cutTick = wd.tick;
    if (underTick < 0 && classifyRelease(wd, fs, hh.idx) === 'under') underTick = wd.tick;
    for (const id of ['X', 'H', 'RB']) {
      const c = classifyRelease(wd, fs, P(wd, id).idx);
      assert.ok(MATCH_WHEN.includes(c) || c === 'undeclared', c);
      seen[id].add(c);
    }
    if (trueTick < 0 && P(wd, 'X').x - LOS >= 8) trueTick = wd.tick;
    if (vertTick < 0 && classifyRelease(wd, fs, P(wd, 'X').idx) === 'vertical') vertTick = wd.tick;
  });
  assert.deepEqual([...seen.X], ['undeclared', 'vertical']);
  assert.ok(seen.H.has('under') && !seen.H.has('vertical') && !seen.H.has('out'), [...seen.H].join());
  assert.ok(seen.RB.has('absent'), 'a back who stays in is absent');
  // perception: a change of direction is read one reaction time after it really happened ...
  const rt = Math.round(P(w, 'FS').d.reactionTime / DT);
  assert.ok(underTick - cutTick >= rt - 1 && underTick - cutTick <= rt + 3, `the cut under is seen ${underTick - cutTick} ticks late (reaction ${rt})`);
  // ... while the depth of a receiver running straight is his believed position (what he saw, carried forward)
  assert.ok(Math.abs(vertTick - trueTick) <= 3, `"vertical" is read as he passes the carry depth (${vertTick - trueTick} ticks)`);
  // thresholds come from the spec
  const v = quarters({ X: GO(18), H: GO(9) });
  run(v, 0.8);
  while (P(v, 'X').x - LOS < 6) run(v, (v.tick + 1.01) * DT);
  const x = P(v, 'X');
  assert.ok(x.x - LOS > 4 && x.x - LOS < 8);
  assert.equal(classifyRelease(v, fs, x.idx), 'undeclared');
  assert.equal(classifyRelease(v, fs, x.idx, { carryDepth: 3 }), 'vertical');
  const o = quarters({ X: GO(18), H: OUT });
  run(o, 1.8);
  assert.equal(classifyRelease(o, fs, P(o, 'H').idx), 'out');
  const c = quarters({ X: DIG(18, 10), H: GO(9) });
  run(c, 2.6);
  assert.equal(classifyRelease(c, fs, P(c, 'X').idx), 'cross');
});

test('q_safety: #2 vertical -> he takes #2 man-to-man', () => {
  const w = quarters({ X: GO(18), H: GO(9) });
  const fs = P(w, 'FS');
  const base = fs.assignment;
  let convTick = -1;
  let depthAtConv = 0;
  run(w, 4.2, (wd) => {
    if (convTick < 0 && fs.assignment !== base) { convTick = wd.tick; depthAtConv = P(wd, 'H').x - LOS; }
  });
  assert.ok(convTick > 0, 'the assignment object was replaced');
  assert.equal(base.mode, undefined, 'the original assignment (a reference into the play) was not mutated');
  assert.equal(fs.assignment.type, 'match');
  assert.equal(fs.assignment.mode, 'man');
  assert.equal(fs.assignment.targetId, 'H');
  assert.equal(fs.assignment.trigger, 'vertical');
  assert.ok(depthAtConv >= 8, `not before #2 is past the carry threshold (H at ${depthAtConv.toFixed(1)} yd)`);
  assert.ok(depthAtConv < 14, `and soon after (${depthAtConv.toFixed(1)} yd)`);
  const ev = recog(w, 'FS');
  assert.equal(ev.length, 1);
  assert.match(ev[0].text, /FS reads #2 \(H\) vertical at \d+ yd and locks #2 \(H\) man-to-man \(quarters safety rule\)/);
  assert.equal(ev[0].target, 'H');
  assert.deepEqual([ev[0].data.rule, ev[0].data.when, ev[0].data.then, ev[0].data.receiver], ['q_safety', 'vertical', 'man', 'H']);
  assert.equal(coverageTargetIdx(w, fs), P(w, 'H').idx);
  assert.deepEqual([currentResponsibility(w, fs.idx).kind, currentResponsibility(w, fs.idx).receiverIdx], ['man', P(w, 'H').idx]);
  assert.ok(dist(fs, P(w, 'H')) < 3, `he is on #2 (${dist(fs, P(w, 'H')).toFixed(2)} yd)`);
  assert.ok(fs.x > P(w, 'H').x - 0.5, 'over the top of him');
  assert.match(describeDefender(w, fs.idx), /FS \(quarters safety\) matched #2 \(H\) man-to-man after reading "vertical"/);
  // the corner (MOD) locked #1 once he was vertical past the threshold as well
  const cb = recog(w, 'CB');
  assert.match(cb[0].text, /CB reads #1 \(X\) vertical at \d+ yd and locks #1 \(X\) man-to-man \(quarters corner rule\)/);
  assert.ok(cb[0].data.depth >= 8);
  assert.ok(dist(P(w, 'CB'), P(w, 'X')) < 3);
});

test('q_safety: #2 under -> he robs #1 from the inside and is sitting on the dig', () => {
  const w = quarters({ X: DIG(18), H: SHALLOW });
  const fs = P(w, 'FS');
  let robTick = -1;
  let minToX = Infinity;
  run(w, 4.2, (wd) => {
    if (robTick < 0 && fs.assignment.mode === 'rob') robTick = wd.tick;
    if (wd.tick > 150) minToX = Math.min(minToX, dist(fs, P(wd, 'X')));
  });
  assert.ok(robTick > 0);
  assert.equal(fs.assignment.targetId, 'X');
  assert.equal(fs.assignment.trigger, 'under');
  const ev = recog(w, 'FS');
  assert.match(ev[0].text, /FS reads #2 \(H\) under at \d+ yd and robs #1 \(X\) from the inside \(quarters safety rule\)/);
  assert.deepEqual([currentResponsibility(w, fs.idx).kind, currentResponsibility(w, fs.idx).receiverIdx], ['rob', P(w, 'X').idx]);
  assert.equal(coverageTargetIdx(w, fs), -1, 'robbing is not man coverage');
  assert.ok(minToX < 3.5, `the dig runs into the robber (closest ${minToX.toFixed(2)} yd)`);
  assert.ok(dist(fs, P(w, 'H')) > 15, 'he did not chase #2 under');
  assert.match(describeDefender(w, fs.idx), /bracketing #1 \(X\) \(inside\) after reading "under"/);
  // ... while the same safety with #2 vertical is nowhere near that dig: the two branches differ observably
  const v = quarters({ X: DIG(18), H: GO(9) });
  let minV = Infinity;
  run(v, 4.2, (wd) => { if (wd.tick > 150) minV = Math.min(minV, dist(P(wd, 'FS'), P(wd, 'X'))); });
  assert.equal(P(v, 'FS').assignment.mode, 'man');
  assert.ok(minV > minToX + 4, `with #2 vertical the dig is ${minV.toFixed(1)} yd from the safety instead of ${minToX.toFixed(1)}`);
  // the under call goes to the hook defender, who walls the crosser
  const pass = eventsOf(w, 'handoff_pass_off').filter((e) => e.data.receiver === 'H' && e.target === 'MIKE');
  assert.ok(pass.length >= 1, 'somebody passes #2 to the hook defender');
  assert.match(pass[0].text, /passes #2 \(H\) to MIKE: H is (under|crossing) \(quarters (safety|apex) rule\)/);
  assert.ok(pass[0].data.prob === 0 && pass[0].data.blown === false);
  const mikeModes = new Set();
  const v2 = quarters({ X: DIG(18), H: SHALLOW });
  run(v2, 3.2, (wd) => mikeModes.add(P(wd, 'MIKE').assignment.mode));
  assert.ok(mikeModes.has('wall'), 'MIKE walls the crosser he was handed');
});

test('q_safety: #2 out -> doubles #1 inside; the apex takes the flat (first to the flat is his)', () => {
  const w = quarters({ X: GO(18), H: FLAT });
  run(w, 3.6);
  const fs = P(w, 'FS');
  assert.equal(fs.assignment.mode, 'rob');
  assert.equal(fs.assignment.role, 'inside');
  assert.equal(fs.assignment.targetId, 'X');
  assert.match(recog(w, 'FS')[0].text, /FS reads #2 \(H\) out to the flat at \d+ yd and brackets #1 \(X\) \(inside\) \(quarters safety rule\)/);
  assert.ok(fs.y < P(w, 'X').y - 0.5, 'inside of #1');
  const nb = P(w, 'NB');
  assert.equal(nb.assignment.mode, 'man');
  assert.equal(nb.assignment.targetId, 'H');
  assert.equal(nb.assignment.role, 'flat');
  assert.ok(dist(nb, P(w, 'H')) < 4.5, `the apex is on #2 in the flat (${dist(nb, P(w, 'H')).toFixed(2)} yd)`);
  assert.ok(recog(w, 'NB').some((e) => /takes (him|#2 \(H\)) to the flat/.test(e.text)));
});

test('q_corner MOD: #1 short -> sinks in the deep quarter with eyes on #2, and takes #2 on the wheel; MEG mans #1 everywhere', () => {
  const w = quarters({ X: HITCH, H: WHEEL });
  const cb = P(w, 'CB');
  const modes = [];
  run(w, 4.2, (wd) => { const m = cb.assignment.mode ?? 'read'; if (modes[modes.length - 1] !== m) modes.push(m); });
  assert.deepEqual([modes[0], modes[1], modes[modes.length - 1]], ['read', 'sink', 'man'], modes.join());
  const ev = recog(w, 'CB').filter((e) => !e.data.banjo);
  assert.match(ev[0].text, /CB reads #1 \(X\) under at \d+ yd and sinks into the deep quarter, eyes to #2 \(H\) \(quarters corner rule\)/);
  assert.match(ev[ev.length - 1].text, /CB, sinking(,| off #1,) (picks up|sees) #[12] \(H\) .*\(quarters corner rule\)/);
  assert.equal(cb.assignment.targetId, 'H');
  assert.ok(dist(cb, P(w, 'H')) < 3, `he has the wheel (${dist(cb, P(w, 'H')).toFixed(2)} yd)`);
  assert.ok(dist(cb, P(w, 'X')) > 15, 'he did not squat on the hitch');
  // without a second route coming he simply stays over the top
  const solo = quarters({ X: HITCH, H: SHALLOW });
  run(solo, 3.5);
  assert.equal(P(solo, 'CB').assignment.mode, 'sink');
  assert.ok(P(solo, 'CB').x - LOS > 10, `sunk to ${(P(solo, 'CB').x - LOS).toFixed(1)} yd`);
  assert.equal(currentResponsibility(solo, P(solo, 'CB').idx).kind, 'sink');
  assert.match(describeDefender(solo, P(solo, 'CB').idx), /sinking in the deep quarter, eyes on #2 \(H\)/);
  // MEG: locked from the snap, also on a hitch
  const meg = quarters({ X: HITCH, H: WHEEL }, { tech: 'MEG' });
  run(meg, 0.2);
  assert.equal(P(meg, 'CB').assignment.mode, 'man');
  assert.equal(P(meg, 'CB').assignment.targetId, 'X');
  run(meg, 3.5);
  assert.ok(dist(P(meg, 'CB'), P(meg, 'X')) < 4, 'MEG stays with the hitch');
});

test('q_apex: carries #2 vertical to the carry limit, then passes him to the safety and sinks back to his zone', () => {
  const w = quarters({ X: GO(18), H: GO(9) });
  const nb = P(w, 'NB');
  const modes = [];
  let passDepth = -1;
  run(w, 4, (wd) => {
    const m = nb.assignment.mode ?? 'read';
    if (modes[modes.length - 1] !== m) { modes.push(m); if (m === 'zone') passDepth = P(wd, 'H').x - LOS; }
  });
  assert.deepEqual(modes, ['read', 'carry', 'zone']);
  assert.match(recog(w, 'NB')[0].text, /NB reads #2 \(H\) vertical at \d+ yd and carries #2 \(H\) up the seam to 12 yd \(quarters apex rule\)/);
  assert.ok(passDepth >= 12 && passDepth < 17, `released at the carry limit (H at ${passDepth.toFixed(1)} yd)`);
  const pass = eventsOf(w, 'handoff_pass_off').filter((e) => e.actor === 'NB');
  assert.equal(pass.length, 1);
  assert.equal(pass[0].target, 'FS');
  assert.match(pass[0].text, /NB passes #2 \(H\) to FS: H is vertical \(quarters apex rule\) - FS already has him\./);
  assert.deepEqual([pass[0].data.rule, pass[0].data.to, pass[0].data.when, pass[0].data.commDelay], ['q_apex', 'q_safety', 'vertical', 0.25]);
  assert.equal(pass[0].data.already, true, 'the safety read #2 vertical himself: the release cannot be blown');
  assert.ok(nb.x - LOS < 14, 'the apex does not run down the field with the seam');
  assert.equal(currentResponsibility(w, nb.idx).kind, 'zone');
  // carry limit is a rule parameter
  const deep = quarters({ X: GO(18), H: GO(9) }, { matchParams: { carryTo: 18 } });
  let d2 = -1;
  run(deep, 4, (wd) => { if (d2 < 0 && P(wd, 'NB').assignment.mode === 'zone') d2 = P(wd, 'H').x - LOS; });
  assert.ok(d2 >= 18, `carryTo 18: released at ${d2.toFixed(1)} yd`);
});

test('q_hook: walls the final #3 underneath, carries him vertical until a safety takes over', () => {
  const sit = quarters({ X: GO(18), H: GO(9), RB: [{ x: LOS + 1, y: BALL_Y + 1 }, { x: LOS + 5, y: BALL_Y - 2, sharp: true, cutSpeed: 0.5 }], RBdelay: 0.3 });
  run(sit, 3.4);
  const mike = P(sit, 'MIKE');
  const ev = recog(sit, 'MIKE');
  assert.ok(ev.length >= 1, 'the hook defender reads #3');
  assert.match(ev[ev.length - 1].text, /#3 \(RB\)/);
  assert.ok(dist(mike, P(sit, 'RB')) < 4, `he is on the back sitting in the hook (${dist(mike, P(sit, 'RB')).toFixed(2)} yd)`);
  const up = quarters({ X: GO(18), H: GO(9), RB: [{ x: LOS + 70, y: BALL_Y + 1 }] });
  const modes = new Set();
  run(up, 4.5, (wd) => modes.add(P(wd, 'MIKE').assignment.mode ?? 'read'));
  assert.ok(modes.has('carry'), 'he carries #3 vertical');
  assert.match(recog(up, 'MIKE')[0].text, /MIKE reads #3 \(RB\) vertical at \d+ yd and carries #3 \(RB\) up the seam to 15 yd \(quarters hook rule\)/);
});

test('recognition takes time: better prc / rrc convert sooner; recognitionDelayScale and per-play variance stretch it', () => {
  const convAt = (attrs, params, variance) => {
    const w = quarters({ X: DIG(18), H: SHALLOW }, { fs: attrs, params: { ...NO_ERRORS, ...(params ?? {}) } });
    if (variance) P(w, 'FS').variance.recognition = variance;
    let t = -1;
    run(w, 3.5, (wd) => { if (t < 0 && P(wd, 'FS').assignment.mode === 'rob') t = wd.tick; });
    return { t, ticks: matchRecognitionTicks(P(w, 'FS')), ev: recog(w, 'FS')[0] };
  };
  const sharp = convAt({ prc: 99, rrc: 99, awr: 99, rea: 80 });
  const avg = convAt({ prc: 60, rrc: 60, awr: 60, rea: 80 });
  const dull = convAt({ prc: 20, rrc: 20, awr: 20, rea: 80 });
  assert.ok(sharp.t > 0 && sharp.t < avg.t && avg.t < dull.t, `conversion ticks ${sharp.t} < ${avg.t} < ${dull.t}`);
  assert.ok(dull.t - sharp.t >= 10, 'a slow processor is late by tenths of a second');
  assert.ok(sharp.ticks < dull.ticks);
  assert.ok(dull.ev.data.delay > sharp.ev.data.delay);
  assert.ok(convAt({ prc: 60, rrc: 60, awr: 60, rea: 80 }, { recognitionDelayScale: 2.5 }).t > avg.t + 8, 'recognitionDelayScale is live');
  assert.ok(convAt({ prc: 60, rrc: 60, awr: 60, rea: 80 }, { recognitionDelayScale: 0.3 }).t < avg.t);
  assert.ok(convAt({ prc: 60, rrc: 60, awr: 60, rea: 80 }, {}, 1.6).t > avg.t + 3, 'variance.recognition is live');
  // prc and rrc each matter on their own
  assert.ok(convAt({ prc: 99, rrc: 20, awr: 20, rea: 80 }).t < dull.t);
  assert.ok(convAt({ prc: 20, rrc: 99, awr: 20, rea: 80 }).t < dull.t);
});

test('blown pass-offs: seeded, logged with prob / roll, more frequent as awr / dis / prc fall, scaled by defCommErrorRate', () => {
  const tally = (attrs, params) => {
    let blown = 0;
    let passes = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const w = quarters({ X: GO(18), H: SHALLOW }, { seed, attrs, params: { perceptionNoise: 0, mentalErrorScale: 0, ...(params ?? {}) } });
      run(w, 3.2);
      for (const e of eventsOf(w, 'handoff_pass_off')) {
        if (e.data.already) continue;
        passes++;
        assert.ok(e.data.prob >= 0 && e.data.prob <= 0.95);
        assert.equal(e.data.blown, e.data.roll < e.data.prob);
      }
      for (const e of eventsOf(w, 'blown_assignment')) {
        blown++;
        assert.match(e.text, /misses the "(under|cross)" call from (NB|FS|MIKE): blown hand-off, H is uncovered until he sees it himself/);
        assert.ok(e.data.roll < e.data.prob);
      }
    }
    return { blown, passes };
  };
  const dull = tally({ awr: 12, dis: 12, prc: 12 });
  const mid = tally({ awr: 55, dis: 55, prc: 55 });
  const sharp = tally({ awr: 97, dis: 97, prc: 97 });
  assert.ok(dull.passes >= 100 && sharp.passes >= 100, `pass-offs: ${dull.passes} / ${sharp.passes}`);
  assert.ok(dull.blown > mid.blown && mid.blown >= sharp.blown, `blown: ${dull.blown} > ${mid.blown} >= ${sharp.blown}`);
  assert.ok(dull.blown >= sharp.blown + 10, `blown: ${dull.blown} vs ${sharp.blown}`);
  assert.ok(sharp.blown <= 6);
  assert.equal(tally({ awr: 12, dis: 12, prc: 12 }, { defCommErrorRate: 0 }).blown, 0);
  assert.ok(tally({ awr: 55, dis: 55, prc: 55 }, { defCommErrorRate: 4 }).blown > mid.blown + 10, 'defCommErrorRate scales the error rate');
  // each attribute contributes
  const base = tally({ awr: 12, dis: 12, prc: 12 }).blown;
  assert.ok(tally({ awr: 97, dis: 12, prc: 12 }).blown < base, 'awr');
  assert.ok(tally({ awr: 12, dis: 97, prc: 12 }).blown < base, 'dis');
});

test('a blown hand-off has a physical cost: the hook defender never walls the crosser he was told about', () => {
  const outcome = (seed, rate) => {
    const w = quarters({ X: GO(18), H: SHALLOW }, { seed, attrs: { awr: 12, dis: 12, prc: 12 }, params: { perceptionNoise: 0, mentalErrorScale: 0, defCommErrorRate: rate } });
    let wallTicks = 0;
    run(w, 3.4, (wd) => {
      if (P(wd, 'MIKE').assignment.mode === 'wall' && P(wd, 'MIKE').assignment.targetId === 'H') wallTicks++;
    });
    const blown = eventsOf(w, 'blown_assignment').filter((e) => e.actor === 'MIKE');
    return { wallTicks, blown: blown.length > 0, ev: blown[0] };
  };
  let n = 0;
  for (let seed = 1; seed <= 150 && n < 4; seed++) {
    const bad = outcome(seed, 1);
    if (!bad.blown) continue;
    const good = outcome(seed, 0);
    assert.ok(good.wallTicks > 10, `seed ${seed}: with the call MIKE walls the crosser (${good.wallTicks} ticks)`);
    assert.ok(bad.wallTicks < good.wallTicks - 10, `seed ${seed}: without it he does not (${bad.wallTicks} vs ${good.wallTicks} ticks)`);
    assert.ok(bad.ev.data.blindSec >= BLOWN_CALL_SEC);
    n++;
  }
  assert.ok(n >= 2, 'found blown hand-offs to examine');
});

test('switch release (banjo): #1 and #2 exchange inside the carry depth and each defender re-numbers them', () => {
  // H (slot) releases outside and up the sideline, X (outside) slants under him
  const w = quarters({
    X: [{ x: LOS + 4, y: BALL_Y + 15.5 }, { x: LOS + 8, y: BALL_Y + 11.5 }, { x: LOS + 70, y: BALL_Y + 11 }],
    H: [{ x: LOS + 3, y: BALL_Y + 11.5 }, { x: LOS + 7, y: BALL_Y + 17.5 }, { x: LOS + 70, y: BALL_Y + 19 }],
  });
  run(w, 4);
  const sw = eventsOf(w, 'recognition').filter((e) => e.data.banjo);
  assert.ok(sw.length >= 2, `defenders see the switch (${sw.length})`);
  assert.match(sw[0].text, /sees a switch release: H is now #1 and X is #2 \(banjo\)/);
  const cb = P(w, 'CB');
  const fs = P(w, 'FS');
  assert.equal(matchState(w, cb.idx).swapped, true);
  assert.equal(matchState(w, cb.idx).keys['#1'], P(w, 'H').idx);
  assert.equal(cb.assignment.targetId, 'H', 'the corner takes the new #1 (the wheel) vertical');
  assert.equal(fs.assignment.targetId, 'X', 'the safety takes the new #2 vertical');
  assert.ok(dist(cb, P(w, "H")) < 3.5 && dist(fs, P(w, "X")) < 5, `both are covered: ${dist(cb, P(w, 'H')).toFixed(1)}, ${dist(fs, P(w, 'X')).toFixed(1)}`);
  // no switch, no banjo
  const plain = quarters({ X: GO(18), H: GO(9) });
  run(plain, 3);
  assert.equal(eventsOf(plain, 'recognition').filter((e) => e.data.banjo).length, 0);
});

test('trips "solo" check: the weak safety poaches #3 vertical; not when #3 stays short', () => {
  const build = (yPath) => buildWorld({
    params: NO_ERRORS,
    receivers: [
      { id: 'Z', x: LOS, y: BALL_Y - 18, onLine: true, rating: 78, path: [{ x: LOS + 70, y: BALL_Y - 18 }] },
      { id: 'H', x: LOS - 1, y: BALL_Y - 12, rating: 78, path: [{ x: LOS + 4, y: BALL_Y - 12 }, { x: LOS + 5, y: BALL_Y - 26 }] },
      { id: 'Y', x: LOS - 1, y: BALL_Y - 6, rating: 78, path: yPath },
      { id: 'X', x: LOS, y: BALL_Y + 18, onLine: true, rating: 78, path: [{ x: LOS + 5, y: BALL_Y + 18, sharp: true, cutSpeed: 0.5 }, { x: LOS + 4.5, y: BALL_Y + 17 }], after: 'stop' },
    ],
    defenders: [
      { id: 'FS', pos: 'S', x: LOS + 11, y: BALL_Y + 6, rating: 80, assignment: { ...mt('q_safety', 13, 6.67, 'deep_quarter_2'), call: 'solo' } },
      { id: 'WILL', pos: 'ILB', x: LOS + 5, y: BALL_Y + 5, rating: 80, assignment: { ...mt('q_apex', 10, 11, 'curl_flat_L'), call: 'solo' } },
    ],
  });
  const w = build([{ x: LOS + 70, y: BALL_Y - 4 }]);
  assert.deepEqual(receiverNumbers(w).R, [P(w, 'Z').idx, P(w, 'H').idx, P(w, 'Y').idx]);
  run(w, 4);
  const fs = P(w, 'FS');
  assert.equal(fs.assignment.mode, 'man');
  assert.equal(fs.assignment.targetId, 'Y');
  const ev = eventsOf(w, 'recognition').filter((e) => e.data.call === 'solo');
  assert.equal(ev.length, 1, 'only the safety poaches');
  assert.match(ev[0].text, /FS poaches #3 \(Y\) vertical from the trips side at \d+ yd \(quarters solo check\)/);
  assert.ok(dist(fs, P(w, 'Y')) < 7, `he closes on the seam from the far hash (${dist(fs, P(w, 'Y')).toFixed(2)} yd)`);
  assert.notEqual(P(w, 'WILL').assignment.targetId, 'Y');
  const short = build([{ x: LOS + 4, y: BALL_Y - 6, sharp: true, cutSpeed: 0.5 }, { x: LOS + 3.5, y: BALL_Y - 5 }]);
  run(short, 4);
  assert.notEqual(P(short, 'FS').assignment.targetId, 'Y');
});

test('Cover-3 match: the seam-curl-flat defender carries #2 vertical and hands him to the deep third; takes #2 to the flat', () => {
  const build = (hPath, rate = 0) => buildWorld({
    params: { ...NO_ERRORS, defCommErrorRate: rate },
    receivers: [
      { id: 'X', x: LOS, y: BALL_Y + 18, onLine: true, rating: 78, path: GO(18) },
      { id: 'H', x: LOS - 1, y: BALL_Y + 9, rating: 78, path: hPath },
    ],
    defenders: [
      { id: 'NB', pos: 'NB', x: LOS + 5, y: BALL_Y + 8, rating: 80, assignment: mt('c3_seam_curl_flat', 10, 11, 'curl_flat_L') },
      { id: 'CB', x: LOS + 7, y: BALL_Y + 18, rating: 80, assignment: makeZone('deep_third_L', { ballY: BALL_Y, losX: LOS }) },
      { id: 'FS', pos: 'S', x: LOS + 13, y: BALL_Y, rating: 80, assignment: makeZone('deep_third_M', { ballY: BALL_Y, losX: LOS }) },
    ],
  });
  const w = build(GO(9));
  const modes = [];
  run(w, 3.6, (wd) => { const m = P(wd, 'NB').assignment.mode ?? 'read'; if (modes[modes.length - 1] !== m) modes.push(m); });
  assert.deepEqual(modes, ['read', 'carry', 'zone']);
  const pass = eventsOf(w, 'handoff_pass_off').filter((e) => e.actor === 'NB');
  assert.equal(pass.length, 1);
  assert.ok(pass[0].target === 'CB' || pass[0].target === 'FS', 'handed to a deep-third defender');
  assert.match(pass[0].text, /NB passes #2 \(H\) to (CB|FS): H is vertical \(Cover 3 seam-curl-flat rule\)/);
  const flat = build(FLAT);
  run(flat, 3.4);
  assert.equal(P(flat, 'NB').assignment.mode, 'man');
  assert.equal(P(flat, 'NB').assignment.role, 'flat');
  assert.ok(dist(P(flat, 'NB'), P(flat, 'H')) < 4.5, `${dist(P(flat, 'NB'), P(flat, 'H')).toFixed(2)}`);
});

test('resolve() contract: shape, modes, and no conversion before the snap', () => {
  const w = quarters({ X: GO(18), H: GO(9) });
  const out = {};
  const fs = P(w, 'FS');
  assert.equal(resolve(w, fs.idx, out), out);
  assert.deepEqual(Object.keys(out).sort(), ['converted', 'mode', 'role', 'targetIdx', 'trigger', 'x', 'y']);
  assert.equal(out.mode, 'zone');
  assert.deepEqual([out.x, out.y], [LOS + 13, BALL_Y + 6.67]);
  const modes = new Set();
  let convertedTicks = 0;
  run(w, 3.5, (wd) => {
    for (const id of ['CB', 'FS', 'NB', 'MIKE']) {
      const m = P(wd, id).brain.match;
      modes.add(m.mode);
      if (id === 'FS' && m.converted) convertedTicks++;
    }
  });
  for (const m of modes) assert.ok(['zone', 'man', 'carry', 'rob', 'wall', 'sink'].includes(m), m);
  assert.equal(convertedTicks, 1, '`converted` is true only on the tick the rule fired');
  // a defender without a match assignment gets the neutral answer
  const z = buildWorld({ params: NO_ERRORS, defenders: [{ id: 'D', x: LOS + 8, y: BALL_Y, assignment: makeZone('middle_hook', { ballY: BALL_Y, losX: LOS }) }] });
  assert.equal(resolve(z, P(z, 'D').idx).mode, 'zone');
});

// ---- real plays

function qPlay(coverageId, seed, conceptId = 'dagger', formationId = 'gun_trips_r') {
  return buildPlay({ formationId, personnel: '11', conceptId, defense: { personnel: 'nickel', frontId: 'over', coverageId }, seed });
}

test('real plays: Quarters Match converts from what the receivers do, logs it in plain English and records the assignment changes', () => {
  let conversions = 0;
  let passOffs = 0;
  const modesSeen = new Set();
  for (const [concept, formation] of [['dagger', 'gun_trips_r'], ['four_verticals', 'gun_2x2'], ['smash', 'gun_2x2'], ['mesh', 'gun_2x2'], ['flood', 'gun_trips_r']]) {
    let play;
    try { play = qPlay('quarters_match', 31, concept, formation); } catch { continue; }
    const out = runPlay(play, { seed: 31, record: true });
    const again = runPlay(play, { seed: 31, record: true });
    assert.equal(JSON.stringify(out.recording), JSON.stringify(again.recording), `${concept}: deterministic`);
    const rec = out.events.filter((e) => e.type === 'recognition' && e.data && e.data.rule);
    for (const e of rec) {
      assert.match(e.text, /\((quarters (corner|safety|apex|hook)|quarters solo check)( rule)?\)|banjo/, e.text);
      assert.match(e.text, /#[123] \([A-Z0-9]+\)|switch release/);
      assert.ok(typeof e.actor === 'string' && typeof e.target === 'string');
    }
    conversions += rec.length;
    passOffs += out.events.filter((e) => e.type === 'handoff_pass_off').length;
    // the recorder saw the assignment objects being replaced
    const changed = out.recording.frames.filter((f) => f.asg);
    for (const f of changed) for (const a of Object.values(f.asg)) { if (a.type === 'match' && a.mode) modesSeen.add(a.mode); }
    if (rec.length > 0) assert.ok(changed.length > 0, `${concept}: assignment changes are recorded`);
    // the play config itself is untouched
    for (const d of play.defense.players) assert.equal(d.assignment.mode, undefined);
  }
  assert.ok(conversions >= 8, `match rules fired ${conversions} times`);
  assert.ok(passOffs >= 1, `pass-offs happened (${passOffs})`);
  assert.ok(modesSeen.has('man') && modesSeen.size >= 3, `conversion modes recorded: ${[...modesSeen].join()}`);
});

test('real plays: four verticals vs Quarters - every vertical is matched by somebody after the conversions', () => {
  let play;
  try { play = qPlay('quarters_match', 9, 'four_verticals', 'gun_2x2'); } catch { return; }
  const w = createWorld(play, { seed: 9, record: false });
  while (w.tick < w.snapTick + 150 && w.phase !== 'dead' && w.ball.state !== 'air') step(w);
  const manned = new Set();
  for (let i = 11; i < 22; i++) {
    const p = w.players[i];
    const t = coverageTargetIdx(w, p);
    if (t >= 0) manned.add(w.players[t].id);
    if (p.assignment.type === 'match') assert.ok(describeDefender(w, i).includes(p.id));
  }
  const deep = w.eligible.map((i) => w.players[i]).filter((p) => p.x - w.losX > 12);
  assert.ok(deep.length >= 3, 'verticals are downfield');
  const covered = deep.filter((p) => manned.has(p.id));
  assert.ok(covered.length >= deep.length - 1, `matched verticals: ${covered.map((p) => p.id)} of ${deep.map((p) => p.id)}`);
});
