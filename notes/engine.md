# Engine skeleton - notes for the integrator

Full subsystem contract: `docs/SUBSYSTEMS.md`. Everything below is an addition or an open point, not a breaking change.

## Requests to other owners
1. **core/params `airDrag` default looks several times too strong.** `a = -k|v|v` with k = 0.012 1/yd and a 25.6 yd/s release gives a
   maximum carry of roughly 35 yd (measured with `ball.solveLaunch`: 30 yd is in range, 40 yd is not). A real football's k is nearer 0.002-0.003 1/yd (60+ yd range).
   Proposal: default `airDrag` 0.0025 (keep the slider range). Until then deep shots (four verticals, the Dagger seam) fall short;
   `ball.throwBall` reports `inRange: false` in the `throw_release` event.
2. **Tick-order wording.** ARCHITECTURE section 7 lists phase transitions only at step 2. The engine also re-derives the phase at
   step 8 so the recorded frame and `pursuit.resolveTackles` see the catch on the tick it happens. Brains running in steps 3-4 can
   therefore see `phase === 'live'` with `ball.state === 'air'` for the rest of the release tick.
3. **`createWorld` lives in `world.js` (state only); `engine.createWorld` adds the subsystem `init()` calls.** `engine.step` also
   initialises lazily, so either entry point works. UI / analysis should import `createWorld`, `step`, `runPlay`, `runPlayLight`
   from `src/sim/engine.js`.
4. **matchRules vocabulary** is reconciled with the defense library: `matchRules.classifyRelease` returns exactly the
   `MATCH_WHEN` values of `defense/coverages.js` plus `'undeclared'`; `resolve()` modes are a subset of `MATCH_THEN` plus `'zone'`.

## Additive fields (all plain JSON)
- World: `seed`, `maxTick`, `eligible`, `metrics`, `stats`, `dead`, `ready`.
- Player: `homeX`, `homeY`, `onLine`, `route`, `block`, `motion`, `eligible`, `archetype`, `variance`.
- `world.qb`: `idx`, `targetIdx`, `scramble`, `pocketTime` (+ stub scratch `setX`, `setY`, `readTarget`, `committed`, `thrown`).
- `world.ball.throw`: `passerIdx`, `intendedX`, `intendedY`, `speed`, `angle`, `inRange`, `tried`.
- Result and Recording additions are listed in DECISIONS.md.

## Things the UI / analysis teams should know
- Replay: `recording.interpolateFrame(rec, tFloat, out)`; `tFloat` is a frame index (use `tickAtTime(rec, seconds)`).
- Frame metrics `m.sep` is ground truth (true positions); `m.lane` / `m.win` are the quarterback's perception, refreshed every 6
  ticks while he holds the ball and frozen afterwards.
- `runPlayLight(play, seed)` returns `{ world, result, events, recording: null }`; the final `world.stats` / `world.metrics` are
  available for telemetry without a recording.
- `playbuilder.normalizePlay(json)` must be run on anything loaded from storage before `createWorld`; `validatePlay(play)` returns
  the list of problems (formation-legality errors included unless `offense.sandbox`).
