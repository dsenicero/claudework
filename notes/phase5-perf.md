# Phase 5 - repair "perf" (single-thread engine speed)

STATUS: DONE (2026-12-26). Tree green: npm test 1411 / 1411, integrity 98 / 98, build and smoke pass. Nothing committed.
Scratch (not in the repo): /tmp/gl-p5/perfrepair/ (snapshots `base` = tree before this repair, `s1`..`s8`, harnesses).

## Result in one paragraph

The engine is about **1.19x faster** on one thread and 1.21x on four, with **bit-identical output**. The target of
150 plays/s is **NOT reached**: on this container the same warm benchmark reads about 119 plays/s before and about
140 after (the host's speed drifts by 10-15% during a session, so only paired numbers mean much). No mechanism,
formula or constant changed: nothing a player sees, when he reacts or where he moves is different, and
`docs/FORMULAS.md` needs no edit.

## Before / after

"Before" = the tree as the rush repair left it (snapshot `base`), "after" = this tree. Default play
(`defaultPlay()`), `runPlayLight`, Node 22.24, 4-core container.

| Measure | Before | After | Ratio | Sample |
|---|---|---|---|---|
| CPU time per play, paired in one process (alternating 12-play blocks, same seeds, per-block minimum) | - | - | **1.196 and 1.188** | 2 runs x 200 pairs = 4,800 plays per arm per run; same-vs-same control 1.004 |
| Warm throughput, quiet host (60 warm-up plays, then 5 x 400 plays, median; 3 interleaved runs) | 119.0 / 117.2 / 120.8 | 140.1 / 139.9 / 141.5 plays/s | 1.18 | 2,000 plays per run |
| Same benchmark 20 minutes later, host busier | 113.2 / 105.9 / 110.2 | 119.5 / 130.5 / 138.3 plays/s | 1.06-1.25 | 2,000 plays per run (shows the host noise) |
| Cold: fresh process, 300 plays, no warm-up (the OVERNIGHT_LOG measure, 109 on HEAD at the time) | 90.4 / 89.8 / 90.5 | 101.7 / 99.6 / 100.8 plays/s | 1.12 | 3 x 300 plays |
| Calibration matrix on 4 threads, wall time incl. start-up | 422 / 427 | 508 / 516 plays/s | 1.21 | 2 x 25,200 plays per arm |
| Garbage allocated per play (sampling heap profiler) | 4,648 kB | 2,430 kB | 0.52 | 200 plays |
| `observe()` computations per play | 17,839 | 14,148 (+5,383 answered from the tick memo) | | 50 plays |
| `rngHash` calls per play | 4,919 | 3,012 | | 50 plays |
| Ticks per default play | 263 | 263 | 1 | |

Output identity (all measured, all equal before and after):

- sha256 over 1,384 plays (16 concepts x 14 coverages x 6 seeds: full `runPlay` recording + result + events and the
  `runPlayLight` result + events; plus 40 alignment-variance / fatigue recordings):
  `fb5f66c48986466169ec9dd5e9e5f1d80ca81e4ffc228f8349505e0d4030c3ed`, re-checked after every single change.
- `node scripts/calibrate.mjs --json` (150 seeds, 25,200 snaps): the per-play row file is byte-identical (`cmp`) and
  so is the whole printed report. Headline (unchanged): completion 77.1%, Y/A 7.9, INT 2.7%, sack 3.5%, pressure
  30%, time to throw 2.28 s, air yards 5.1, YAC 5.2, explosive 6.2%; football-logic checks 8 of 9.

## What is in the tree (all KEPT changes; each one re-checked against the hash)

| # | Where | What | Measured alone |
|---|---|---|---|
| 1 | `routeRunner.simulate` | numeric arguments coerced with unary plus, forward acceleration written out in the planning loop (loop state stays unboxed) | alloc 4,648 -> 4,039 kB; 1.022 (60 pairs, inside noise) |
| 2 | `perception.observe` | both velocity-noise axes computed in place (bucket / smoothstep once) | alloc -> 3,465 kB; cumulative 1.065 |
| 3 | `attributes.derive` | result starts as a fast-layout clone of a template instead of `Object.fromEntries(Object.entries(d))` | alloc -> 2,981 kB; cumulative 1.09 |
| 4 | `kinematics.stepPlayer` | `gripOf`, `forwardAccelOf`, `turnTo` written out | alloc -> 2,642 kB; cumulative 1.13 [IQR 1.07-1.15] |
| 5 | `kinematics.timeToReach` | forward acceleration written out in the 240-step loop, drive / exponent hoisted | alloc -> 2,457 kB; 1.028 (60 pairs, inside noise) |
| 6 | `perception.init` | the history warm-up writes slot 0 and copies it (was 152 full writes per world) | 1.015 (inside noise) |
| 7 | `attributes.derive` | step-1 base values kept per attrs object (WeakMap), re-validated against the clamped ratings on every call | 1.020 (160 pairs) |
| 8 | `perception.observeMemo` (new export), used by `qbEval.updateVision`, `qbEval.loadDefenders` (no extra delay) and `qbBrain.seeDefender` | the quarterback's observation of a defender is computed once per tick, not three or four times | 1.033 and 1.024 (150 pairs each, control 1.004) |
| 9 | `kinematics.stepPlayer` | a man with speed exactly +0 (32.7% of all steps) gets his signed-zero velocity from two comparisons instead of `cos` / `sin` | 1.017 and 1.002 (inside noise) |
| 11 | `perception.observe` noise memo | when a pair's 0.25 s bucket advances by one, the old upper hash value is the new lower one | 1.010 and 1.020 (inside noise) |

Items 1-4 are the investigator's P1-P4, verified and applied as proposed. Items 5-9 and 11 are new. Only the
combined figure and items 1-4 together and 8 are clearly outside the measurement noise; 5, 6, 9 and 11 are kept
because they remove work that can be counted (calls, allocations) and cannot change output, not because their
individual speed-up was demonstrated.

`PerceptionHistory.ver` (a counter bumped by every `write`) is part of `observeMemo`'s key. It is belt and braces:
in every flow I could construct, a write that changes what `observe` returns also changes the tick or the history
object, so removing `ver` from the key is not caught by a test. It costs one increment per tick.

## Tried and reverted / not adopted

- **Per-observer context in `observe`** (slot, delay, noise bucket and smoothstep kept while the same observer asks
  about more targets): first read +1.7% / +0.9%, then shown to be nothing: 1.004, 1.005 and 0.989 for three
  variants against a control of 1.004. Only 66% of calls hit, a miss cost 50-60 ns against 40 ns without the context, and it
  allocated 270 kB a play (measured; my guess at the cause - `observe` growing past V8's inlining budget so that its
  small helpers became real calls - was not verified). Removed.
- **`observeFlags` sharing that context**: 1.003 and 0.994. Removed.
- **`observeMemo` storing the delay in a Float64Array**: made `ticks` a double field on every observation object in
  the engine (+100 kB allocation, 1.016 instead of 1.03). It is an Int32Array.
- **The investigator's `observe` monolith** (his own result 1.009): not adopted.
- **A first version of item 6 used one overlapping `copyWithin`**, which copies the still-empty slots: caught before
  it was measured; the copy now doubles.

## Investigator's claims, checked

- P1-P4: confirmed (allocation numbers reproduce within 10%; hash identical). Combined 1.13 here against his
  1.15-1.16.
- P5 (same boxing at the remaining sites): partly done (`timeToReach`, the largest). The rest was left: after this
  repair the collector is 2% of samples and the remaining 2,430 kB is spread over 40 sites, most of it doubles
  passed to functions V8 does not inline (`setIntent`, `inVisionCone`, `observe`), which can only be removed by
  writing those calls out by hand.
- P6 (derive base values per roster): done as item 7, with the content check he asked for. Pooling perception
  buffers: not done, as he advised.
- P7 (memoise `loadDefenders`): his key (look angle) would rarely hit. What repeats exactly is the underlying
  observation, so the memo sits one level lower (item 8) and needs no angle in its key.
- "27% of observe calls are same-tick repeats": 5,023 of 17,813 on this tree; 3,692 of them were the quarterback
  re-observing defenders (now memoised), 559 are `updateRushers` -> `contest` (left).

## Still wrong / not fixed (everything I know of)

1. **150 plays/s is not reached.** Warm about 140 on a quiet host (119 before), cold 300-play runs about 101 (90
   before). A further +7% warm is needed.
2. **The cold start was not worked on.** A fresh process deoptimises about 160 times in its first 60 plays (305 in 1,000) ("wrong map":
   scratch objects created with integer zeros and then given doubles) and the first 400 plays after a 60-play
   warm-up are still about 10% slower than the rest. This is what a user sees on the first batch in the browser.
3. **The profile is flat and what is left is arithmetic.** After the repair (1,000 plays, 150 us sampling):
   `observe` 10% self, `stepPlayer` 10% (two `atan2`, `sqrt`, `cos` / `sin` per moving player), quarterback
   evaluation 26% inclusive, zone coverage 12% inclusive (`gatherThreats` 8.5%: 5 observations + 4 `atan2` per zone
   defender per tick), line play 12%. Getting past this needs structural work that changes results unless done
   very carefully (evaluating fewer targets per pass, zone defenders sharing a threat list, a cheaper vision-cone
   test that is not bit-identical to `atan2`). None of it was attempted.
4. **Browser speed was not measured.** Everything here is Node 22 (same V8 family as Chromium). The worker bundle
   was rebuilt and the smoke test passes, but no before / after in headless Chromium was taken.
5. **Maintenance cost.** Forward acceleration now exists in four places (`forwardAccelOf`, and written out in
   `stepPlayer`, `timeToReach`, `routeRunner.simulate`), lateral grip and `turnTo` in two. The regression tests pin
   `stepPlayer` and `timeToReach` against the exported helpers bit for bit; `routeRunner.simulate`'s copy is pinned
   only by the golden digest, not by a direct comparison.
6. **The golden digest is a tripwire, not an oracle.** Any intended behaviour change must re-record it (the test
   header says how), and it is V8-specific like rule 9.
7. **Module-level memos.** `observeMemo`, the noise memo, the derive template and the base-value memo are module
   state. They are keyed on exact values and proven order-independent by the tests (other plays, other rosters, two
   worlds stepped alternately), but they are one more thing a future edit has to keep keyed correctly.
8. **`derive()`'s template is unguarded against a future conditional key.** Every key of the result is assigned on
   every call today. If an edit made one conditional, the first player's value would be kept silently; the tests
   compare calls that share the template and would not notice.
9. `updateRushers` -> `contest` re-observes the same pair 559 times a play (about 0.2%): left.
10. The individual gains of items 5, 6, 9 and 11 are inside the noise of the harness (see the table).

## Regression tests (`tests/regression/phase5-perf.test.js`, 12 tests)

Golden digest over 36 plays (recorded on the `base` snapshot, equal on this tree); a play's trace run first / after
other plays and an edited roster / again; two worlds stepped alternately; `observeMemo` against `observe` across
nine key changes; observations independent of call order, other seeds and later buckets; history warm-up slot by
slot; `derive` memo against fresh attrs objects and against in-place edits of every rating; a sprint against
`accelAtSpeed`, `timeToReach` against a plain integration (196 cases, exact), signed zeros at 14 headings, turn
step and grip-limited bend. Mutation check: 7 of 8 deliberate breaks are caught (ignoring the observer's position
in the memo key, wrong noise bucket, extra delay ignored, derive memo not re-validated, sign of zero lost, short
warm-up copy, drifted `timeToReach` formula); the one not caught is removing `ver` from the memo key (see above).

## Log (in the order things were done; pair2 = per-block-minimum harness, pair = median harness)
(each line: change -> ident hash check -> paired A/B CPU-time speedup median [IQR], pairs of 12-play blocks)
1. P1 routeRunner.simulate: unary-plus on numeric args, accelAtSpeed written out. IDENT-OK. alloc 4648 -> 4039 kB. vs base 1.022 [0.97-1.06] (60 pairs). KEPT.
2. P2 perception.observe: both velocity-noise axes in place. IDENT-OK. alloc -> 3465. cumulative vs base 1.065 [1.02-1.09]. KEPT.
3. P3 attributes.derive: DERIVE_SHAPE fast-layout clone instead of entries/fromEntries. IDENT-OK. alloc -> 2981. cumulative 1.09 [1.05-1.13]. KEPT.
4. P4 kinematics.stepPlayer: gripOf / forwardAccelOf / turnTo written out. IDENT-OK. alloc -> 2642. cumulative 1.13 [1.07-1.15]. KEPT.
   bench after 1-4: 126.4 / 138.6 / 143.8 / 139.9 / 143.3 -> median 139.9 (snapshot /tmp/gl-p5/perfrepair/s1).
5. kinematics.timeToReach: forwardAccelOf written out in the loop, drive / exponent hoisted. IDENT-OK. alloc -> 2457. vs s1 1.028 [0.98-1.06] (60 pairs). KEPT.
6. perception.init: write slot 0 once and replicate it (was 152 full writes per world). IDENT-OK. alone 1.015 [0.96-1.06] (60 pairs; inside noise). KEPT.
7. attributes.derive: step-1 base vector memoised per attrs object (WeakMap), re-validated against the clamped ratings on every call. IDENT-OK. alone 1.020 [0.98-1.06] (160 pairs). KEPT.
8. perception.observeMemo (new export) + PerceptionHistory.ver: the QB's observations of the 11 defenders are remembered
   for the tick (updateVision, loadDefenders without extra delay, qbBrain.seeDefender asked for the same 3,700 a play
   again). Key = history object, h.ver (bumped by every write), tick, observer idx / x / y / reactionTime, noise, seed.
   IDENT-OK. New harness pair2.mjs (per-seed-block minimum CPU time, 150 pairs): control same-vs-same 1.004;
   memo alone 1.033 and 1.024. KEPT. (OM_TICKS must stay an Int32Array: a Float64 version made `ticks` a double
   field on every observation object and gave 1.016 / +100 kB alloc.)
9. kinematics.stepPlayer: a man with s === +0 (32.7% of steps) gets his signed-zero velocity from comparisons instead of
   cos / sin (sign rule checked on 5e6 random angles + every double within 3 ulp of 0, +-PI/2, +-PI). IDENT-OK.
   alone 1.017 and 1.002 (150 pairs each). KEPT.
10. TRIED, REVERTED: perception.observe keeping slot / delay / noise bucket / smoothstep per (history, ver, tick,
    observer, reactionTime, extra delay) for the observer's next targets. First read 1.017 and 1.009, but: only 66% of
    calls hit (callers alternate observers), a miss cost 50-60 ns against 40 ns before (cause not verified; possibly
    observe growing past the inlining budget), and it allocated 270 kB a play. Three variants
    (object, typed arrays, typed arrays with the refresh inline) against the version without it, in situ: 1.004,
    1.005, 0.989 with a same-vs-same control of 1.004. No gain: removed.
11. perception.observe noise memo: when a pair's bucket advances by one, the old upper hash value is reused as the new
    lower one (rngHash calls 4,919 -> 3,012 per play). IDENT-OK. alone 1.010 and 1.020. KEPT.
12. TRIED, REVERTED: observeFlags sharing observe()'s per-observer context: 1.003 and 0.994 (no gain; the two alternate
    with different delays and evict each other). Reverted to the plain slotFor path.
