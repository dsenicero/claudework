// Starter playbook, the whiteboard diagram and the play card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlay, defaultPlay, clonePlay, buildPlay } from '../../src/offense/playbuilder.js';
import { CONCEPT_IDS, getConcept } from '../../src/offense/concepts.js';
import { STARTER_PLAYS, STARTER_DEMO_ID, buildStarterPlay, starterBlurb } from '../../src/ui/features/playbook/starter.js';
import { diagramModel, diagramProjection, drawDiagram } from '../../src/ui/features/playbook/diagram.js';
import { cardInfo, drawPlayCard, CARD_WIDTH, CARD_HEIGHT } from '../../src/ui/features/playbook/card.js';
import { simulate } from './helpers.js';

const plain = (v) => JSON.parse(JSON.stringify(v));

/** A CanvasRenderingContext2D stand-in that records what was drawn. */
function fakeCtx() {
  const calls = [];
  const texts = [];
  const target = { calls, texts, measureText: (t) => ({ width: String(t).length * 11 }) };
  return new Proxy(target, {
    get(obj, key) {
      if (key in obj) return obj[key];
      return (...args) => {
        calls.push(String(key));
        if (key === 'fillText') texts.push(String(args[0]));
        for (const a of args) if (typeof a === 'number') assert.ok(Number.isFinite(a), `${String(key)} got a non-finite number`);
      };
    },
    set(obj, key, value) {
      obj[key] = value;
      return true;
    },
  });
}

test('the starter playbook is the demo plus exactly one play for each of the 16 concepts', () => {
  assert.equal(CONCEPT_IDS.length, 16);
  assert.equal(STARTER_PLAYS.length, 17);
  assert.equal(STARTER_PLAYS[0].id, STARTER_DEMO_ID);
  assert.deepEqual(STARTER_PLAYS.slice(1).map((s) => s.conceptId).sort(), CONCEPT_IDS.slice().sort());
  assert.equal(new Set(STARTER_PLAYS.map((s) => s.id)).size, 17);
  assert.deepEqual(plain(buildStarterPlay(STARTER_DEMO_ID)), plain(defaultPlay()), 'the first one IS the demo play');
  const demo = buildStarterPlay(STARTER_DEMO_ID);
  assert.deepEqual([demo.offense.personnel, demo.offense.formationId, demo.offense.conceptId, demo.defense.personnel, demo.defense.coverageId], ['11', 'gun_trips_r', 'dagger', 'nickel', 'cover3']);
  assert.equal(buildStarterPlay('starter-nope'), null);
});

test('every starter play is exactly buildPlay(spec): valid, named, and it simulates (deterministically)', () => {
  const names = new Set();
  for (const s of STARTER_PLAYS) {
    const play = buildStarterPlay(s.id);
    assert.deepEqual(validatePlay(play), [], s.id);
    assert.equal(play.offense.conceptId, s.conceptId);
    assert.ok(play.name && !names.has(play.name), `unique name: ${play.name}`);
    names.add(play.name);
    assert.ok(starterBlurb(s.id).length > 20, `${s.id} has a description`);
    if (!s.demo) {
      const again = buildPlay({ ...s.spec, defense: { ...s.spec.defense } });
      again.name = play.name;
      assert.deepEqual(plain(play), plain(again), `${s.id} is nothing but buildPlay(spec)`);
      assert.ok(play.name.indexOf(getConcept(s.conceptId).name) >= 0, play.name);
    }
    const a = simulate(play, play.seed);
    const b = simulate(play, play.seed);
    assert.equal(a.result, b.result, s.id);
    assert.equal(a.frames, b.frames, s.id);
    const r = JSON.parse(a.result);
    assert.equal(typeof r.outcome, 'string');
  }
  assert.equal(buildStarterPlay('starter-mesh'), buildStarterPlay('starter-mesh'), 'built once per session');
});

test('diagram model: 11 + 11 markers at their line-up spots, routes for the players who run one', () => {
  const play = defaultPlay();
  const m = diagramModel(play);
  assert.equal(m.offense.length, 11);
  assert.equal(m.defense.length, 11);
  assert.equal(m.losX, play.situation.losX);
  assert.equal(m.firstDownX, play.situation.losX + play.situation.distance);
  for (const o of m.offense) {
    const p = play.offense.players.find((q) => q.id === o.id);
    assert.equal(o.x, play.situation.losX + p.align.dx);
    assert.equal(o.y, play.situation.ballY + p.align.dy);
    const runs = (p.role === 'route' || p.role === 'check_release') && p.route && p.route.points.length > 0;
    assert.equal(o.route !== null, !!runs, o.id);
    if (o.route) {
      assert.equal(o.route.length, p.route.points.length + 1);
      assert.deepEqual(o.route[0], { x: o.x, y: o.y });
      const last = p.route.points[p.route.points.length - 1];
      assert.deepEqual(o.route[o.route.length - 1], { x: o.x + last.dx, y: o.y + last.dy });
    }
  }
  assert.equal(m.offense.filter((o) => o.center).length, 1);
  // Everything that is drawn is inside the window.
  const inside = (x, y) => x >= m.bounds.x0 && x <= m.bounds.x1 && y >= m.bounds.y0 && y <= m.bounds.y1;
  for (const o of m.offense) {
    assert.ok(inside(o.x, o.y), o.id);
    if (o.route) for (const q of o.route) assert.ok(inside(q.x, q.y), `${o.id} route`);
  }
  for (const d of m.defense) assert.ok(inside(d.x, d.y), d.id);
  // The model follows the play: a moved player and a motion path show up.
  const edited = clonePlay(play);
  const x = edited.offense.players.find((p) => p.id === 'X');
  x.align.dy -= 3;
  x.motion = { points: [{ dx: 0, dy: -4 }] };
  const m2 = diagramModel(edited);
  const mx = m2.offense.find((o) => o.id === 'X');
  assert.equal(mx.y, m.offense.find((o) => o.id === 'X').y - 3);
  assert.equal(mx.motion.length, 2);
  assert.deepEqual(mx.route[0], mx.motion[1], 'the route starts where the motion ends');
  assert.doesNotThrow(() => diagramModel({}));
  assert.doesNotThrow(() => diagramModel(null));
});

test('projection: uniform scale, offense attacks up the picture, everything fits', () => {
  const m = diagramModel(defaultPlay());
  for (const [w, h] of [[76, 60], [400, 300], [1080, 1080], [300, 900]]) {
    const proj = diagramProjection(m, w, h, 4);
    const qb = m.offense.find((o) => o.pos === 'QB');
    const deep = m.defense.reduce((a, b) => (b.x > a.x ? b : a));
    assert.ok(proj.px(deep.x, deep.y).y < proj.px(qb.x, qb.y).y, 'downfield is up');
    const left = proj.px(m.losX, m.ballY + 5);
    const right = proj.px(m.losX, m.ballY - 5);
    assert.ok(left.x < right.x, 'field +y (the offense\'s left) is on the left of the picture');
    assert.ok(Math.abs((right.x - left.x) - 10 * proj.scale) < 1e-6, 'uniform scale');
    for (const p of m.offense.concat(m.defense)) {
      const q = proj.px(p.x, p.y);
      assert.ok(q.x >= 0 && q.x <= w && q.y >= 0 && q.y <= h, `${p.id} inside ${w}x${h}`);
    }
  }
});

test('drawDiagram and drawPlayCard paint with finite numbers and print only facts of the play', () => {
  for (const s of STARTER_PLAYS) {
    const play = buildStarterPlay(s.id);
    const ctx = fakeCtx();
    drawDiagram(ctx, diagramModel(play), { x: 0, y: 0, w: 152, h: 120 }, { pad: 4, labels: false });
    assert.ok(ctx.calls.filter((c) => c === 'arc').length >= 10, `${s.id}: offense markers drawn`);
    assert.equal(ctx.texts.length, 0, 'no labels on a thumbnail');
    const card = fakeCtx();
    const info = drawPlayCard(card, play, CARD_WIDTH, CARD_HEIGHT, null);
    assert.ok(card.texts.some((t) => t.indexOf(play.name.slice(0, 12)) === 0), `${s.id}: title printed`);
    assert.ok(card.texts.indexOf('GRIDIRON LAB') >= 0);
    assert.ok(!card.texts.some((t) => /LAST RUN/.test(t)), 'no result line unless one is passed in');
    assert.equal(info.reads.length, play.offense.qb.progression.length);
  }
  const withResult = fakeCtx();
  drawPlayCard(withResult, defaultPlay(), CARD_WIDTH, CARD_HEIGHT, { resultLine: 'Complete to Z +17 (simulated, seed 12345)' });
  assert.ok(withResult.texts.indexOf('LAST RUN') >= 0);
  assert.ok(withResult.texts.some((t) => /seed 12345/.test(t)));
});

test('card text: title, formation, concept, coverage, situation and read order come from the PlayConfig', () => {
  const play = defaultPlay();
  const info = cardInfo(play);
  assert.equal(info.title, 'Trips Right Dagger vs Nickel Cover 3');
  assert.match(info.offense, /^11 personnel \u00b7 Shotgun Trips Right \u00b7 Dagger$/);
  assert.match(info.defense, /^vs Nickel.*\u00b7 Cover 3 \u00b7 over front$/);
  assert.match(info.situation, /^1st & 10 at .* \u00b7 middle of the field$/);
  assert.equal(info.seed, 'Seed 12345');
  assert.match(info.protection, /^Protection: half slide left$/);
  assert.equal(info.reads.length, 5);
  assert.match(info.reads[0], /^1\. Y .*\(alert\)$/);
  assert.match(info.reads[4], /^5\. RB .*\(checkdown\)$/);
  assert.ok(info.routes.length >= 4);
  const other = cardInfo(defaultPlay({ defense: { coverageId: 'tampa2' }, situation: { down: 3, distance: 6, ballY: 'L' } }));
  assert.match(other.defense, /Tampa 2/);
  assert.match(other.situation, /^3rd & 6 at .* \u00b7 left hash$/);
});
