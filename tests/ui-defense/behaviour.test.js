// Defensive coordinator editor - integrity proof: every custom job the editor can write is CONSUMED BY THE ENGINE.
// Each case edits the play the way the store does, simulates it with the real engine and compares the recorded
// MOTION (recording.frames) with the unedited play, seed by seed. The four cases the brief names (man
// reassignment, zone change, cushion change, added blitzer) also assert WHAT changed on the field, and that the
// edit survives a save / load through normalizePlay with identical behaviour.

import test from 'node:test';
import assert from 'node:assert/strict';
import { SEEDS, edit, frozenDefault, recordingOf, seedsThatDiffer, roundTrip, defender, trackAt } from './helpers.js';
import { movePlayer } from '../../src/ui/editor/edits.js';
import { validateAssignment } from '../../src/defense/coverages.js';
import {
  setJob, setZone, adjustZone, patchAssignment, setSimPressure, addBlitzer, dropRusher, setZoneParam, setMatchParam,
} from '../../src/ui/features/defense/model.js';

const base = frozenDefault(); // 11 personnel Trips Right Dagger vs Nickel Cover 3
const cover1 = frozenDefault({ defense: { coverageId: 'cover1' } });
const quarters = frozenDefault({ defense: { coverageId: 'quarters_match' } });

function assertPersists(play, id) {
  const loaded = roundTrip(play);
  assert.deepEqual(loaded.defense.overrides, play.defense.overrides, 'overrides survive JSON + normalizePlay');
  if (id) assert.deepEqual(defender(loaded, id).assignment, defender(play, id).assignment, `${id} still has his custom job after a reload`);
  for (const s of SEEDS) assert.equal(recordingOf(loaded, s), recordingOf(play, s), `reloaded play simulates identically (seed ${s})`);
}

test('man reassignment: the nickel put on X lines up over him, runs with him, and every seed plays out differently', () => {
  const e = edit(base, (d) => setJob(d, 'NB', 'man', { targetId: 'X' }));
  assert.equal(e.ok, true);
  const a = e.play.defense.overrides.NB;
  assert.equal(validateAssignment(a), null);
  assert.equal(a.type, 'man');
  assert.equal(a.targetId, 'X');
  assert.equal(seedsThatDiffer(base, e.play), SEEDS.length);
  for (const s of SEEDS) {
    const before = trackAt(base, s, 'NB', 1.5);
    const after = trackAt(e.play, s, 'NB', 1.5);
    const x = trackAt(e.play, s, 'X', 1.5);
    assert.ok(before.y < before.ballY, `seed ${s}: in Cover 3 the nickel stays on the right (y ${before.y})`);
    assert.ok(after.y > after.ballY + 8, `seed ${s}: in man on X he is on the left (y ${after.y})`);
    assert.ok(Math.hypot(after.x - x.x, after.y - x.y) < 9, `seed ${s}: he is with his man 1.5 s in`);
  }
  assertPersists(e.play, 'NB');
});

test('zone change: the MIKE moved from the hook to the Tampa deep middle drops much deeper', () => {
  const e = edit(base, (d) => setZone(d, 'MIKE', 'tampa_middle'));
  assert.equal(e.ok, true);
  assert.equal(e.play.defense.overrides.MIKE.zone, 'tampa_middle');
  assert.equal(validateAssignment(e.play.defense.overrides.MIKE), null);
  assert.equal(seedsThatDiffer(base, e.play), SEEDS.length);
  for (const s of SEEDS) {
    const before = trackAt(base, s, 'MIKE', 2.0);
    const after = trackAt(e.play, s, 'MIKE', 2.0);
    assert.ok(after.x > before.x + 3, `seed ${s}: ${after.x} should be 3+ yd deeper than ${before.x}`);
  }
  assertPersists(e.play, 'MIKE');
});

test('cushion change: a corner in man lines up at his cushion and the play differs', () => {
  const tight = edit(cover1, (d) => patchAssignment(d, 'CB1', { cushion: 3 }));
  const soft = edit(cover1, (d) => patchAssignment(d, 'CB1', { cushion: 12 }));
  assert.equal(tight.play.defense.overrides.CB1.cushion, 3);
  assert.equal(soft.play.defense.overrides.CB1.cushion, 12);
  assert.equal(seedsThatDiffer(tight.play, soft.play), SEEDS.length);
  assert.equal(seedsThatDiffer(cover1, tight.play), SEEDS.length);
  for (const s of SEEDS) {
    const a = trackAt(tight.play, s, 'CB1', 0);
    const b = trackAt(soft.play, s, 'CB1', 0);
    assert.ok(Math.abs(a.x - (a.losX + 3)) < 0.05, `seed ${s}: 3 yd cushion at the snap (${a.x - a.losX})`);
    assert.ok(Math.abs(b.x - (b.losX + 12)) < 0.05, `seed ${s}: 12 yd cushion at the snap (${b.x - b.losX})`);
    // ... and it is still different after the snap: the tight corner is far closer to the receiver's depth
    const a2 = trackAt(tight.play, s, 'CB1', 1.2);
    const b2 = trackAt(soft.play, s, 'CB1', 1.2);
    assert.ok(b2.x > a2.x + 3, `seed ${s}: 1.2 s in the soft corner is still deeper (${b2.x} vs ${a2.x})`);
  }
  assertPersists(tight.play, 'CB1');
});

test('added blitzer: the nickel sent through the builder crosses the line instead of dropping', () => {
  const e = edit(base, (d) => addBlitzer(d, 'NB'));
  assert.equal(e.ok, true);
  const a = e.play.defense.overrides.NB;
  assert.equal(a.type, 'blitz');
  assert.equal(validateAssignment(a), null);
  assert.equal(seedsThatDiffer(base, e.play), SEEDS.length);
  for (const s of SEEDS) {
    const before = trackAt(base, s, 'NB', 1.2);
    const after = trackAt(e.play, s, 'NB', 1.2);
    assert.ok(before.x > before.losX + 3, `seed ${s}: the zone nickel has dropped (${before.x - before.losX} yd)`);
    assert.ok(after.x < after.losX + 1, `seed ${s}: the blitzing nickel is at or behind the line (${after.x - after.losX} yd)`);
  }
  assertPersists(e.play, 'NB');
});

test('every other control of the editor changes the simulated motion', () => {
  const blitz = edit(base, (d) => addBlitzer(d, 'NB')).play;
  const spy = edit(base, (d) => setJob(d, 'WILL', 'spy')).play;
  const dbl = edit(base, (d) => setJob(d, 'SS', 'double', { targetId: 'Z' })).play;
  const robber = edit(base, (d) => setZone(d, 'MIKE', 'robber')).play;
  const cases = [
    ['spy job', base, (d) => setJob(d, 'WILL', 'spy')],
    ['spy depth', spy, (d) => patchAssignment(d, 'WILL', { depth: 10 })],
    ['double-team job', base, (d) => setJob(d, 'SS', 'double', { targetId: 'Z' })],
    ['double-team side', dbl, (d) => patchAssignment(d, 'SS', { role: 'under' })],
    ['zone landmark depth', robber, (d) => adjustZone(d, 'MIKE', { landmarkDx: 16 })],
    ['zone landmark side', robber, (d) => adjustZone(d, 'MIKE', { landmarkDy: 9 })],
    ['zone width', base, (d) => adjustZone(d, 'NB', { width: 26 })],
    ['custom area', base, (d) => setZone(d, 'WILL', 'custom')],
    ['man technique press', cover1, (d) => patchAssignment(d, 'CB1', { technique: 'press' })],
    ['man technique trail', cover1, (d) => patchAssignment(d, 'CB1', { technique: 'trail' })],
    ['man leverage', cover1, (d) => patchAssignment(d, 'CB1', { leverage: 'inside' })],
    ['rush lane', blitz, (d) => patchAssignment(d, 'NB', { lane: 'A_R' })],
    ['rush delay', blitz, (d) => patchAssignment(d, 'NB', { delay: 0.8 })],
    ['simulated pressure', blitz, (d) => setSimPressure(d, 'NB', true)],
    ['dropped lineman', base, (d) => dropRusher(d, 'LE')],
    ['quarters corner MEG', quarters, (d) => patchAssignment(d, 'CB2', { technique: 'MEG' })],
    ['match carry depth', quarters, (d) => setMatchParam(d, 'carryDepth', 14)],
    ['match call delay', quarters, (d) => setMatchParam(d, 'commDelay', 1.5)],
    ['match corners MEG (whole defense)', quarters, (d) => setMatchParam(d, 'cornerTechnique', 'MEG')],
    ['zone drop depth (whole defense)', base, (d) => setZoneParam(d, 'hook', 'depth', 14)],
    ['disguise', base, (d) => { d.defense.disguiseId = 'cover2_shell'; return true; }],
    ['press level', cover1, (d) => { d.defense.pressLevel = 0.5; return true; }],
    ['hand-placed defender', base, (d) => !!movePlayer(d, 'FS', 18, 6)],
  ];
  for (const [name, from, fn] of cases) {
    const e = edit(from, fn);
    assert.equal(e.ok, true, `${name}: the edit was accepted`);
    assert.ok(seedsThatDiffer(from, e.play) >= 1, `${name}: no seed played out differently - the control would be cosmetic`);
    const loaded = roundTrip(e.play);
    assert.deepEqual(loaded.defense.overrides, e.play.defense.overrides, `${name}: overrides survive a reload`);
    assert.equal(recordingOf(loaded, SEEDS[0]), recordingOf(e.play, SEEDS[0]), `${name}: reloaded play simulates identically`);
  }
});

test('a called pass-rush move changes the rep for at least one seed in six', () => {
  const seeds = SEEDS.concat([5, 901, 4242]);
  for (const move of ['power', 'finesse']) {
    const e = edit(base, (d) => patchAssignment(d, 'RE', { move }));
    assert.equal(e.play.defense.overrides.RE.move, move);
    assert.ok(seedsThatDiffer(base, e.play, seeds) >= 1, `${move} move never changed a rep`);
  }
});

test('edited plays stay deterministic: same play + seed -> identical recording', () => {
  const e = edit(base, (d) => setJob(d, 'NB', 'man', { targetId: 'X' }) && addBlitzer(d, 'MIKE') && dropRusher(d, 'LE'));
  assert.equal(e.ok, true);
  for (const s of SEEDS) assert.equal(recordingOf(e.play, s), recordingOf(e.play, s));
});
