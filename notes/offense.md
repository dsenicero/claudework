# Offense library - notes for the integrator

Contract-compatible; these are additions / naming points, not breaking changes.

1. **File name.** The task assigned `src/offense/offenseBuilder.js` (exports `buildOffense`, `defaultOffense`, `setConcept`,
   `checkOffense`, `receiverNumbering`). ARCHITECTURE section 5 names `src/offense/playbuilder.js` with `buildPlay()` / `defaultPlay()`;
   that file is NOT written here (it needs the defense). `buildPlay` can be
   `{ ...shell, offense: buildOffense({formationId, personnel, conceptId, ballY: situation.ballY, losX: situation.losX}) }`.
2. **Extra (optional) fields** beyond the contract shapes, all JSON-safe:
   - `Route.params = { depth, width, breakAngle }` (lets the editor re-resolve a template); `Route.name` is the template id.
   - progression entries carry `tag` (the concept job name, e.g. 'dig') next to `targetId` / `kind` / `keyDefender`.
   - `offense.conceptId`.
   - legality violations carry `severity: 'error'|'warning'`; the result also has `blocked`, `eligibleIds`, `onLineCount`.
3. **Route point semantics** the route runner should honour: `speed` is the fraction of top speed on the leg ARRIVING at the point,
   `cut` is how the direction change AT the point is executed, `pause` is a hold at the point. `releaseDelay` on a
   `check_release` route (0.9 s) is the minimum time the back spends checking protection (integrity rule 7).
4. **Option routes:** `route.option.alternatives[i]` are complete point lists in the same frame as `route.points` (alternative 0 is
   the default already stored in `points`). kinds: `in_or_out` [in, out], `choice` [out, curl, skinny post], `sit_vs_zone` [sit, keep running].
5. **Motion:** `motion.points` are ball-frame waypoints; the snap position is the last point (`motionEndAlign(player)`).
   World creation should start a motion player at `align`, run the path pre-snap and set `snapTick` accordingly.
6. **Receiver numbering for the defense:** `receiverNumbering(players, { ballY })` (formations.js / offenseBuilder.js) reads
   alignment only (never routes), so the defense may use it without breaking the no-omniscience rule.
7. Player ids used: QB, LT, LG, C, RG, RT, WRs X Z H F W, TEs Y U V, backs RB, HB (second back in 20), FB (21/22).
