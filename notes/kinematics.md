# Kinematics / perception notes for the integrator

## Proposal: re-anchor `accel` in core
`src/core/attributes.js` anchors `accel` at [5.0, 7.5, 11.5] yd/s², which with `a(v) = accel·(1 − (v/vmax)²)` gives forties of
4.41 s (99/99) and 5.45 s (50/50). The kinematics task requires ~4.25–4.35 s and ~5.0–5.2 s. No single multiplier fixes both, so
`kinematics.js` maps `d.accel` through `driveAccel = 18·(d.accel/18)^0.5` (99 → 14.4, 50 → 11.6, 0 → 9.5).
Cleaner long-term: anchor core `accel` at about [9.5, 11.6, 14.4] and delete `DRIVE_REF/DRIVE_EXP` from kinematics. Side effect
of the current mapping: the `accelScale` param and fatigue act on acceleration with a square-root effect.
Until then, `d.accelAtSpeed(v)` under-states what the integrator does; use `accelAtSpeed(player, v)` / `timeToReach` from kinematics.

## Additive, optional fields (no existing shape changed)
- `player.intent.arrive` (boolean): stop ON the target. Written by `setIntent`'s 8th argument / `arriveIntent`.
- `player.intent.accelMul` (1..1.5): forward-acceleration burst, intended for `d.recoveryBurst` when a defender breaks or recovers.
  Not written by `setIntent` (which leaves it alone); set and clear it directly.
- `player.brain.lookAt` (`'ball'` | player id | player idx | `{x, y}`) and `player.brain.fovHalfAngle` (rad) drive `canSee`.

## Things other modules need to know
- A plain intent runs through its target and will loop back if the target never moves. Brains that park a player on a spot
  (zone landmarks, QB set point, blockers) should use `arriveIntent`.
- `kinematics.integrate` decrements `player.stun` by DT each tick. Nobody else should.
- `pushPlayer` caps each call at 0.3 yd. `world.hist` must be created by `perception.init(world)` after players are placed
  (it is created lazily otherwise) and `perception.record(world)` must run once at the start of every step.
- `observe(..., extraDelayTicks)` takes TICKS, not seconds (`secondsToTicks` from core/constants converts).
