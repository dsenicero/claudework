# Line play notes (src/sim/linePlay.js)

- Exports beyond the contract: `getPressure`, `pocketInfo(world, out)`, `timeToQb(world, idx)`, `isBlocking(player)`,
  `protectionAssignments(world)` (UI overlay: `{ blockerId, kind, strict, manId, targetId, helpId, engagedId, gapY, inProtection }`),
  `reachOf(world, idx)` (defender hand height for batted balls: nobody calls it yet), `qbHitTick(world)`.
- New telemetry arrays `metrics.rusherTime[idx]` (s to the QB, -1 = not rushing) and `metrics.rusherFree[idx]` (0 / 1) are created
  by `linePlay.init`; they are NOT in `recording.METRIC_FIELDS` yet (engine owner: add `rt` / `rf` if the UI wants them).
  `world.line.pocket` holds the pocket (read it through `pocketInfo`).
- `rush_win` data: `{ held, move, how: 'shed' | 'edge' | 'leverage' | 'unseen', ratioPower, ratioFinesse, rep, shed }`;
  a missed sack is a `missed_tackle` event with `data.sack === true`.
- For the QB brain: `pocketInfo().side / kind / dirX / dirY / minTimeToQb / nearestFreeIdx` are ground truth - apply pocket
  awareness and the blind side on top. A hit during the motion leaves `world.qb.pressure` at 1 on the release tick.
- Test harness: `tests/line/helpers.js` runs line play alone (`labWorld / labStep / runLab / labStats`, `duelPlay / duelStats`
  for one-on-one reps). Defenders who do not rush stand still in the lab (no coverage brain).
- Known limits: no screens / run blocking / cut blocks; a lineman never peels back to a rusher more than 3.2 yd to his side who
  is not his; two rushers on one blocker are handled by the gap-split shove, not a joint contest; stunt data is not in fronts.js.
