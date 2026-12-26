import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTR_DEFS, ATTR_KEYS, ATTR_GROUPS, ARCHETYPES, ARCHETYPE_BY_ID, DERIVED_SPECS, DERIVED_FUNCTION_FIELDS,
  DEFAULT_ARCHETYPE_BY_POS, DEFAULT_ARCHETYPE_BY_ID, BODY_DEFAULTS, BODY_LIMITS,
  clampAttr, makeAttrs, makeBody, getArchetype, archetypesForPos, defaultArchetypeFor, derive, derivedSpec, baseValue,
  makeCurve, evalCurve, ratingCurve, speedFromRating, accelFromRating, reactionFromRating, throwVelFromRating,
  cutRetention, cutSpeedRetention, turnRate, turnRateAtSpeed, accelAt, accelAtSpeed, sigmaAtDistance, accuracySigmaAt,
  fatigueMultipliers, massFactor, reachFromBody, standingReachFromBody, plantTimeForCut, consistencySigma,
  routeDepthClass, sampleVarianceMul,
} from '../../src/core/attributes.js';
import { defaultParams, resolveParams, PARAM_DEFS } from '../../src/core/params.js';
import { makeRng, rngNext } from '../../src/core/rng.js';

const CONTRACT_KEYS = ('spd acc agi str cod sta awr prc rea dis rel srr mrr drr cth cit ctc thp sac mac dac ant pro pka tup ' +
  'mcv zcv prs rcv bsk rrc pbk rbk anc ftw bwr bsh pmv fmv pur tak hit oft').split(' ');
const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b} (+-${eps})`);
const flat = (attrs) => ({ attrs, body: { ...BODY_DEFAULTS } });
const all = (v, over) => {
  const a = {};
  for (const k of CONTRACT_KEYS) a[k] = v;
  return Object.assign(a, over);
};

/** Numeric view of a derive() result, including samples of the function fields. */
function numeric(d) {
  const out = {};
  for (const k of Object.keys(d)) if (typeof d[k] === 'number') out[k] = d[k];
  for (const cls of ['short', 'medium', 'deep', 'none']) {
    out['cut90_' + cls] = d.cutSpeedRetention(Math.PI / 2, cls);
    out['cut45_' + cls] = d.cutSpeedRetention(Math.PI / 4, cls);
  }
  out.turn6 = d.turnRateAtSpeed(6);
  out.acc4 = d.accelAtSpeed(4);
  out.sig15 = d.accuracySigmaAt(15);
  out.sig30 = d.accuracySigmaAt(30);
  return out;
}

test('ATTR_DEFS covers exactly the contract keys with group + doc', () => {
  assert.deepEqual(ATTR_DEFS.map((a) => a.key), CONTRACT_KEYS);
  assert.deepEqual([...ATTR_KEYS], CONTRACT_KEYS);
  for (const a of ATTR_DEFS) {
    assert.ok(a.label.length > 2, a.key);
    assert.ok(ATTR_GROUPS.includes(a.group), a.key);
    assert.ok(a.doc.length > 15, a.key);
    assert.ok(a.usedIn.length >= 1, a.key + ' feeds no formula');
    for (const n of a.usedIn) assert.ok(derivedSpec(n).keys.includes(a.key));
  }
});

test('clampAttr', () => {
  assert.equal(clampAttr(120), 99);
  assert.equal(clampAttr(-5), 0);
  assert.equal(clampAttr(73.5), 73.5);
  assert.equal(clampAttr(NaN), 50);
  assert.equal(clampAttr(undefined), 50);
  assert.equal(clampAttr('88'), 50);
});

test('curves hit their anchors and are monotonic and bounded', () => {
  const c = makeCurve(6.8, 8.6, 10.6);
  near(evalCurve(c, 0), 6.8, 1e-12);
  near(evalCurve(c, 50), 8.6, 1e-12);
  near(evalCurve(c, 99), 10.6, 1e-12);
  assert.equal(evalCurve(c, 150), evalCurve(c, 99));
  assert.equal(evalCurve(c, -10), evalCurve(c, 0));
  near(ratingCurve(50, 0.48, 0.33, 0.18), 0.33, 1e-12);
  assert.throws(() => makeCurve(0, 2, 1));
  assert.throws(() => makeCurve(0, 0, 1));
  for (const s of DERIVED_SPECS) {
    const lo = Math.min(s.anchors[0], s.anchors[2]);
    const hi = Math.max(s.anchors[0], s.anchors[2]);
    const dir = Math.sign(s.anchors[2] - s.anchors[0]);
    let prev = evalCurve(s.curve, 0);
    near(prev, s.anchors[0], 1e-12);
    near(evalCurve(s.curve, 50), s.anchors[1], 1e-12);
    near(evalCurve(s.curve, 99), s.anchors[2], 1e-12);
    for (let r = 1; r <= 99; r++) {
      const v = evalCurve(s.curve, r);
      assert.ok(v >= lo - 1e-12 && v <= hi + 1e-12, s.name);
      assert.ok((v - prev) * dir > 0, s.name + ' not strictly monotonic at ' + r);
      // smooth: no step larger than 4% of the full span per rating point
      assert.ok(Math.abs(v - prev) < 0.04 * (hi - lo), s.name + ' jump at ' + r);
      prev = v;
    }
    let sum = 0;
    for (const w of s.w) {
      assert.ok(w > 0);
      sum += w;
    }
    near(sum, 1, 1e-9);
  }
});

test('contract anchor points', () => {
  near(speedFromRating(99), 10.6, 1e-9);
  near(speedFromRating(50), 8.6, 1e-9);
  near(reactionFromRating(99), 0.18, 1e-9);
  near(reactionFromRating(50), 0.33, 1e-9);
  near(throwVelFromRating(99), 26.5, 1e-9);
  near(throwVelFromRating(50), 22, 1e-9);
  assert.ok(accelFromRating(99) > accelFromRating(50));
  const d99 = derive(flat(all(99)));
  const d50 = derive(flat(all(50)));
  near(d99.maxSpeed, 10.6, 1e-9);
  near(d50.maxSpeed, 8.6, 1e-9);
  near(d99.reactionTime, 0.18, 1e-9);
  near(d50.reactionTime, 0.33, 1e-9);
  near(d99.throwVelMax, 26.5, 1e-9);
  assert.equal(baseValue('maxSpeed', { spd: 99 }), d99.maxSpeed);
  assert.throws(() => baseValue('nope', {}));
});

test('archetypes: every required type exists with ALL keys in range and a plausible body', () => {
  const required = ['qb_pocket', 'qb_field_general', 'qb_scrambler', 'qb_gunslinger', 'rb_power', 'rb_speed', 'rb_receiving',
    'rb_passpro', 'fb_lead', 'wr_deep', 'wr_possession', 'wr_slot', 'wr_technician', 'wr_x_iso', 'te_receiving', 'te_blocking',
    'te_balanced', 'ol_lt_passpro', 'ol_tackle_mauler', 'ol_guard_passpro', 'ol_guard_mauler', 'ol_center_passpro',
    'ol_center_mauler', 'de_speed', 'de_power', 'dt_nose', 'dt_3tech', 'olb_edge', 'olb_coverage', 'ilb_mike', 'ilb_coverage',
    'cb_press', 'cb_zone', 'cb_slot', 's_free', 's_box', 's_hybrid'];
  assert.ok(Array.isArray(ARCHETYPES));
  assert.deepEqual(ARCHETYPES.map((a) => a.id).sort(), required.slice().sort());
  const positions = new Set(['QB', 'RB', 'FB', 'WR', 'TE', 'OL', 'DE', 'DT', 'OLB', 'ILB', 'CB', 'S']);
  for (const a of ARCHETYPES) {
    assert.ok(positions.has(a.pos), a.id);
    assert.ok(a.label && a.doc, a.id);
    assert.deepEqual(Object.keys(a.attrs), CONTRACT_KEYS, a.id);
    for (const k of CONTRACT_KEYS) {
      assert.ok(Number.isInteger(a.attrs[k]) && a.attrs[k] >= 0 && a.attrs[k] <= 99, a.id + '.' + k);
    }
    for (const k of ['heightIn', 'weightLb', 'armIn']) {
      assert.ok(a.body[k] >= BODY_LIMITS[k].min && a.body[k] <= BODY_LIMITS[k].max, a.id + '.' + k);
    }
    assert.equal(ARCHETYPES[a.id], a, 'lookup by id on the array');
    assert.equal(ARCHETYPE_BY_ID[a.id], a);
    assert.equal(getArchetype(a.id), a);
    assert.ok(Object.isFrozen(a.attrs));
  }
  assert.equal(getArchetype('toString'), undefined);
  for (const p of [...positions, 'NB']) {
    assert.ok(archetypesForPos(p).length >= 1, p);
    assert.ok(getArchetype(DEFAULT_ARCHETYPE_BY_POS[p]), p);
  }
  for (const id of Object.keys(DEFAULT_ARCHETYPE_BY_ID)) assert.ok(getArchetype(DEFAULT_ARCHETYPE_BY_ID[id]), id);
  assert.equal(defaultArchetypeFor('WR', 'X'), 'wr_x_iso');
  assert.equal(defaultArchetypeFor('OL', 'LT'), 'ol_lt_passpro');
  assert.equal(defaultArchetypeFor('TE', 'X'), 'te_balanced', 'id default ignored when position disagrees');
  assert.equal(defaultArchetypeFor('NB', 'NB'), 'cb_slot');
  assert.equal(defaultArchetypeFor('S'), 's_hybrid');
  assert.equal(archetypesForPos('WR').length, 5);
  assert.equal(archetypesForPos('OL').length, 6);
});

test('archetypes have realistic NFL-like spreads', () => {
  const D = (id) => derive({ attrs: makeAttrs(id), body: makeBody(id) });
  const A = (id) => ARCHETYPE_BY_ID[id].attrs;
  assert.ok(D('wr_deep').maxSpeed > D('wr_possession').maxSpeed);
  assert.ok(D('wr_deep').maxSpeed > D('ilb_mike').maxSpeed + 0.5);
  assert.ok(D('cb_press').maxSpeed > D('ol_lt_passpro').maxSpeed + 1.2);
  assert.ok(D('wr_technician').cutSpeedRetention(Math.PI / 2, 'medium') > D('wr_x_iso').cutSpeedRetention(Math.PI / 2, 'medium') + 0.05, 'technician vs big body');
  assert.ok(D('qb_gunslinger').throwVelMax > D('qb_field_general').throwVelMax + 1);
  assert.ok(D('qb_field_general').readTime < D('qb_gunslinger').readTime);
  assert.ok(D('qb_scrambler').maxSpeed > D('qb_pocket').maxSpeed + 0.8);
  assert.ok(D('qb_pocket').accSigmaShort < D('qb_scrambler').accSigmaShort);
  assert.ok(D('de_speed').finesseRush > D('de_power').finesseRush);
  assert.ok(D('de_power').powerRush > D('de_speed').powerRush);
  assert.ok(D('dt_nose').anchor > D('de_speed').anchor);
  assert.ok(D('ol_lt_passpro').mirrorSkill > D('ol_guard_mauler').mirrorSkill + 0.1);
  assert.ok(D('ol_guard_mauler').anchor > D('ol_lt_passpro').anchor);
  assert.ok(D('ol_center_passpro').pickupAwareness > D('ol_tackle_mauler').pickupAwareness);
  assert.ok(D('rb_passpro').passBlockPower > D('rb_speed').passBlockPower + 0.15);
  assert.ok(D('rb_power').breakTackle > D('rb_speed').breakTackle);
  assert.ok(D('rb_speed').elusiveness > D('rb_power').elusiveness);
  assert.ok(D('cb_press').pressSkill > D('cb_zone').pressSkill + 0.15);
  assert.ok(D('cb_zone').zoneSkill > D('cb_press').zoneSkill);
  assert.ok(D('cb_press').manSkill > D('cb_zone').manSkill);
  assert.ok(D('s_free').ballSkill > D('s_box').ballSkill);
  assert.ok(D('s_box').hitPower > D('s_free').hitPower);
  assert.ok(D('ilb_coverage').zoneSkill > D('ilb_mike').zoneSkill);
  assert.ok(D('ilb_mike').tackleSkill > D('cb_press').tackleSkill);
  assert.ok(D('te_blocking').runBlockPower > D('te_receiving').runBlockPower);
  assert.ok(D('wr_x_iso').contestedCatch > D('wr_slot').contestedCatch + 0.15);
  assert.ok(D('wr_x_iso').releaseVsPress > D('wr_slot').releaseVsPress);
  // an elite rusher is not automatically unblockable, an elite corner not automatically glued
  assert.ok(D('de_speed').finesseRush - D('ol_lt_passpro').mirrorSkill < 0.15);
  assert.ok(D('wr_deep').maxSpeed - D('cb_press').maxSpeed < 0.4);
  // ratings stay in a believable band: no skill-position starter below 60 speed, no lineman above 70
  for (const a of ARCHETYPES) {
    if (a.pos === 'OL' || a.pos === 'DT') assert.ok(a.attrs.spd <= 72, a.id);
    if (['WR', 'CB', 'S', 'RB'].includes(a.pos)) assert.ok(a.attrs.spd >= 84, a.id);
    if (a.pos === 'OL') assert.ok(a.body.weightLb >= 295, a.id);
  }
  assert.ok(A('qb_pocket').thp >= 85);
});

test('makeAttrs / makeBody', () => {
  const a = makeAttrs('wr_slot', { spd: 150, cth: -3, bogus: 12, agi: NaN, srr: '99' });
  assert.deepEqual(Object.keys(a), CONTRACT_KEYS);
  assert.equal(a.spd, 99);
  assert.equal(a.cth, 0);
  assert.equal('bogus' in a, false);
  assert.equal(a.agi, ARCHETYPE_BY_ID.wr_slot.attrs.agi, 'NaN override ignored');
  assert.equal(a.srr, ARCHETYPE_BY_ID.wr_slot.attrs.srr, 'non-numeric override ignored');
  a.spd = 1;
  assert.equal(ARCHETYPE_BY_ID.wr_slot.attrs.spd, 90, 'archetype is not mutated');
  assert.notEqual(makeAttrs('wr_slot'), makeAttrs('wr_slot'));
  assert.deepEqual(makeAttrs('no_such_thing'), all(50));
  assert.deepEqual(makeAttrs('WR'), makeAttrs('wr_possession'), 'position code resolves to its default archetype');
  assert.deepEqual(makeAttrs(undefined, { spd: 80 }), all(50, { spd: 80 }));

  assert.deepEqual(makeBody('dt_nose'), { heightIn: 74, weightLb: 335, armIn: 33 });
  assert.deepEqual(makeBody('dt_nose', { weightLb: 900, heightIn: 10 }), { heightIn: 60, weightLb: 400, armIn: 33 });
  assert.deepEqual(makeBody('zzz'), { ...BODY_DEFAULTS });
  const b = makeBody('dt_nose');
  b.weightLb = 1;
  assert.equal(ARCHETYPE_BY_ID.dt_nose.body.weightLb, 335);
});

test('derive returns every contract field, all finite, deterministic and non-mutating', () => {
  const required = ['maxSpeed', 'accel', 'decel', 'lateralAccel', 'maxTurnRate', 'backpedalSpeedFrac', 'shuffleSpeedFrac', 'plantTime',
    'reactionTime', 'recognitionTime', 'reach', 'mass', 'releaseVsPress', 'throwVelMax', 'releaseTime', 'readTime',
    'accSigmaShort', 'accSigmaMedium', 'accSigmaDeep', 'pressurePenalty', 'anticipationLead', 'pocketSense',
    'manSkill', 'zoneSkill', 'pressSkill', 'recoveryBurst', 'closeBurst', 'ballSkill', 'routeRecogTime', 'routeRecogDelay',
    'passBlockPower', 'runBlockPower', 'anchor', 'mirrorSkill', 'pickupAwareness', 'push', 'powerRush', 'finesseRush', 'shedRate',
    'pursuitAngleSkill', 'tackleRange', 'tackleSkill', 'openFieldTackle', 'hitPower', 'breakTackle', 'elusiveness',
    'hands', 'trafficCatch', 'contestedCatch', 'catchRadius', 'standingReach', 'jumpReach', 'bodyRadius', 'vertical',
    'consistencySigma', 'falseStepProb', 'commErrorProb', 'optionReadSkill', 'fatigueRate', 'staminaSusceptibility',
    'fatigue', 'fatigueSpeedMul', 'fatigueAccelMul', 'fatigueReactMul', 'accelCurveExp', 'heightIn', 'armIn'];
  for (const arch of ARCHETYPES) {
    const player = { attrs: makeAttrs(arch.id), body: makeBody(arch.id) };
    const before = JSON.stringify(player);
    const d = derive(player, defaultParams());
    assert.equal(JSON.stringify(player), before, 'derive must not mutate the player');
    for (const k of required) assert.ok(typeof d[k] === 'number' && Number.isFinite(d[k]), arch.id + '.' + k);
    for (const s of DERIVED_SPECS) assert.ok(Number.isFinite(d[s.name]), arch.id + '.' + s.name);
    for (const f of DERIVED_FUNCTION_FIELDS) assert.equal(typeof d[f], 'function', f);
    assert.deepEqual(Object.keys(d.accuracySigma), ['short', 'medium', 'deep']);
    assert.equal(d.accuracySigma.deep, d.accSigmaDeep);
    assert.equal(d.mass, player.body.weightLb);
    for (const k of Object.keys(d)) {
      if (typeof d[k] === 'number') assert.ok(d[k] >= 0, arch.id + '.' + k + ' negative');
    }
    // deterministic and JSON-safe
    const again = derive(player, defaultParams());
    assert.equal(JSON.stringify(d), JSON.stringify(again));
    assert.deepEqual(numeric(d), numeric(again));
    // omitted params == defaults
    assert.deepEqual(numeric(derive(player)), numeric(d));
  }
  // tolerant of sparse input
  const d0 = derive({});
  near(d0.maxSpeed, 8.6, 1e-9);
  assert.equal(d0.mass, BODY_DEFAULTS.weightLb);
  assert.ok(Number.isFinite(derive(undefined).accel));
});

test('INTEGRITY 11: every attribute key changes derive() output (50 -> 90), for an appropriate archetype', () => {
  const archFor = {
    Physical: 'wr_possession', Mental: 'ilb_mike', Receiving: 'wr_possession', Quarterback: 'qb_pocket',
    Coverage: 'cb_zone', Blocking: 'ol_guard_passpro', 'Pass Rush': 'de_speed', Tackling: 's_box',
  };
  for (const def of ATTR_DEFS) {
    const id = archFor[def.group];
    const body = makeBody(id);
    const lo = numeric(derive({ attrs: makeAttrs(id, { [def.key]: 50 }), body }));
    const hi = numeric(derive({ attrs: makeAttrs(id, { [def.key]: 90 }), body }));
    const changed = Object.keys(lo).filter((k) => lo[k] !== hi[k]);
    assert.ok(changed.length >= 1, def.key + ' is cosmetic: no derived number changed');
    // every spec that lists this attribute actually moves, by a meaningful amount
    for (const name of def.usedIn) {
      assert.ok(changed.includes(name), `${def.key} listed for ${name} but ${name} did not change`);
      const s = derivedSpec(name);
      const span = Math.abs(s.anchors[2] - s.anchors[0]);
      assert.ok(Math.abs(baseValue(name, makeAttrs(id, { [def.key]: 90 })) - baseValue(name, makeAttrs(id, { [def.key]: 50 }))) > 0.02 * span,
        `${def.key} -> ${name} effect is negligible`);
    }
    // and nothing that does NOT depend on it moves (no hidden cross-talk), ignoring downstream composites
    const downstream = new Set(def.usedIn);
    const composites = {
      hands: ['catchRadius'], tackleRangeFrac: ['tackleRange'], vertical: ['jumpReach'], recoveryBurst: ['closeBurst'],
      routeRecogTime: ['routeRecogDelay'], maxSpeed: ['acc4'], accel: ['acc4'], lateralAccel: ['turn6'], maxTurnRate: ['turn6'],
      cutSkillShort: ['cut90_short', 'cut45_short'], cutSkillMedium: ['cut90_medium', 'cut45_medium'],
      cutSkillDeep: ['cut90_deep', 'cut45_deep'], cutSkillBase: ['cut90_none', 'cut45_none'],
      accSigmaShort: ['sig15'], accSigmaMedium: ['sig15', 'sig30'], accSigmaDeep: ['sig30'],
    };
    for (const n of def.usedIn) for (const c of composites[n] || []) downstream.add(c);
    for (const k of changed) assert.ok(downstream.has(k), `${def.key} unexpectedly changed ${k}`);
  }
});

test('key attribute directions are correct (higher rating = better)', () => {
  const lowerIsBetter = new Set(['plantTime', 'staminaSusceptibility', 'fatigueRate', 'reactionTime', 'recognitionTime',
    'consistencySigma', 'falseStepProb', 'commErrorProb', 'releaseTime', 'readTime', 'accSigmaShort', 'accSigmaMedium',
    'accSigmaDeep', 'pressurePenalty', 'routeRecogTime']);
  const lo = derive(flat(all(40)));
  const hi = derive(flat(all(85)));
  for (const s of DERIVED_SPECS) {
    if (lowerIsBetter.has(s.name)) assert.ok(hi[s.name] < lo[s.name], s.name);
    else assert.ok(hi[s.name] > lo[s.name], s.name);
  }
});

test('cut speed retention: poor route runners lose far more through sharp breaks (Integrity rule 3)', () => {
  const H = Math.PI / 2;
  near(cutRetention(0, H), 0.35, 0.01);
  near(cutRetention(1, H), 0.70, 0.01);
  near(cutRetention(0.5, H), 0.46, 0.01);
  near(cutRetention(0.8, H), 0.60, 0.01);
  assert.equal(cutRetention(0.5, 0), 1);
  // monotonic in angle (more severe -> less retained) and in skill
  for (const q of [0, 0.25, 0.5, 0.75, 1]) {
    let prev = 1;
    for (let deg = 5; deg <= 180; deg += 5) {
      const r = cutRetention(q, (deg * Math.PI) / 180);
      assert.ok(r < prev || (r === 0.03 && prev === 0.03), `q=${q} deg=${deg}`);
      assert.ok(r >= 0.03 && r <= 1);
      prev = r;
    }
  }
  for (let deg = 10; deg <= 180; deg += 10) {
    let prev = 0;
    for (let q = 0; q <= 1.0001; q += 0.1) {
      const r = cutRetention(q, (deg * Math.PI) / 180);
      assert.ok(r > prev || (r === 0.03 && prev === 0.03), `deg=${deg} q=${q}`);
      prev = r;
    }
  }
  // symmetric and periodic in angle; penalty scales the loss; clamps
  assert.equal(cutRetention(0.6, -H), cutRetention(0.6, H));
  near(cutRetention(0.6, H + 2 * Math.PI), cutRetention(0.6, H), 1e-12);
  near(cutRetention(0.6, 1.5 * Math.PI), cutRetention(0.6, H), 1e-12);
  assert.equal(cutRetention(0.6, H, 0), 1);
  near(1 - cutRetention(0.6, H, 0.5), (1 - cutRetention(0.6, H, 1)) / 2, 1e-12);
  assert.equal(cutRetention(0, Math.PI, 2), 0.03);
  assert.ok(cutRetention(1, Math.PI) < 0.15, 'a full reversal nearly stops even an elite mover');

  // through derive: the right route-running attribute is used for each depth class
  const body = { ...BODY_DEFAULTS };
  const base = derive({ attrs: all(60), body });
  for (const [key, cls] of [['srr', 'short'], ['mrr', 'medium'], ['drr', 'deep']]) {
    const good = derive({ attrs: all(60, { [key]: 95 }), body });
    for (const c of ['short', 'medium', 'deep']) {
      if (c === cls) assert.ok(good.cutSpeedRetention(H, c) > base.cutSpeedRetention(H, c) + 0.03, key + ' ' + c);
      else assert.equal(good.cutSpeedRetention(H, c), base.cutSpeedRetention(H, c), key + ' must not affect ' + c);
    }
    assert.equal(good.cutSpeedRetention(H), base.cutSpeedRetention(H), 'generic class ignores route running');
  }
  const poor = derive({ attrs: makeAttrs('wr_possession', { cod: 45, mrr: 40 }), body });
  const elite = derive({ attrs: makeAttrs('wr_possession', { cod: 96, mrr: 97 }), body });
  assert.ok(elite.cutSpeedRetention(H, 'medium') - poor.cutSpeedRetention(H, 'medium') > 0.12);
  // the gap is larger on sharp cuts than on gentle ones
  const gap90 = elite.cutSpeedRetention(H, 'medium') - poor.cutSpeedRetention(H, 'medium');
  const gap30 = elite.cutSpeedRetention(Math.PI / 6, 'medium') - poor.cutSpeedRetention(Math.PI / 6, 'medium');
  assert.ok(gap90 > gap30);
  assert.ok(poor.plantTime > elite.plantTime + 0.05);
  // module-level form agrees with the closure; params penalty is live
  assert.equal(cutSpeedRetention(elite, H, 'medium'), elite.cutSpeedRetention(H, 'medium'));
  const harsh = derive({ attrs: makeAttrs('wr_possession'), body }, resolveParams({ routeBreakPenalty: 1.5 }));
  const normal = derive({ attrs: makeAttrs('wr_possession'), body });
  assert.ok(harsh.cutSpeedRetention(H, 'short') < normal.cutSpeedRetention(H, 'short'));
  near(harsh.plantTime, normal.plantTime * 1.5, 1e-12);
  assert.equal(routeDepthClass(5), 'short');
  assert.equal(routeDepthClass(12), 'medium');
  assert.equal(routeDepthClass(25), 'deep');
  assert.equal(routeDepthClass(13.9), 'medium');
  assert.equal(routeDepthClass(15), 'deep', 'the shipped dig (15) and comeback (16) break as deep routes: drr is live on stock templates');
  near(plantTimeForCut(0.2, H), 0.2, 1e-12);
  near(plantTimeForCut(0.2, H / 2), 0.1, 1e-12);
  near(plantTimeForCut(0.2, Math.PI), 0.4, 1e-12);
  assert.equal(plantTimeForCut(0.2, 0), 0);
});

test('turn rate and acceleration curves', () => {
  assert.equal(turnRate(8, 10, 0), 10);
  assert.equal(turnRate(8, 10, 0.5), 10);
  near(turnRate(8, 10, 4), 2, 1e-12);
  near(turnRate(8, 10, -4), 2, 1e-12);
  let prev = Infinity;
  for (let v = 0; v <= 11; v += 0.25) {
    const r = turnRate(8, 10, v);
    assert.ok(r <= prev);
    prev = r;
  }
  assert.equal(accelAt(9, 10, 2, 0), 9);
  assert.equal(accelAt(9, 10, 2, 10), 0);
  assert.equal(accelAt(9, 10, 2, 12), 0);
  near(accelAt(9, 10, 2, 5), 6.75, 1e-12);
  near(accelAt(9, 10, 1, 5), 4.5, 1e-12);
  assert.equal(accelAt(9, 0, 2, 1), 0);
  const d = derive(flat(all(80)));
  assert.equal(d.turnRateAtSpeed(7), turnRateAtSpeed(d, 7));
  assert.equal(d.accelAtSpeed(3), accelAtSpeed(d, 3));
  assert.ok(d.turnRateAtSpeed(d.maxSpeed) < 1.2, 'no instant 90-degree turns at top speed');

  // simulated 40-yard dash from the acceleration model is NFL-plausible and ordered
  const forty = (r) => {
    const p = derive(flat(all(50, { spd: r, acc: r })));
    let x = 0, v = 0, t = 0;
    while (x < 40) {
      v += p.accelAtSpeed(v) / 60;
      x += v / 60;
      t += 1 / 60;
    }
    return t;
  };
  assert.ok(forty(99) > 4.2 && forty(99) < 4.6, 'elite forty ' + forty(99));
  assert.ok(forty(75) > forty(99) + 0.25);
  assert.ok(forty(50) > forty(75) + 0.25 && forty(50) < 5.7);
});

test('QB accuracy sigma by depth and pressure', () => {
  const qb = derive({ attrs: makeAttrs('qb_pocket'), body: makeBody('qb_pocket') });
  near(qb.accuracySigmaAt(10), qb.accSigmaShort, 1e-12);
  near(qb.accuracySigmaAt(20), qb.accSigmaMedium, 1e-12);
  near(qb.accuracySigmaAt(40), qb.accSigmaDeep, 1e-12);
  assert.equal(accuracySigmaAt(qb, 33), qb.accuracySigmaAt(33));
  let prev = 0;
  for (let dist = 0; dist <= 70; dist += 1) {
    const s = qb.accuracySigmaAt(dist);
    assert.ok(s > prev, 'sigma grows with distance at ' + dist);
    prev = s;
  }
  near(sigmaAtDistance(1, 2, 4, 0), 0.35, 1e-12);
  near(sigmaAtDistance(1, 2, 4, 15), 1.5, 1e-12);
  near(sigmaAtDistance(1, 2, 4, 30), 3, 1e-12);
  near(sigmaAtDistance(1, 2, 4, 50), 5, 1e-12);
  near(sigmaAtDistance(1, 4, 4, 50), 5, 1e-12);
  assert.equal(sigmaAtDistance(1, 2, 4, -5), sigmaAtDistance(1, 2, 4, 0));
  // anchors in yards of aim error
  const avg = derive(flat(all(50)));
  const elite = derive(flat(all(99)));
  // (anchors widened in the calibration pass: the old ones made every pass land on the numbers - see DECISIONS.md)
  near(avg.accSigmaShort, 0.95, 1e-9);
  near(elite.accSigmaShort, 0.48, 1e-9);
  near(avg.accSigmaDeep, 3.6, 1e-9);
  near(elite.accSigmaDeep, 1.8, 1e-9);
  assert.ok(avg.pressurePenalty > elite.pressurePenalty);
  near(avg.pressurePenalty, 1.0, 1e-9);
  near(avg.anticipationLead, 0.15, 1e-9);
  near(elite.anticipationLead, 0.5, 1e-9);
  assert.ok(elite.readTime < avg.readTime && elite.releaseTime < avg.releaseTime);
});

test('fatigue and stamina reduce speed / accel and slow reactions', () => {
  const body = { ...BODY_DEFAULTS };
  const fresh = derive({ attrs: all(70), body }, undefined, { fatigue: 0 });
  const tired = derive({ attrs: all(70), body }, undefined, { fatigue: 0.8 });
  assert.equal(fresh.fatigueSpeedMul, 1);
  assert.ok(tired.maxSpeed < fresh.maxSpeed);
  assert.ok(tired.accel < fresh.accel);
  assert.ok(tired.decel < fresh.decel);
  assert.ok(tired.lateralAccel < fresh.lateralAccel);
  assert.ok(tired.reactionTime > fresh.reactionTime);
  assert.ok(tired.recognitionTime > fresh.recognitionTime);
  assert.ok(tired.readTime > fresh.readTime);
  assert.ok(tired.routeRecogTime > fresh.routeRecogTime);
  assert.equal(tired.fatigue, 0.8);
  // monotonic in fatigue, bounded
  let prev = fresh.maxSpeed;
  for (let f = 0.1; f <= 1.0001; f += 0.1) {
    const d = derive({ attrs: all(70), body }, undefined, { fatigue: f });
    assert.ok(d.maxSpeed < prev);
    assert.ok(d.maxSpeed > 0.8 * fresh.maxSpeed);
    prev = d.maxSpeed;
  }
  assert.equal(derive({ attrs: all(70), body }, undefined, { fatigue: 5 }).maxSpeed, derive({ attrs: all(70), body }, undefined, { fatigue: 1 }).maxSpeed);
  assert.equal(derive({ attrs: all(70), body }, undefined, { fatigue: -1 }).maxSpeed, fresh.maxSpeed);
  // stamina resists fatigue
  const lowSta = derive({ attrs: all(70, { sta: 40 }), body }, undefined, { fatigue: 0.8 });
  const highSta = derive({ attrs: all(70, { sta: 95 }), body }, undefined, { fatigue: 0.8 });
  assert.ok(highSta.maxSpeed > lowSta.maxSpeed);
  assert.ok(highSta.accel > lowSta.accel);
  assert.ok(highSta.reactionTime < lowSta.reactionTime);
  assert.ok(highSta.fatigueRate < lowSta.fatigueRate);
  // player.fatigue is used when opts.fatigue is absent; opts wins
  assert.equal(derive({ attrs: all(70), body, fatigue: 0.8 }).maxSpeed, tired.maxSpeed);
  assert.equal(derive({ attrs: all(70), body, fatigue: 0.8 }, undefined, { fatigue: 0 }).maxSpeed, fresh.maxSpeed);
  // fatigueEffect param is live; 0 disables
  const off = derive({ attrs: all(70), body }, resolveParams({ fatigueEffect: 0 }), { fatigue: 0.8 });
  assert.equal(off.maxSpeed, fresh.maxSpeed);
  const strong = derive({ attrs: all(70), body }, resolveParams({ fatigueEffect: 2 }), { fatigue: 0.8 });
  assert.ok(strong.maxSpeed < tired.maxSpeed);
  const m = fatigueMultipliers(1, 0, 3);
  assert.ok(m.speed >= 0.5 && m.accel >= 0.4);
  assert.deepEqual(fatigueMultipliers(0, 50, 1), { speed: 1, accel: 1, reaction: 1 });
});

test('variance multipliers', () => {
  const p = flat(all(70));
  const base = derive(p);
  const up = derive(p, undefined, { varianceMul: 1.05 });
  near(up.maxSpeed, base.maxSpeed * 1.05, 1e-12);
  near(up.accel, base.accel * 1.05, 1e-12);
  assert.equal(up.reactionTime, base.reactionTime);
  const v = derive(p, undefined, { varianceMul: { physical: 0.95, reaction: 1.2, skill: 0.9 } });
  near(v.maxSpeed, base.maxSpeed * 0.95, 1e-12);
  near(v.reactionTime, base.reactionTime * 1.2, 1e-12);
  near(v.readTime, base.readTime * 1.2, 1e-12);
  near(v.manSkill, base.manSkill * 0.9, 1e-12);
  near(v.accSigmaMedium, base.accSigmaMedium / 0.9, 1e-12);
  assert.deepEqual(numeric(derive(p, undefined, { varianceMul: {} })), numeric(base));
  assert.deepEqual(numeric(derive(p, undefined, { varianceMul: 0 })), numeric(base), 'non-positive multipliers are ignored');
  // skills never exceed 1 from variance alone
  const top = derive(flat(all(99)), undefined, { varianceMul: { skill: 1.15 } });
  assert.equal(top.manSkill, 1);
  assert.equal(top.hands, 1);
});

test('sampleVarianceMul: deterministic, exactly 6 draws, discipline tightens the spread', () => {
  const a = makeRng(77);
  const b = makeRng(77);
  const s1 = sampleVarianceMul(a, all(60), undefined, 0.5);
  for (let i = 0; i < 6; i++) rngNext(b);
  assert.equal(a.s, b.s);
  assert.deepEqual(Object.keys(s1), ['physical', 'reaction', 'skill']);
  assert.deepEqual(sampleVarianceMul(makeRng(77), all(60), undefined, 0.5), s1);
  // zero amount -> exactly 1, still 6 draws
  const z = makeRng(77);
  assert.deepEqual(sampleVarianceMul(z, all(60), undefined, 0), { physical: 1, reaction: 1, skill: 1 });
  assert.equal(z.s, a.s);
  assert.deepEqual(sampleVarianceMul(makeRng(1), all(60), resolveParams({ varianceScale: 0 })), { physical: 1, reaction: 1, skill: 1 });
  // per-channel amounts
  const pc = sampleVarianceMul(makeRng(77), all(60), undefined, { performance: 0, reaction: 0.5, execution: 0 });
  assert.equal(pc.physical, 1);
  assert.equal(pc.skill, 1);
  assert.equal(pc.reaction, s1.reaction);
  // spread: disciplined players vary less; bounds hold; mean ~ 1
  const spread = (attrs) => {
    const rng = makeRng(2025);
    let sq = 0, sum = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) {
      const s = sampleVarianceMul(rng, attrs, undefined, 0.5);
      assert.ok(s.physical >= 0.88 && s.physical <= 1.08);
      assert.ok(s.reaction >= 0.7 && s.reaction <= 1.6);
      assert.ok(s.skill >= 0.8 && s.skill <= 1.15);
      sum += s.physical;
      sq += (s.physical - 1) ** 2;
    }
    near(sum / N, 1, 0.002);
    return Math.sqrt(sq / N);
  };
  const loose = spread(all(60, { dis: 30, awr: 30 }));
  const tight = spread(all(60, { dis: 95, awr: 95 }));
  assert.ok(loose > tight * 2);
  near(tight, consistencySigma(all(60, { dis: 95, awr: 95 })), 0.002);
  assert.ok(consistencySigma(all(50), resolveParams({ varianceScale: 2 })) > consistencySigma(all(50)) * 1.99);
});

test('body measurements matter: reach, mass factors, radius', () => {
  near(reachFromBody(72, 32), (32 + 8.64) / 36, 1e-12);
  near(standingReachFromBody(72, 32), (0.86 * 72 + 32) / 36, 1e-12);
  assert.equal(massFactor(300, 300), 1);
  assert.equal(massFactor(1000, 300), 1.25);
  assert.equal(massFactor(50, 300), 0.7);
  const attrs = all(70);
  const small = derive({ attrs, body: { heightIn: 69, weightLb: 185, armIn: 30 } });
  const big = derive({ attrs, body: { heightIn: 78, weightLb: 320, armIn: 35 } });
  for (const k of ['reach', 'standingReach', 'jumpReach', 'catchRadius', 'tackleRange', 'bodyRadius', 'mass', 'anchor', 'push', 'powerRush', 'hitPower', 'breakTackle']) {
    assert.ok(big[k] > small[k], k);
  }
  assert.equal(big.maxSpeed, small.maxSpeed, 'speed comes from the rating, not the body');
  assert.ok(small.reach > 0.9 && big.reach < 1.4);
  assert.ok(big.jumpReach > 3.3 && big.jumpReach < 4.3, 'jump reach ~10-13 ft: ' + big.jumpReach);
  // out-of-range bodies are clamped, not propagated
  const silly = derive({ attrs, body: { heightIn: 999, weightLb: -4, armIn: NaN } });
  assert.equal(silly.heightIn, 84);
  assert.equal(silly.mass, 150);
  assert.equal(silly.armIn, BODY_DEFAULTS.armIn);
});

test('every [derive] coaching-lab param changes derive() output in the documented direction', () => {
  const p = { attrs: makeAttrs('qb_pocket'), body: makeBody('qb_pocket') };
  const base = derive(p, defaultParams(), { fatigue: 0.5 });
  const expectations = {
    topSpeedScale: [['maxSpeed', +1]],
    accelScale: [['accel', +1]],
    accelCurveExp: [['accelCurveExp', +1]],
    decelScale: [['decel', +1]],
    turnScale: [['lateralAccel', +1]],
    routeBreakPenalty: [['plantTime', +1], ['routeBreakPenalty', +1]],
    reactionTimeScale: [['reactionTime', +1]],
    recognitionDelayScale: [['recognitionTime', +1], ['routeRecogTime', +1]],
    defCommErrorRate: [['commErrorProb', +1]],
    mentalErrorScale: [['falseStepProb', +1]],
    qbProcessingScale: [['readTime', +1]],
    throwAccuracyScale: [['accSigmaShort', -1], ['accSigmaMedium', -1], ['accSigmaDeep', -1]],
    pressureSensitivity: [['pressurePenalty', +1]],
    anticipationScale: [['anticipationLead', +1]],
    ballVelocityScale: [['throwVelMax', +1]],
    catchDifficulty: [['hands', -1], ['trafficCatch', -1], ['contestedCatch', -1]],
    tackleDifficulty: [['tackleSkill', -1], ['openFieldTackle', -1]],
    rushWinRateScale: [['powerRush', +1], ['finesseRush', +1], ['shedRate', +1]],
    blockStrengthScale: [['passBlockPower', +1], ['runBlockPower', +1], ['anchor', +1]],
    fatigueEffect: [['maxSpeed', -1], ['accel', -1], ['reactionTime', +1], ['fatigueRate', +1]],
    varianceScale: [['consistencySigma', +1]],
  };
  const flagged = PARAM_DEFS.filter((d) => d.doc.startsWith('[derive]')).map((d) => d.key).sort();
  assert.deepEqual(Object.keys(expectations).sort(), flagged, 'test table must match the params flagged [derive]');
  for (const key of flagged) {
    const def = PARAM_DEFS.find((d) => d.key === key);
    const hiVal = Math.min(def.max, def.default * 1.25);
    assert.ok(hiVal > def.default);
    const d = derive(p, resolveParams({ [key]: hiVal }), { fatigue: 0.5 });
    for (const [field, dir] of expectations[key]) {
      assert.ok((d[field] - base[field]) * dir > 0, `${key} should move ${field} ${dir > 0 ? 'up' : 'down'}`);
    }
  }
  // params not flagged [derive] must not affect derive (they belong to other modules)
  const others = {};
  for (const d of PARAM_DEFS) if (!d.doc.startsWith('[derive]')) others[d.key] = d.max;
  assert.deepEqual(numeric(derive(p, resolveParams(others), { fatigue: 0.5 })), numeric(base));
  // partial / unresolved params objects fall back to defaults per key
  assert.deepEqual(numeric(derive(p, {}, { fatigue: 0.5 })), numeric(base));
  assert.ok(derive(p, { topSpeedScale: 1.1 }).maxSpeed > derive(p).maxSpeed);
});

test('probabilities and skills stay bounded under extreme params', () => {
  const P = resolveParams({ defCommErrorRate: 5, mentalErrorScale: 5, catchDifficulty: 0.25, tackleDifficulty: 0.25 });
  for (const r of [0, 25, 50, 75, 99]) {
    const d = derive(flat(all(r)), P, { varianceMul: { skill: 1.15 } });
    for (const k of ['falseStepProb', 'commErrorProb', 'hands', 'trafficCatch', 'contestedCatch', 'tackleSkill', 'openFieldTackle',
      'manSkill', 'zoneSkill', 'pressSkill', 'ballSkill', 'pocketSense', 'mirrorSkill', 'pickupAwareness', 'pursuitAngleSkill', 'elusiveness', 'releaseVsPress']) {
      assert.ok(d[k] >= 0 && d[k] <= 1, `${k}=${d[k]} at rating ${r}`);
    }
    assert.ok(d.backpedalSpeedFrac > 0.4 && d.backpedalSpeedFrac < 0.75);
    assert.ok(d.recoveryBurst >= 1 && d.recoveryBurst <= 1.45);
  }
});
