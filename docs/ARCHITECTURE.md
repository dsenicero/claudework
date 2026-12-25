> **RESUME NOTICE (phase 4):** if you are the optimizer, sim-realism, perf-bundle or repair engineer, read notes/RESUME-phase4.md first.

# GRIDIRON LAB — Engineering Contract

This document is the binding contract between all modules. If you need to deviate, do NOT silently change a
shared shape: write the proposal to `notes/<your-area>.md` and keep your module compatible. The integrator resolves notes.

## 0. Non-negotiable rules

1. **Determinism.** Simulation code (`src/core`, `src/sim`, `src/offense`, `src/defense`, `src/analysis`) must never call
   `Math.random`, `Date.now`, `performance.now`, `new Date()`, or iterate objects whose key order depends on insertion
   races. All randomness comes from `world.rng` (seeded, see §3). Same PlayConfig + same seed ⇒ byte-identical
   `JSON.stringify(recording)`. Timing/perf measurement lives only in `src/ui` or test harnesses.
2. **No scripted outcomes.** Nothing may decide "complete/incomplete/sack/INT" by a dice roll that ignores geometry.
   Random draws are allowed ONLY as (a) per-play execution variance sampled at world creation or at a physical
   event (reaction-time jitter, throw aim/velocity error in yards and yd/s, hand-catch success whose probability is
   computed from ball-to-hands offset, closing speed, contest geometry and the relevant attributes), and
   (b) seeded mental errors (false step, blown hand-off) whose probability derives from attributes.
   Every draw must be explainable from positions/attributes and is logged where significant.
3. **No omniscience.** Defenders and the QB never read `play.offense.players[*].route`, future waypoints, another
   team's assignments, or `world.qbBrain.target`. They perceive opponents only through `src/sim/perception.js`
   (reaction-delayed position/velocity samples) and public physical events (snap, QB shoulders/throw motion start,
   ball release, ball position in the air). Receivers know their own routes. The QB knows his own play.
4. **Attributes are live.** Every 0–99 attribute listed in §4 must feed at least one formula in
   `src/core/attributes.js` (documented in `docs/FORMULAS.md`). No cosmetic ratings or sliders.
5. **ES modules, named exports only.** `import { a, b } from './relative/path.js';` and
   `export function` / `export const` / `export class`. No default exports, no `export *`, no `import * as`,
   no dynamic `import()`, no top-level await, no npm runtime dependencies, no Node APIs in `src/`
   (Node APIs only in `scripts/` and `tests/`). This keeps the zero-dependency bundler trivial.
6. **Hot path discipline.** `step(world)` runs up to 10,000 plays × ~400 ticks in the browser. Avoid per-tick
   allocation of large arrays/closures in loops over players; prefer plain `for` loops and reuse scratch objects.
7. **File ownership.** Edit only files your task assigns. Run only your own tests while others are working
   (`node --test "tests/<area>/*.test.js"` - a bare directory argument does not work on Node 22). Do not `git commit`/`git push` unless your task says so.
8. Tests use Node's built-in runner: `node --test`. Test files: `tests/<area>/*.test.js` importing from `src/`.

## 1. Units and coordinate frame

- Distance: **yards**. Time: **seconds**. Speed: yd/s. Angles: radians, `heading = atan2(vy, vx)`.
- Field frame: `x` runs along the length, `0..120`. Back of offense's own end zone `x=0`, own goal line `x=10`,
  opponent goal line `x=110`, back of far end zone `x=120`. **Offense always attacks +x.**
- `y` runs across the width, `0..53.333`. `y=0` is the sideline to the offense's RIGHT; `y=53.333` is the
  sideline to the offense's LEFT. So "left" (offense's perspective) = **+y**. Side codes: `'L'` = +y, `'R'` = −y,
  always from the OFFENSE's perspective, for both teams.
- `z` is height above turf in yards (ball only; 1 yd = 3 ft).
- NFL hashes at `y = 23.583` and `y = 29.75`. Numbers 12 yd from each sideline (top of numbers).
- Tick: `DT = 1/60`. `world.time = world.tick * DT`. Snap occurs at `world.snapTick` (0 unless pre-snap motion).
- Relative alignment frame ("ball frame"): `dx = x − losX` (negative = offensive backfield), `dy = y − ballY`.

## 2. Directory layout and ownership

```
src/core/      rng.js vec.js constants.js params.js attributes.js          (pure, no sim state)
src/offense/   personnel.js formations.js routes.js concepts.js legality.js motion.js playbuilder.js
src/defense/   personnel.js fronts.js alignment.js coverages.js zones.js    (declarative: builds assignments)
src/sim/       world.js engine.js kinematics.js perception.js recording.js
               routeRunner.js coverageBrain.js matchRules.js linePlay.js qbBrain.js qbEval.js
               ball.js catch.js carrier.js pursuit.js events.js
src/analysis/  telemetry.js receiverReport.js diagnostics.js conflict.js montecarlo.js whatif.js optimizer.js heatmap.js
src/ui/        main.js app state, renderer/, panels/, editor/, replay/, charts/, storage.js, styles.css, index.template.html
scripts/       build.mjs (bundler -> index.html), serve.mjs, smoke.mjs
tests/         core/ offense/ defense/ sim/ integration/ integrity/ analysis/ ui/ build/
docs/          SPEC.txt BRIEF.md ARCHITECTURE.md FORMULAS.md COVERAGES.md
```

## 3. Core API (`src/core`)

```js
// rng.js — mulberry32-class 32-bit PRNG; state is ONE uint32 stored in a plain object so it snapshots trivially.
export function makeRng(seed)            // -> { s: uint32 }
export function rngNext(rng)             // -> float in [0,1), advances rng.s
export function rngRange(rng, lo, hi)
export function rngGauss(rng)            // standard normal (Box–Muller, consumes 2 draws, no cached spare)
export function rngInt(rng, n)           // 0..n-1
export function hashSeed(...parts)       // strings/numbers -> uint32 (for deriving per-play seeds in batches)
export function forkRng(rng, label)      // independent child stream; does not advance parent more than once

// constants.js
export const DT, TICK_HZ, FIELD = { LENGTH:120, WIDTH:53.3333, GOAL_NEAR:10, GOAL_FAR:110, HASH_R:23.583, HASH_L:29.75, ... }

// params.js — every tunable "Coaching Lab" parameter with {key, label, group, min, max, step, default, doc}
export const PARAM_DEFS; export function defaultParams(); export function resolveParams(overrides)

// attributes.js
export const ATTR_DEFS        // [{key, label, group, doc}] — the full list in §4
export const ARCHETYPES       // {id, label, pos, attrs, body}
export function makeAttrs(archetypeId, overrides)
export function derive(player, params) // -> cached physical numbers, see below
```

`derive()` returns (and world creation stores on `player.d`) at least:
`maxSpeed` (yd/s), `accel` (yd/s²), `decel`, `turnRateAtSpeed(v)` or coefficients, `cutSpeedRetention(angle, routeSkill)`,
`reactionTime` (s), `recognitionTime` (s), `reach` (yd), `mass` (lb), plus position-specific numbers
(QB: `throwVelMax`, `releaseTime`, `readTime`, accuracy sigmas by depth; DB: `closeBurst`; OL/DL: `anchor`, `push`...).
Anchor points: speed 99 ≈ 10.6 yd/s (4.25 forty), speed 50 ≈ 8.6 yd/s; QB throwVelMax 99 ≈ 26.5 yd/s (~62 mph ≈ 30 yd/s
is elite real-world; tune with params), reactionTime 99 ≈ 0.18 s, 50 ≈ 0.33 s. All formulas documented in `docs/FORMULAS.md`.
Fatigue (0..1) and per-play variance multiply into these.

## 4. Attribute keys (0–99)

Physical: `spd acc agi str cod sta` · Mental: `awr prc rea dis` (awareness, play recognition, reaction time, discipline)
Receiving: `rel srr mrr drr cth cit ctc` (release, short/medium/deep route running, catching, catch in traffic, contested catch)
Quarterback: `thp sac mac dac ant pro pka tup` (throw power, short/medium/deep accuracy, anticipation, processing speed, pocket awareness, throw under pressure)
Coverage: `mcv zcv prs rcv bsk rrc` (man, zone, press, recovery speed, ball skills, route recognition)
Blocking: `pbk rbk anc ftw bwr` (pass block, run block, anchor, footwork, blocking awareness)
Pass rush: `bsh pmv fmv pur` (block shedding, power moves, finesse moves, pursuit)
Tackling: `tak hit oft` (tackling, hit power, open-field tackling) — pursuit shared (`pur`).
Body: `heightIn weightLb armIn`. Every player has ALL keys (archetypes fill sensible lows).

## 5. PlayConfig (the editable, serializable document)

```js
play = {
  version: 1, id, name, tags: [],
  seed: 12345,
  situation: { down:1, distance:10, losX:35 /* field x of LOS, 10..110 */, ballY:26.667 /* or hash */,
               quarter:1, clockSec:900, scoreDiff:0, timeoutsOff:3, timeoutsDef:3,
               offAggression:0.5, defAggression:0.5, fatigue:0, weather:{ windX:0, windY:0, rain:0 } },
  offense: {
    personnel: '11', formationId: 'gun_trips_r', sandbox: false,
    players: [ OffPlayer × 11 ],
    protection: { scheme: 'man'|'slide_l'|'slide_r'|'half_slide_l'|'half_slide_r'|'max', notes:'' },
    qb: { dropType: 'gun_quick'|'gun_3'|'gun_5'|'uc_3'|'uc_5'|'uc_7'|'pistol',
          progressionMode: 'pure'|'half_field'|'high_low'|'defender_key'|'coverage',
          progression: [ { targetId:'Z', kind:'read'|'hot'|'alert'|'checkdown', keyDefender?:'auto'|defId, minTime?:s } ],
          aggressiveness:0.5, riskTolerance:0.5, minSeparation:1.5, anticipation:0.5 }
  },
  defense: {
    personnel: 'nickel', frontId: 'over', coverageId: 'cover3', disguiseId: null|'cover2_shell'...,
    cushion: 7, cornerLeverage: 'outside'|'inside'|'head', safetyDepth: 12, pressLevel: 0,
    players: [ DefPlayer × 11 ],
    overrides: { [defId]: Assignment }        // user's custom per-defender assignments win over coverage defaults
  },
  variance: { performance:0.5, reaction:0.5, alignment:0.0, qbAccuracy:0.5, recognition:0.5, rush:0.5, execution:0.5 },
  params: { /* overrides of PARAM_DEFS defaults */ }
}

OffPlayer = { id:'X'|'Z'|'H'|'Y'|'RB'|'FB'|'QB'|'LT'|'LG'|'C'|'RG'|'RT'|..., pos:'WR'|'TE'|'RB'|'FB'|'QB'|'OL',
  label, num, name, archetype, attrs:{...}, body:{heightIn,weightLb,armIn},
  align: { dx, dy }, onLine: bool,
  role: 'route'|'block'|'check_release'|'qb',
  route: Route|null, block: { rule:'auto'|'man', targetId?:defId }|null,
  motion: { type:'jet'|'orbit'|'return'|'shift'|'across', points:[{dx,dy}], snapOnMotion:bool }|null }

Route = { name:'dig', points:[ { dx, dy, cut:'sharp'|'round'|'speed', speed:1.0, pause?:s } ],   // dx,dy relative to the
          releaseDelay:0, stem:'outside'|'inside'|'straight', afterEnd:'continue'|'settle'|'stop'|'block',  // player's align spot, field frame
          option: null | { kind:'sit_vs_zone'|'in_or_out'|'choice', alternatives:[ [points], [points] ] } }

DefPlayer = { id:'LE'|'DT1'|'DT2'|'RE'|'SAM'|'MIKE'|'WILL'|'NB'|'CB1'|'CB2'|'FS'|'SS'|'DB5'..., pos:'DE'|'DT'|'OLB'|'ILB'|'CB'|'S'|'NB',
  label, num, name, archetype, attrs, body, align:{dx,dy}, assignment: Assignment }

Assignment (one of):
  { type:'rush',  lane:'A_L'|'A_R'|'B_L'|'B_R'|'C_L'|'C_R'|'edge_L'|'edge_R', delay:0, move:'auto'|'power'|'finesse', contain?:bool }
  { type:'man',   targetId, technique:'press'|'off'|'trail', leverage:'inside'|'outside'|'head', cushion }
  { type:'zone',  zone: ZoneId, landmark:{dx,dy}, width, depth, poly?:[{dx,dy}...] }       // ball-frame, +dx downfield of LOS
  { type:'match', rule: 'q_corner'|'q_safety'|'q_apex'|'q_hook'|'c3_seam_curl_flat'|..., side:'L'|'R', landmark:{dx,dy} }
  { type:'spy',   targetId:'QB', depth }
  { type:'double', targetId, role:'over'|'under'|'inside'|'outside' }
  { type:'blitz', lane, delay, sim?:bool /* simulated pressure: shows rush then drops */, dropTo?:Assignment }
ZoneId: 'deep_third_L'|'deep_third_M'|'deep_third_R'|'deep_half_L'|'deep_half_R'|'deep_quarter_1..4'|
        'flat_L'|'flat_R'|'hard_flat_L/R'|'soft_flat_L/R'|'curl_flat_L/R'|'hook_L'|'hook_R'|'hook_curl_L/R'|
        'middle_hook'|'tampa_middle'|'robber'|'custom'
```

`src/offense/playbuilder.js` exports `buildPlay({formationId, personnel, conceptId, defense:{personnel,frontId,coverageId}, situation, seed})`
→ a complete valid PlayConfig, and `defaultPlay()` → the demo: 11 personnel Shotgun Trips Dagger vs Nickel Cover 3.
`src/defense/coverages.js` exports `applyDefense(play)` which (re)computes `defense.players[*].align` and
`.assignment` from personnel/front/coverage/cushion/etc + the OFFENSIVE ALIGNMENT ONLY (not routes), then applies `overrides`.
Route templates are authored in receiver-relative terms (depth, inside/outside) and resolved to field-frame `dx,dy`.

## 6. World (runtime state) — `src/sim/world.js`

```js
world = {
  tick, time, snapTick,
  phase: 'presnap'|'live'|'ball_in_air'|'after_catch'|'return'|'dead',
  rng: { s },                       // the ONLY mutable randomness
  play,                             // frozen reference to the PlayConfig (never mutated by sim)
  P,                                // resolved params
  losX, ballY, firstDownX,
  players: Player[22],              // index 0..10 offense, 11..21 defense; `idx` stable
  byId: { [id]: idx },
  ball: { x,y,z, vx,vy,vz, state:'dead_presnap'|'snap'|'held'|'air'|'loose'|'dead', carrier: idx|-1,
          throw: null | { tick, fromX,fromY,fromZ, aimX,aimY,aimZ, type:'bullet'|'touch'|'lob'|'back_shoulder'|'high'|'low'|'lead',
                          targetIdx, eta, tipped:false } },
  qb: { ... qbBrain state: readIdx, lookX, lookY, visionHalfAngle, dropDone, windup, pressure, lastEval:{...} },
  hist,                             // perception ring buffer (positions/velocities of all players for last N ticks)
  events: [],                       // structured log, see §8
  result: null | Result,
  recorder: null | Recorder
}

Player = { idx, id, team:'O'|'D', pos, label, num, name, attrs, body, d /* derived */,
  x,y, vx,vy, heading, speed,
  state: string,                    // e.g. 'stance','route','break','settle','block','engaged','rush','drop','zone','man','trail','break_on_ball','pursue','carrier','down'
  role, assignment,                 // offense role / defense Assignment (current, may change post-snap e.g. match rule conversion)
  intent: { tx, ty, speed, mode:'run'|'backpedal'|'shuffle'|'stand', faceX?, faceY? },   // written by brains, consumed by kinematics
  brain: {},                        // module-private scratch (JSON-serializable)
  engagedWith: idx|-1, balance:1, fatigue:0, stun:0 }
```

Brains ONLY write `player.intent`, `player.state`, `player.brain`, and push events. **Only `kinematics.js` (and the
engagement/contact resolvers in `linePlay.js`/`pursuit.js` tackles) change `x,y,vx,vy,heading`.**

## 7. Tick order — `src/sim/engine.js`

```js
export function createWorld(play, opts = { seed?, record:true|false|'light' })   // world.js builds players; applies variance
export function step(world)              // advance exactly one tick; no-op when phase==='dead'
export function runPlay(play, opts)      // -> { result, events, recording?, telemetry inputs } ; loops step until dead or MAX_TICKS (15 s)

step(world):
  1. perception.record(world)                      // push current public state into history
  2. phase transitions (snap, throw release already set by qbBrain, catch, dead)
  3. offense brains:  routeRunner.update, linePlay.updateBlockers, qbBrain.update   (carrier.update when after_catch)
  4. defense brains:  linePlay.updateRushers, coverageBrain.update (uses matchRules), pursuit.update when after_catch
  5. kinematics.integrate(world)                   // intents -> motion with accel/decel/turn limits, body collisions
  6. linePlay.resolveEngagements(world)            // block/rush contests, shed, pressure, sack contact
  7. ball.update(world)                            // flight physics; tips; arrival -> catch.resolve(world)
  8. pursuit.resolveTackles(world), boundary / TD / dead checks -> world.result
  9. recorder.capture(world)
```

Subsystem modules each export `init(world)` (optional) and `update(world)`; they must tolerate being called in
any phase and return quickly when not applicable.

## 8. Events, Result, Recording

```js
event = { t: seconds since snap (2 decimals precision retained as number), tick, type, actor?: playerId, target?: playerId,
          text: 'Plain-English sentence', data?: {...} }
```
Types include: `snap, dropback_set, presnap_read, postsnap_confirm, read_start, read_reject, read_progress, lane_blocked,
window_open, window_closed, anticipation, throw_commit, throw_release, throwaway, scramble, step_up, pressure, rush_win,
block_win, qb_hit, sack, route_break, recognition, false_step, handoff_pass_off, blown_assignment, break_on_ball,
tip, pbu, interception, catch, drop, incomplete, tackle, broken_tackle, missed_tackle, out_of_bounds, touchdown, play_end`.
Every QB decision event must be generated from actual simulation state at that tick and carry the numbers in `data`.

```js
Result = { outcome:'complete'|'incomplete'|'interception'|'sack'|'scramble'|'throwaway'|'touchdown'(flag)|...,
  yards, airYards, yac, targetId, timeToThrow, timeToPressure, pocketDuration, endX, endY, touchdown:bool, firstDown:bool,
  turnover:bool, readSequence:[ids], estCompletionProb, estInterceptionProb, pressured:bool, sacked:bool, qbHit:bool, tacklerId, catchX, catchY }

Recording = { meta:{ seed, ticks, snapTick, dt, playerIds, losX, ballY, firstDownX }, 
  frames: [ Frame per tick ], events, result, statics:{ players:[{id,team,pos,label,num,name}], routes, assignments } }
Frame = { t, phase, p:[ per player: x, y, vx, vy, heading, stateCode, engagedWith ] (flat numeric arrays, rounded to 1e-3),
          ball:[x,y,z,state], qb:{ readId, lookX, lookY, cone, pressure, pocketTime }, asg?: changed assignments only,
          m?: per-receiver metrics sampled every tick or every N ticks: separation, windowOpen (bool/score), laneBlocked }
```
Replay is pure playback of `recording.frames` (interpolating between frames for display only) and must never call `step`.
`record:'light'` (Monte Carlo) stores no frames, only events needed for telemetry + result.

## 9. UI architecture (`src/ui`)

- `main.js` boots: `store` (single app state object + `subscribe/dispatch`), loads `defaultPlay()`, renders.
- Canvas renderer draws the field in field-frame via a `Camera {cx, cy, zoom, rotation}`; on portrait/mobile the field
  is rotated so offense attacks UP the screen; on wide desktop offense attacks RIGHT or UP (user toggle). Device-pixel-ratio aware.
- Layout: top toolbar; left sidebar (formation/roster/routes/assignments); center field; right sidebar (selected-player
  attributes, defensive rules); bottom panel (replay timeline, event log, telemetry, stats). On screens < 900px wide the
  sidebars become bottom sheets/drawers opened from a bottom tab bar; everything collapsible. Touch: drag players and
  route control points, pinch zoom, two-finger pan, tap to select; hit targets ≥ 40px.
- Dark coaching aesthetic; CSS custom properties in `styles.css`; no external fonts/CDNs/images (inline SVG only).
- The build (`node scripts/build.mjs`) bundles `src/ui/main.js` and its import graph + `styles.css` into one
  self-contained `index.html` at the repo root (and `dist/index.html`). It must work from `file://`.
