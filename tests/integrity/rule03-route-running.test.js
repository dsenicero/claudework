// SIMULATION INTEGRITY RULE 3 (SPEC section 16):
//   "Poor route runners must lose more speed through sharp breaks."
//
// Scenario: the outside receiver Z runs a 12 yd dig (a sharp 90-degree in-cut). Two versions of the SAME athlete -
// identical Speed, Acceleration, Agility, body and seed (hence identical per-play variance) - differ only in the
// ratings that describe route craft: short / medium / deep Route Running and Change of Direction at 40 vs 95.
// Everything is read from the physical trace (velocities per tick), so the test does not care HOW the route runner
// models a cut, only that the difference is real on the field:
//   (1) minimum speed around the break is clearly lower for the poor route runner (he has to throttle down more);
//   (2) he spends longer below 80 % of the speed he carried down the stem (slowing into the cut + regaining it);
//   (3) net effect: he arrives 6 yd inside the break later;
//   (4) control: on a route with NO break (a go) the two are the same runner - the loss lives in the cut, it is not a
//       hidden top-speed change;
//   (5) nobody takes a sharp 90-degree cut at full speed (SPEC: "no instant 90-degree turns at max speed"), and a
//       sharper cut costs more than a gentle one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DT, defaultPlay, slowQb, withBlockers, withRoute, withoutRead, withRating, withAttr, trace, seedList, firstTick, cleanRouteTick,
  mean, fraction, fmt,
} from './helpers.js';

const SEEDS = seedList(16, 3300);
const CRAFT = ['srr', 'mrr', 'drr', 'cod'];
// Same athlete in both versions.
const ATHLETE = { spd: 90, acc: 88, agi: 80 };

function playFor(template, depth, craft) {
  // (The quarterback is only the instrument that holds the ball while Z's route is measured. A slow processor no
  // longer finds a hot throw against a free rusher in time - he runs, and the scramble drill ends the sample - so
  // the back stays in to protect and the pocket holds long enough to observe the break. Assertions unchanged.)
  let p = withBlockers(slowQb(defaultPlay()), ['RB']);
  p = withoutRead(withRoute(p, 'Z', template, depth === undefined ? {} : { depth }), 'Z');
  p = withAttr(p, 'Z', ATHLETE);
  return withRating(p, 'Z', CRAFT, craft);
}

/** Physical profile of Z's in-breaking cut: stem peak speed, minimum speed at the break, recovery time, arrival. */
function breakProfile(play, seed) {
  const t = trace(play, seed, ['Z'], 4.5);
  const s = t.tr.Z;
  const y0 = s.y[0];
  const geo = firstTick(0, t.n - 1, (k) => s.y[k] - y0 > 1.5); // he has turned inside
  const arrive = firstTick(0, t.n - 1, (k) => s.y[k] - y0 > 6); // 6 yd into the new leg
  if (geo < 0 || arrive < 0 || !cleanRouteTick(t, arrive, 'Z')) return null;
  let peak = 0;
  for (let k = 0; k <= geo; k++) if (s.speed[k] > peak) peak = s.speed[k];
  // minimum speed in a window that brackets the cut (from half a second before he turns to the arrival point)
  let minV = Infinity;
  let minTick = -1;
  for (let k = Math.max(0, geo - 45); k <= arrive; k++) if (s.speed[k] < minV) { minV = s.speed[k]; minTick = k; }
  // "Recovery": how long he spends below 80 % of his stem speed around the cut - from the last tick before the
  // minimum on which he still had it, to the first tick after the minimum on which he has it back.
  let down = minTick;
  while (down > 0 && s.speed[down] < 0.8 * peak) down--;
  const back = firstTick(minTick, t.n - 1, (k) => s.speed[k] >= 0.8 * peak);
  return {
    peak,
    minV,
    retention: minV / peak,
    recovery: back >= 0 && cleanRouteTick(t, back, 'Z') ? (back - down) * DT : NaN,
    arrive: arrive * DT,
  };
}

test('rule 3: the poor route runner loses more speed through a sharp 90-degree break and takes longer to recover', (t) => {
  const poorPlay = playFor('dig', 12, 40);
  const goodPlay = playFor('dig', 12, 95);
  const rows = [];
  for (const seed of SEEDS) {
    const poor = breakProfile(poorPlay, seed);
    const good = breakProfile(goodPlay, seed);
    if (poor && good) rows.push({ seed, poor, good });
  }
  assert.ok(rows.length >= SEEDS.length * 0.75, `only ${rows.length}/${SEEDS.length} seeds gave a clean sample of the dig`);
  const minPoor = mean(rows.map((r) => r.poor.minV));
  const minGood = mean(rows.map((r) => r.good.minV));
  const recRows = rows.filter((r) => Number.isFinite(r.good.recovery));
  t.diagnostic(`stem peak ${fmt(mean(rows.map((r) => r.good.peak)))} yd/s; min speed at the break: poor ${fmt(minPoor)} vs good ${fmt(minGood)} yd/s (retention ${fmt(mean(rows.map((r) => r.poor.retention)))} vs ${fmt(mean(rows.map((r) => r.good.retention)))}); ` +
    `time below 80 % of stem speed: poor ${fmt(mean(recRows.map((r) => (Number.isFinite(r.poor.recovery) ? r.poor.recovery : 2))))} s vs good ${fmt(mean(recRows.map((r) => r.good.recovery)))} s; 6 yd inside at poor ${fmt(mean(rows.map((r) => r.poor.arrive)))} s vs good ${fmt(mean(rows.map((r) => r.good.arrive)))} s`);

  // Same athlete: the same speed down the stem (within 3 %).
  for (const r of rows) assert.ok(Math.abs(r.poor.peak - r.good.peak) <= 0.03 * r.good.peak, `seed ${r.seed}: stem speeds differ (${fmt(r.poor.peak)} vs ${fmt(r.good.peak)}) although only route craft changed`);

  // (1) Minimum speed: lower in EVERY seed, and by a meaningful margin on average (>= 10 % and >= 0.6 yd/s; the
  // documented cut-retention formula separates these two ratings by about a third).
  assert.equal(fraction(rows, (r) => r.poor.minV < r.good.minV), 1, 'the poor route runner must be slower at the break in every seed');
  assert.ok(minPoor <= 0.9 * minGood, `minimum speed poor ${fmt(minPoor)} vs good ${fmt(minGood)} yd/s: less than a 10 % difference`);
  assert.ok(minGood - minPoor >= 0.6, `minimum speed differs by only ${fmt(minGood - minPoor)} yd/s`);

  // (2) Recovery: the poor runner spends longer below 80 % of his stem speed (a run that never gets back there
  // inside the sample counts as slower).
  assert.ok(recRows.length >= rows.length * 0.75, 'the good route runner must regain 80 % of his stem speed after the break');
  const slower = fraction(recRows, (r) => !Number.isFinite(r.poor.recovery) || r.poor.recovery > r.good.recovery);
  assert.ok(slower >= 0.9, `the poor route runner recovered more slowly in only ${fmt(100 * slower, 0)} % of seeds`);
  const dRec = mean(recRows.map((r) => (Number.isFinite(r.poor.recovery) ? r.poor.recovery : r.good.recovery + 1) - r.good.recovery));
  assert.ok(dRec >= 0.08, `the poor route runner spends only ${fmt(dRec)} s longer below 80 % of his stem speed (need >= 0.08 s)`);

  // (3) Net: he is later to the spot 6 yd inside the break.
  const dArr = mean(rows.map((r) => r.poor.arrive - r.good.arrive));
  assert.ok(dArr >= 0.08, `the poor route runner reached the spot 6 yd inside the break only ${fmt(dArr)} s later (need >= 0.08 s)`);
  assert.equal(fraction(rows, (r) => r.poor.arrive > r.good.arrive), 1, 'the poor route runner must arrive later in every seed');
});

test('rule 3 control: without a break (go route) the two versions run the same - the loss is in the cut', () => {
  const poorPlay = playFor('go', undefined, 40);
  const goodPlay = playFor('go', undefined, 95);
  let n = 0;
  for (const seed of SEEDS.slice(0, 6)) {
    const a = trace(poorPlay, seed, ['Z'], 3.0);
    const b = trace(goodPlay, seed, ['Z'], 3.0);
    const ta = firstTick(0, a.n - 1, (k) => a.tr.Z.x[k] - a.losX >= 15);
    const tb = firstTick(0, b.n - 1, (k) => b.tr.Z.x[k] - b.losX >= 15);
    if (!cleanRouteTick(a, ta, 'Z') || !cleanRouteTick(b, tb, 'Z')) continue;
    n++;
    assert.ok(Math.abs(ta - tb) <= 2, `seed ${seed}: 15 yd of a straight go route took ${ta} vs ${tb} ticks; route craft must not change straight-line speed`);
  }
  assert.ok(n >= 4, 'not enough clean go-route samples');
});

test('rule 3: nobody cuts 90 degrees at full speed, and a sharper cut costs more than a gentle one', (t) => {
  // The same (good) route runner on three in-breaking routes of increasing sharpness at the same depth:
  // a post (about 45 degrees), a dig (90) - and the dig for the poor runner for reference.
  const seeds = SEEDS.slice(0, 8);
  const ret = { post: [], dig: [] };
  for (const seed of seeds) {
    const post = breakProfile(playFor('post', 12, 95), seed);
    const dig = breakProfile(playFor('dig', 12, 95), seed);
    if (!post || !dig) continue;
    ret.post.push(post.retention);
    ret.dig.push(dig.retention);
    assert.ok(dig.retention < post.retention, `seed ${seed}: a 90-degree dig kept ${fmt(dig.retention)} of stem speed, a post ${fmt(post.retention)}: the sharper cut must cost more`);
  }
  assert.ok(ret.dig.length >= 6, 'not enough clean samples');
  t.diagnostic(`speed kept through the break by a 95-rated route runner: post ${fmt(mean(ret.post))}, dig ${fmt(mean(ret.dig))}`);
  // Even an elite route runner sheds a real share of his speed in a sharp 90-degree cut.
  assert.ok(mean(ret.dig) <= 0.8, `an elite route runner kept ${fmt(mean(ret.dig))} of his speed through a sharp 90-degree cut`);
  assert.ok(mean(ret.dig) >= 0.35, `an elite route runner kept only ${fmt(mean(ret.dig))} of his speed through a 90-degree cut (he should not stop dead)`);
});
