# Route runner - notes for the integrator

Contract-compatible with `docs/SUBSYSTEMS.md` 7.1; everything below is an addition or an open point.

## Protocol points
1. **Check-and-release hand-off.** `linePlay` imports `routeRunner` (not the other way round), so the route runner cannot
   call `linePlay.hasBlockingDuty`. It reads the flag linePlay already keeps on the player instead: `player.brain.lp.duty === true`
   vetoes the release. The back leaves only when ALL hold: the check time (`max(route.releaseDelay, CHECK_RELEASE_MIN_SEC)`) is
   over, he is not `engagedWith` anyone, the ball is still held, `brain.lp.duty` is not set, and his own perception scan
   (`protectionThreat`) shows no free rusher closing on the quarterback. `isReleased(player)` then turns true and linePlay
   lets go of him. `routeRunner.update` runs before `linePlay.updateBlockers`, so the flag it sees is one tick old.
2. **Option-route decision event.** The contract has no dedicated type, so it is a `recognition` event with
   `data.kind = 'option_route'` (`option, choice, read, wrong, prob, roll, lever, cushion, man, delay`).
3. **`route_break` data** is a superset of the contract: `{ leg, angle (rad), angleDeg, speedIn, speedOut, cut, depth,
   depthClass, retention, plant, startTick }`. A sharp cut logs it when the plant is over (so `speedOut` is real).

## Exports beyond 7.1 (all OFFENSE-PRIVATE: the defense must never call them)
`projectRoutePosition(world, idx, seconds, out, altIdx?)` (= `expectedPosition`), `timeToBreak`, `nextBreakInfo`,
`expectedRouteDuration(player, route, losX?, detail?)`, `routeBreaks`, `readOption(world, observerIdx, receiverIdx, out, extraDelayTicks)`,
`expectedOption(world, receiverIdx, out)` (the QUARTERBACK's own read of an option route until he has seen the break),
`optionChoice`, `protectionThreat`, and every tunable constant.

## Open points for other owners
- **Snap-on-motion timing (world.js).** The motion man paces himself to be on his snap spot at `world.snapTick` and keeps running
  through it. `world.js` computes the snap from path length / `MOTION_SPEED`; for a path that reverses (`return` motion) that is
  too short and he is still ~1.5 yd from the spot at the snap. He simply starts his route from where he is.
- **Routes after a jet / orbit motion (offense library).** Route points stay relative to the snap spot. A jet man who is snapped
  inside the tackle box and then runs a shallow cross is asked to run through his own line; kinematics collisions hold him up
  (seen with the default play + jet on H). The concept should give a motion man a route that suits where he is snapped.
- **Receivers have no traffic avoidance** beyond the press release; picks and rubs are whatever kinematics collisions produce.
