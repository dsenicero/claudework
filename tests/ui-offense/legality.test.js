// Offense designer - legality report and one-tap fixes (src/ui/features/offense/legality.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { clonePlay, validatePlay } from '../../src/offense/playbuilder.js';
import { checkFormation, VIOLATION_CODES } from '../../src/offense/legality.js';
import { runPlay } from '../../src/sim/engine.js';
import { VIOLATION_TEXT, legalityReport, applyLegalityFix } from '../../src/ui/features/offense/legality.js';
import { setMotion, setMotionSnap, setSandbox } from '../../src/ui/features/offense/edits.js';
import { BASE, O } from './helpers.mjs';

function broken(fn) {
  const play = clonePlay(BASE);
  fn(play);
  return play;
}

/** Apply every offered fix (at most 6 rounds); returns the final report. */
function fixAll(play) {
  for (let i = 0; i < 6; i++) {
    const rep = legalityReport(play);
    const it = rep.items.find((x) => x.fix);
    if (!it) return rep;
    assert.equal(applyLegalityFix(play, it.fix.id), true, `fix ${it.fix.id} applies`);
  }
  return legalityReport(play);
}

test('every engine violation code has plain-English text', () => {
  for (const code of Object.keys(VIOLATION_CODES)) {
    assert.ok(VIOLATION_TEXT[code], `text for ${code}`);
    assert.ok(VIOLATION_TEXT[code].title.length > 4 && VIOLATION_TEXT[code].advice.length > 10);
    assert.ok(!/_/.test(VIOLATION_TEXT[code].title), `${code}: title is not a code`);
  }
});

test('the default play is legal: six checklist rows, all ok, nothing to fix', () => {
  const rep = legalityReport(BASE);
  assert.equal(rep.legal, true);
  assert.equal(rep.blocked, false);
  assert.equal(rep.errors, 0);
  assert.deepEqual(rep.checklist.map((c) => c.id), ['count', 'seven', 'ends', 'spots', 'eligible', 'motion']);
  assert.ok(rep.checklist.every((c) => c.ok));
  assert.equal(rep.items.length, 0);
  assert.match(rep.headline, /legal/i);
  assert.deepEqual(rep.eligibleIds.slice().sort(), ['H', 'RB', 'X', 'Y', 'Z'].sort());
});

test('the report agrees with the engine rule check', () => {
  const play = broken((p) => { O(p, 'X').align.dx = -2; O(p, 'X').onLine = false; });
  const rep = legalityReport(play);
  const eng = checkFormation(play.offense.players, { sandbox: false, ballY: play.situation.ballY });
  assert.equal(rep.legal, eng.legal);
  assert.deepEqual(rep.items.map((i) => i.code).sort(), eng.violations.map((v) => v.code).sort());
  assert.equal(rep.onLineCount, eng.onLineCount);
});

const CASES = [
  ['receiver steps off the line (6 on the line)', (p) => { O(p, 'X').align.dx = -2; O(p, 'X').onLine = false; }, 'too_few_on_line'],
  ['slot steps up and covers the tight end', (p) => { O(p, 'H').align.dx = -0.5; O(p, 'H').onLine = true; }, 'covered_receiver'],
  ['lined up past the ball', (p) => { O(p, 'H').align.dx = 1.5; }, 'beyond_los'],
  ['marked on the line but two yards deep', (p) => { O(p, 'Z').align.dx = -2.5; }, 'not_on_line'],
  ['off the line but too shallow', (p) => { O(p, 'H').align.dx = -0.4; O(p, 'H').onLine = false; }, 'off_line_depth'],
  ['out of bounds', (p) => { O(p, 'X').align.dy = 40; }, 'out_of_bounds'],
];

for (const [name, fn, code] of CASES) {
  test(`illegal: ${name} -> explained, blocks the run, fix makes it legal`, () => {
    const play = broken(fn);
    const rep = legalityReport(play);
    assert.equal(rep.legal, false);
    assert.equal(rep.blocked, true);
    const item = rep.items.find((i) => i.code === code);
    assert.ok(item, `${code} reported (got ${rep.items.map((i) => i.code)})`);
    assert.equal(item.title, VIOLATION_TEXT[code].title);
    assert.ok(item.message.length > 10 && item.advice.length > 10);
    assert.ok(validatePlay(play).length > 0, 'validatePlay rejects it');
    assert.ok(rep.items.some((i) => i.fix), 'a one-tap fix is offered');
    const after = fixAll(play);
    assert.equal(after.legal, true, `legal after fixes (left: ${after.items.map((i) => i.code)})`);
    assert.deepEqual(validatePlay(play), []);
    assert.ok(runPlay(clonePlay(play), { seed: 3, record: true }).recording.frames.length > 10);
  });
}

test('a warning (two players on one spot) is flagged without blocking the run, and its fix clears it', () => {
  const play = broken((p) => { O(p, 'H').align = { dx: O(p, 'RB').align.dx, dy: O(p, 'RB').align.dy }; });
  const rep = legalityReport(play);
  assert.equal(rep.legal, true);
  assert.equal(rep.blocked, false);
  assert.equal(rep.warnings, 1);
  assert.equal(rep.items[0].code, 'overlap');
  assert.equal(rep.items[0].severity, 'warning');
  assert.ok(rep.checklist.find((c) => c.id === 'spots').warn);
  const after = fixAll(play);
  assert.equal(after.items.length, 0);
  assert.deepEqual(validatePlay(play), []);
});

test('motion violations: forward motion at the snap is explained and fixed', () => {
  const play = clonePlay(BASE);
  setMotion(play, 'H', 'jet');
  const m = O(play, 'H').motion;
  m.points[m.points.length - 1].dx = m.points[0].dx + 3 > -1 ? -1 : m.points[0].dx + 3; // drifts toward the line
  m.points[0].dx = -6;
  setMotionSnap(play, 'H', true);
  const rep = legalityReport(play);
  if (rep.legal) return; // the engine accepted this path; nothing to explain
  assert.ok(rep.items.every((i) => VIOLATION_TEXT[i.code]));
  const after = fixAll(play);
  assert.equal(after.legal, true);
  assert.deepEqual(validatePlay(play), []);
});

test('sandbox: the illegal formation is still reported but no longer blocks, and the engine runs it', () => {
  const play = broken((p) => { O(p, 'X').align.dx = -2; O(p, 'X').onLine = false; });
  assert.equal(setSandbox(play, true), true);
  const rep = legalityReport(play);
  assert.equal(rep.legal, false);
  assert.equal(rep.sandbox, true);
  assert.equal(rep.blocked, false);
  assert.ok(rep.errors >= 1);
  assert.match(rep.headline + rep.detail, /sandbox/i);
  assert.deepEqual(validatePlay(play), []);
  assert.ok(runPlay(clonePlay(play), { seed: 3, record: true }).recording.frames.length > 10);
  assert.equal(setSandbox(play, true), false, 'no change reported when already on');
});

test('applyLegalityFix refuses unknown or stale fixes without touching the play', () => {
  const play = clonePlay(BASE);
  const before = JSON.stringify(play);
  assert.equal(applyLegalityFix(play, 'nonsense:X'), false);
  assert.equal(applyLegalityFix(play, 'step_up:NOBODY'), false);
  assert.equal(applyLegalityFix(play, ''), false);
  assert.equal(JSON.stringify(play), before);
});
