import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DT, TICK_HZ, MAX_PLAY_SECONDS, MAX_TICKS, FIELD, SIDES, PLAYER_COUNT, OFFENSE_COUNT, DEFENSE_COUNT,
  sideSign, otherSide, sideOf, sidelineY, hashY, numbersY, ballSpotY, inBounds, inBoundsY, endZoneAt, inEndZone,
  distToSideline, nearestSideline, yardsToGoal, yardLine, yardLineLabel, clampToFieldX, clampToFieldY,
  toFieldX, toFieldY, secondsToTicks, ticksToSeconds,
} from '../../src/core/constants.js';

test('timing constants', () => {
  assert.equal(TICK_HZ, 60);
  assert.equal(DT, 1 / 60);
  assert.equal(MAX_PLAY_SECONDS, 15);
  assert.equal(MAX_TICKS, 900);
  assert.equal(secondsToTicks(1.5), 90);
  assert.equal(ticksToSeconds(90), 1.5);
  assert.equal(PLAYER_COUNT, OFFENSE_COUNT + DEFENSE_COUNT);
});

test('field geometry matches the contract', () => {
  assert.equal(FIELD.LENGTH, 120);
  assert.ok(Math.abs(FIELD.WIDTH - 53.3333) < 1e-4);
  assert.equal(FIELD.GOAL_NEAR, 10);
  assert.equal(FIELD.GOAL_FAR, 110);
  assert.equal(FIELD.HASH_R, 23.583);
  assert.equal(FIELD.HASH_L, 29.75);
  assert.ok(Math.abs(FIELD.HASH_L - FIELD.HASH_R - 18.5 / 3) < 1e-3, 'hashes 18 ft 6 in apart');
  assert.ok(Math.abs((FIELD.HASH_L + FIELD.HASH_R) / 2 - FIELD.CENTER_Y) < 1e-3, 'hashes centred');
  assert.equal(FIELD.NUMBERS_R, 12);
  assert.ok(Math.abs(FIELD.NUMBERS_L - (FIELD.WIDTH - 12)) < 1e-12);
  assert.ok(Object.isFrozen(FIELD));
});

test('side helpers: L = +y, R = -y from the offense perspective', () => {
  assert.deepEqual(SIDES, ['L', 'R']);
  assert.equal(sideSign('L'), 1);
  assert.equal(sideSign('R'), -1);
  assert.equal(otherSide('L'), 'R');
  assert.equal(otherSide('R'), 'L');
  assert.equal(sideOf(40), 'L');
  assert.equal(sideOf(10), 'R');
  assert.equal(sideOf(25, 23.583), 'L');
  assert.equal(sideOf(20, 23.583), 'R');
  assert.equal(sidelineY('R'), 0);
  assert.equal(sidelineY('L'), FIELD.WIDTH);
  assert.equal(hashY('L'), 29.75);
  assert.equal(hashY('R'), 23.583);
  assert.equal(numbersY('R'), 12);
  assert.equal(ballSpotY('L'), 29.75);
  assert.equal(ballSpotY('right'), 23.583);
  assert.equal(ballSpotY('M'), FIELD.CENTER_Y);
  assert.equal(ballSpotY(26), 26);
  assert.equal(ballSpotY(5), 23.583, 'numeric spots are clamped between the hashes');
  assert.equal(nearestSideline(40), 'L');
  assert.equal(nearestSideline(4), 'R');
});

test('bounds and end zones', () => {
  assert.equal(inBounds(60, 26), true);
  assert.equal(inBounds(5, 26), true, 'end zone is in bounds');
  assert.equal(inBounds(60, 0), false, 'sideline is out');
  assert.equal(inBounds(60, FIELD.WIDTH), false);
  assert.equal(inBounds(60, -0.01), false);
  assert.equal(inBounds(0, 26), false, 'end line is out');
  assert.equal(inBounds(120.1, 26), false);
  assert.equal(inBoundsY(1), true);
  assert.equal(inBoundsY(54), false);
  assert.equal(endZoneAt(110), 'far');
  assert.equal(endZoneAt(115), 'far');
  assert.equal(endZoneAt(109.99), null);
  assert.equal(endZoneAt(10), 'near');
  assert.equal(endZoneAt(10.01), null);
  assert.equal(endZoneAt(121), null);
  assert.equal(inEndZone(112, 20), true);
  assert.equal(inEndZone(112, 20, 'far'), true);
  assert.equal(inEndZone(112, 20, 'near'), false);
  assert.equal(inEndZone(4, 20, 'near'), true);
  assert.equal(inEndZone(60, 20), false);
  assert.equal(inEndZone(112, -1), false, 'out of bounds is not in the end zone');
  assert.equal(inEndZone(112), true, 'y optional');
  assert.equal(distToSideline(3), 3);
  assert.ok(Math.abs(distToSideline(50) - (FIELD.WIDTH - 50)) < 1e-12);
  assert.ok(distToSideline(-1) < 0);
});

test('yard lines and frame conversion', () => {
  assert.equal(yardsToGoal(35), 75);
  assert.equal(yardsToGoal(112), 0);
  assert.equal(yardLine(35), 25);
  assert.equal(yardLine(60), 50);
  assert.equal(yardLine(90), 20);
  assert.equal(yardLine(3), 0);
  assert.equal(yardLineLabel(35), 'OWN 25');
  assert.equal(yardLineLabel(90), 'OPP 20');
  assert.equal(yardLineLabel(60), '50');
  assert.equal(clampToFieldX(130), 120);
  assert.equal(clampToFieldX(-4, 1), 1);
  assert.equal(clampToFieldY(60, 0.5), FIELD.WIDTH - 0.5);
  assert.equal(toFieldX(-5, 35), 30);
  assert.equal(toFieldY(3, 26), 29);
});
