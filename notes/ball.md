# Ball / catch notes for the integrator

Owner files: `src/sim/ball.js`, `src/sim/catch.js`, `tests/ball/*`. Nothing in the shared contract was changed; everything below
is additive or an honest deviation from the wording of `docs/SUBSYSTEMS.md` 7.7 / 7.8.

## Range check (the engine note's drag request) - no param change proposed
Measured with `ball.maxRange` at the current defaults (`airDrag` 0.002 1/yd, `gravity` 10.725 yd/s^2), release 2.1 yd high:

| thp | throwVelMax | carry to the turf | carry to catch height (1.4 yd) |
|---|---|---|---|
| 99 | 26.5 yd/s | 61.1 yd | 59.8 yd |
| 85 | 25.2 | - | 54.6 |
| 70 | 23.8 | - | 49.2 |
| 50 | 22.0 | 43.9 | 42.6 |
| 30 | 20.3 | - | 36.6 |

That meets "about 60+ / about 45". The limit is now the launch speed, not the drag (in a vacuum 26.5 yd/s carries 65.5 yd, 22 yd/s
45.1 yd; `airDrag` 0.0015 would only add ~1.4 yd / ~0.7 yd), so I left `gravity / airDrag / windEffect / tipReachScale` alone.
If longer arms are wanted the lever is core's `throwVelMax` anchor (99 -> ~27.5 yd/s gives ~65 yd), not the ball physics.

## Deviations from the SUBSYSTEMS wording
- **`throwBall` consumes 6 uniform draws per throw (3 Gaussians: yaw, pace, pitch), not 4.** Always exactly 6, thrown away or not.
- **Which accuracy rating applies** is chosen on `accDist = (air distance + depth past the line of scrimmage) / 2`, not on the air
  distance alone: a 5 yd hitch to the boundary travels ~21 yd but is rated mostly on `sac`; a screen is rated on half its air
  distance. (`throw_release.data.accDist`.) Core's `accuracySigmaAt` is unchanged.
- **A hit during the motion** multiplies sigma by `1.5 + 0.9 * pressurePenalty` (2.4 for tup 50, 1.7 for tup 99), so `tup` also
  decides how badly a hit ruins the throw; the ball also loses 28% of its pace.
- **`catch.resolve` draws once per attempt that needs a draw** (a body the ball simply hits draws nothing). A failed attempt no
  longer ends the play: a drop / breakup / tip leaves the ball `air` with a deflected velocity (`throw.tipped`, `tipTick`,
  `tippedByIdx`); the play ends when it lands (`ball.js` emits `incomplete` + `endPlay`) or somebody else catches it. A player
  gets one attempt per throw (`throw.tried`), so the man who tipped it cannot also catch it.
- **`catchProbability` has two call forms**: the positional one of 7.8 `(world, idx, bx, by, bz, bvx, bvy, bvz, out?)` and
  `(world, idx, { x, y, z, vx, vy, vz }, context?)`. Both are pure (no draw, no event). `context` / `out` may carry inputs
  (`timeAvailable`, `contestLevel`, `opponentSkill`, `tipped`) and receives the geometry back.
- **`tip` is emitted by `catch.js`** (it owns every touch), `incomplete` on the ground by `ball.js`.
- The wind is a simplified side force: `k * WIND_COUPLING(8) * |v| * wind` (a football shows far more area to a cross wind than
  nose-on). 10 yd/s (~20 mph) of cross wind moves a 30 yd throw a couple of yards; the passer leans into 35-90% of it by `awr`.

## Additive fields
- `world.ball`: `px, py, pz` (position before this tick's flight step: the segment catch.js tests), `windupTick` (first tick the
  holder was in `qb_windup`; public - defenders with their eyes on the passer get their hands up off it), `snapTick, snapTicks,
  snapX, snapY`.
- `world.ball.throw`: `intendedZ, yaw, apex, landX, landY, landT, errLat, errVert, errLong, missYd, sigma, flutter, throwaway,
  windupTick, tipTick, tippedByIdx, nearDist / nearX.. (closest pass to the intended man, for the miss text), seen[idx]` (tick each
  defender picked the ball up; `-1` = has not).
- `throwBall` spec extras: `clearance {dist, height}` (touch pass over an underneath defender), `recvVx, recvVy` (lead /
  back-shoulder placement), `hit` (passer hit during the motion).
- Exports beyond 7.7 / 7.8: `solveThrow`, `flightTime`, `maxRange`, `catchRadius(player, t)`, `reachTop(player, t)`,
  `canPlayBall`, `classifyThrowMiss`, `feetInBounds`, `interceptionPosFactor`.

## Things other owners may want to use / know
- **qbEval**: `solveThrow(..., { dist, height })` returns `clears` / `clearZ`, so "can I drop a touch pass over that linebacker"
  is a solver call rather than a heuristic. `throwBall` accepts the same `clearance`.
- **qbBrain**: keep the passer in state `qb_windup` for the whole motion. `ball.update` stamps `ball.windupTick` from it, and both
  batted balls at the line and receivers being ready for a quick throw key off that tick.
- **routeRunner**: receivers have no `brain.lookAt`. catch.js treats a receiver as "looking for the ball" when the passer is within
  130 degrees of his heading (hitch, hot, flat: ready as the ball comes out); a man running straight away needs his reaction time
  after the release. If routeRunner turns a receiver's head (`brain.lookAt = world.qb.idx` or `'ball'` at the break), catch.js
  already honours it through `perception.gazeAngle`.
- **coverageBrain**: a defender can only INTERCEPT a ball he has seen (`perception.gazeAngle` cone, his reaction time after the
  release). `brain.lookAt = 'ball'` when he turns his head is what lets a trail corner make the play; with his back turned he gets
  a late rake at the hands (weaker breakup, no interception).
- Real-play interception / completion rates swing mostly with the quarterback's decisions; the catch point itself is calibrated on
  synthetic worlds (`tests/ball/catch.test.js`): clean ball 97% at cth 90 / 81% at cth 40; a defender's hands on the same ball
  roughly halves it (ctc v bsk moves it +-15 points); an undercutting safety with bsk 85 holds ~55% of the balls he reaches.
