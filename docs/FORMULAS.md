# GRIDIRON LAB — Attribute Formulas

Every 0–99 attribute feeds at least one formula below (Simulation Integrity rule 11; enforced by
`tests/core/attributes.test.js`, which perturbs each key 50 → 90 and requires every listed derived number to move).
All formulas live in `src/core/attributes.js` as pure functions; `derive(player, params, {fatigue, varianceMul})`
evaluates them once per player at world creation and the result is stored on `player.d`.
The tables in this file were produced from `DERIVED_SPECS` / `ATTR_DEFS` / `PARAM_DEFS` — the same data the code executes —
so if a formula is changed there, update the matching row here.

Units: yards, seconds, yd/s, yd/s², radians. "0..1" numbers are skills where 1.0 is a flawless 99.

## 1. The rating curve

Each derived number starts as a weighted blend of ratings `r = Σ wᵢ·attrᵢ` (weights sum to 1, each rating clamped 0–99;
a missing key counts as 50), mapped through a smooth, strictly monotonic, bounded curve through three anchors
`(0, v0) (50, v50) (99, v99)`. With `n = r/99` and `f = (v50 − v0)/(v99 − v0)`:

```
f ≤ 50/99 :  v = v0  + (v99 − v0) · n^k          k = ln f / ln(50/99)          (k ≥ 1)
f > 50/99 :  v = v99 − (v99 − v0) · (1 − n)^k    k = ln(1 − f) / ln(49/99)     (k > 1)
```

The form with exponent ≥ 1 is always chosen so the slope is finite at both ends. Skills written "linear 0..1" use
anchors `(0, 50/99, 1)`, i.e. `v = r/99`. Code: `makeCurve`, `evalCurve`, `ratingCurve`, `baseValue(name, attrs)`.

Contract anchor points: **speed 99 → 10.6 yd/s, 50 → 8.6 yd/s; reaction 99 → 0.18 s, 50 → 0.33 s;
throw power 99 → 26.5 yd/s, 50 → 22 yd/s.**

## 2. Attribute → derived numbers

| Attr | Name | Group | Feeds (`player.d.*`) | Meaning |
|---|---|---|---|---|
| `spd` | Speed | Physical | `maxSpeed` | Top running speed. 99 = 10.6 yd/s (4.25 forty), 50 = 8.6 yd/s. |
| `acc` | Acceleration | Physical | `accel`, `vertical`, `recoveryBurst`, `finesseRush`, `breakTackle`, `elusiveness` | Peak acceleration from a stand-still and out of breaks; feeds burst, pass-rush get-off and vertical leap. |
| `agi` | Agility | Physical | `decel`, `lateralAccel`, `maxTurnRate`, `backpedalSpeedFrac`, `shuffleSpeedFrac`, `plantTime`, `cutSkillBase`, `cutSkillShort`, `cutSkillMedium`, `cutSkillDeep`, `vertical`, `releaseVsPress`, `releaseTime`, `manSkill`, `pressSkill`, `mirrorSkill`, `finesseRush`, `openFieldTackle`, `breakTackle`, `elusiveness` | Lateral quickness: turning at speed, backpedal/shuffle speed, braking, elusiveness. |
| `str` | Strength | Physical | `decel`, `vertical`, `releaseVsPress`, `trafficCatch`, `contestedCatch`, `pressSkill`, `passBlockPower`, `runBlockPower`, `anchor`, `push`, `powerRush`, `shedRate`, `tackleSkill`, `hitPower`, `breakTackle` | Play strength: blocking and rushing power, anchor, breaking and making tackles, fighting through press. |
| `cod` | Change of Direction | Physical | `decel`, `lateralAccel`, `maxTurnRate`, `plantTime`, `cutSkillBase`, `cutSkillShort`, `cutSkillMedium`, `cutSkillDeep`, `breakTackle`, `elusiveness` | Speed retained through cuts and how quickly the plant foot redirects momentum. |
| `sta` | Stamina | Physical | `staminaSusceptibility`, `fatigueRate` | Resistance to fatigue: how little speed, burst and reaction are lost when tired, and how slowly fatigue builds. |
| `awr` | Awareness | Mental | `recognitionTime`, `consistencySigma`, `falseStepProb`, `commErrorProb`, `optionReadSkill`, `hands`, `readTime`, `anticipationLead`, `pocketSense`, `manSkill`, `zoneSkill`, `ballSkill`, `pickupAwareness`, `pursuitAngleSkill` | General football IQ: diagnosis, communication, consistency, pocket feel, option-route reads. |
| `prc` | Play Recognition | Mental | `recognitionTime`, `falseStepProb`, `commErrorProb`, `optionReadSkill`, `zoneSkill`, `routeRecogTime`, `pickupAwareness` | How quickly a player diagnoses what the opponent is doing after the snap. |
| `rea` | Reaction Time | Mental | `reactionTime` | Raw physical reaction delay to a visible stimulus. 99 = 0.18 s, 50 = 0.33 s. |
| `dis` | Discipline | Mental | `consistencySigma`, `falseStepProb`, `commErrorProb` | Resistance to false steps and blown assignments; play-to-play consistency. |
| `rel` | Release | Receiving | `releaseVsPress` | Beating press coverage at the line of scrimmage. |
| `srr` | Short Route Running | Receiving | `cutSkillShort` | Speed retained through breaks on short routes (under ~8 yd). |
| `mrr` | Medium Route Running | Receiving | `cutSkillMedium` | Speed retained through breaks on intermediate routes (~8-14 yd). |
| `drr` | Deep Route Running | Receiving | `cutSkillDeep` | Speed retained through breaks and stems on deep routes (14+ yd: comebacks, deep outs, deep crossers, double moves). |
| `cth` | Catching | Receiving | `hands`, `trafficCatch`, `contestedCatch`, `ballSkill` | Hands: securing a catchable ball; also sets effective catch radius. |
| `cit` | Catch in Traffic | Receiving | `trafficCatch` | Holding on with defenders closing or contact at the catch point. |
| `ctc` | Contested Catch | Receiving | `contestedCatch` | Winning the ball when a defender is also playing it. |
| `thp` | Throw Power | Quarterback | `throwVelMax`, `releaseTime` | Maximum ball velocity. 99 = 26.5 yd/s, 50 = 22 yd/s. |
| `sac` | Short Accuracy | Quarterback | `accSigmaShort` | Aim error on throws of roughly 10 yd. |
| `mac` | Medium Accuracy | Quarterback | `accSigmaMedium` | Aim error on throws of roughly 20 yd. |
| `dac` | Deep Accuracy | Quarterback | `accSigmaDeep` | Aim error on throws of roughly 40 yd. |
| `ant` | Anticipation | Quarterback | `anticipationLead` | How far ahead of a receiver's break the QB can commit to the throw. |
| `pro` | Processing Speed | Quarterback | `releaseTime`, `readTime` | Time needed to evaluate each read; also quickens the release. |
| `pka` | Pocket Awareness | Quarterback | `pocketSense` | Sensing rushers outside the vision cone and moving within the pocket. |
| `tup` | Throw Under Pressure | Quarterback | `pressurePenalty` | How little accuracy degrades with rushers closing. |
| `mcv` | Man Coverage | Coverage | `backpedalSpeedFrac`, `manSkill` | Mirroring a receiver in man: positional error, hip-turn timing, backpedal. |
| `zcv` | Zone Coverage | Coverage | `backpedalSpeedFrac`, `zoneSkill` | Zone landmark discipline, reading the QB, breaking on throws. |
| `prs` | Press | Coverage | `pressSkill` | Jamming and re-routing receivers at the line. |
| `rcv` | Recovery Speed | Coverage | `recoveryBurst` | Burst to close separation after being beaten or when driving on the ball. |
| `bsk` | Ball Skills | Coverage | `ballSkill` | Playing the ball in the air: deflections and interceptions. |
| `rrc` | Route Recognition | Coverage | `routeRecogTime` | Delay before a defender identifies a route break and reacts to it. |
| `pbk` | Pass Blocking | Blocking | `passBlockPower`, `mirrorSkill` | Sustaining a pass block against power and finesse. |
| `rbk` | Run Blocking | Blocking | `runBlockPower`, `push` | Sustaining a block once the ball is thrown; a share of forward push. |
| `anc` | Anchor | Blocking | `anchor` | Holding ground against the bull rush. |
| `ftw` | Footwork | Blocking | `backpedalSpeedFrac`, `shuffleSpeedFrac`, `mirrorSkill` | Mirroring a rusher laterally; kick-slide and shuffle speed. |
| `bwr` | Blocking Awareness | Blocking | `pickupAwareness` | Identifying blitzers, stunts and the most dangerous rusher to pick up. |
| `bsh` | Block Shedding | Pass Rush | `powerRush`, `shedRate` | Rate of disengaging from a block. |
| `pmv` | Power Moves | Pass Rush | `push`, `powerRush` | Bull rush / long-arm effectiveness. |
| `fmv` | Finesse Moves | Pass Rush | `finesseRush` | Speed rush, rip, swim, spin effectiveness. |
| `pur` | Pursuit | Pass Rush | `pursuitAngleSkill`, `openFieldTackle` | Quality of pursuit angles to the ball carrier or QB (shared with Tackling). |
| `tak` | Tackling | Tackling | `tackleSkill`, `tackleRangeFrac` | Finishing a tackle once in range; extends tackle range. |
| `hit` | Hit Power | Tackling | `tackleSkill`, `hitPower` | Force delivered at contact: stops momentum, jars the ball loose at the catch point. |
| `oft` | Open-Field Tackling | Tackling | `openFieldTackle`, `tackleRangeFrac` | Tackling a shifty carrier in space. |

Body measurements (`heightIn`, `weightLb`, `armIn`) feed `reach`, `standingReach`, `jumpReach`, `catchRadius`,
`tackleRange`, `bodyRadius`, `mass`, and the mass factors applied to `anchor`, `push`, `powerRush`, `hitPower`, `breakTackle` (section 6).

## 3. Derived numbers (formula, anchors, where used)

`base = curve(blend)`; the **Modifiers** column is then applied by `derive()`.

### Physical

| `player.d.` | Unit | Blend | @0 | @50 | @99 | Modifiers | Used by | Notes |
|---|---|---|---|---|---|---|---|---|
| `maxSpeed` | yd/s | spd | 6.8 | 8.6 | 10.6 | x topSpeedScale x fatigueSpeedMul x variance.physical | kinematics, pursuit, qbEval projections | Top sprint speed. |
| `accel` | yd/s^2 | acc | 5 | 7.5 | 11.5 | x accelScale x fatigueAccelMul x variance.physical | kinematics | Peak acceleration at low speed; a(v) = accel * (1 - (v/maxSpeed)^accelCurveExp). |
| `decel` | yd/s^2 | 0.5·agi + 0.3·cod + 0.2·str | 6 | 8.5 | 12 | x decelScale x fatigueAccelMul | kinematics, routeRunner (braking into breaks) | Maximum braking deceleration. |
| `lateralAccel` | yd/s^2 | 0.6·agi + 0.4·cod | 4.5 | 6.5 | 10 | x turnScale x fatigueAccelMul | kinematics | Centripetal acceleration available for turning: turn rate = lateralAccel / speed. |
| `maxTurnRate` | rad/s | 0.7·agi + 0.3·cod | 5 | 8 | 13 | none | kinematics | Cap on turn rate at very low speed (pivoting in place). |
| `backpedalSpeedFrac` | frac of maxSpeed | 0.6·agi + 0.2·ftw + 0.1·mcv + 0.1·zcv | 0.45 | 0.58 | 0.72 | none | kinematics (intent.mode = backpedal) | Backpedal speed as a fraction of maxSpeed. For a QB the input is 0.75·agi + 0.25·ftw (`QB_DROP_AGI`, section 11). |
| `shuffleSpeedFrac` | frac of maxSpeed | 0.5·agi + 0.5·ftw | 0.38 | 0.5 | 0.64 | none | kinematics (intent.mode = shuffle), linePlay | Lateral shuffle / kick-slide speed fraction. |
| `plantTime` | s | 0.6·cod + 0.4·agi | 0.36 | 0.22 | 0.1 | x routeBreakPenalty | routeRunner, coverageBrain | Plant-and-redirect time for a sharp 90-degree cut (scale by angle with plantTimeForCut). |
| `cutSkillBase` | 0..1 | 0.7·cod + 0.3·agi | 0 | 0.505 | 1 | none | cutSpeedRetention(angle) with no depth class (defenders, carriers) | Generic cutting skill. (linear 0..1) |
| `cutSkillShort` | 0..1 | 0.45·cod + 0.4·srr + 0.15·agi | 0 | 0.505 | 1 | none | cutSpeedRetention(angle, 'short') | Cutting skill on short routes. (linear 0..1) |
| `cutSkillMedium` | 0..1 | 0.45·cod + 0.4·mrr + 0.15·agi | 0 | 0.505 | 1 | none | cutSpeedRetention(angle, 'medium') | Cutting skill on intermediate routes. (linear 0..1) |
| `cutSkillDeep` | 0..1 | 0.45·cod + 0.4·drr + 0.15·agi | 0 | 0.505 | 1 | none | cutSpeedRetention(angle, 'deep') | Cutting skill on deep routes. (linear 0..1) |
| `vertical` | in | 0.4·acc + 0.3·agi + 0.3·str | 20 | 30 | 41 | none | jumpReach | Vertical leap in inches. |
| `staminaSusceptibility` | x | sta | 1.3 | 1 | 0.55 | none | fatigue multipliers | How strongly fatigue bites; multiplies fatigue x fatigueEffect. |
| `fatigueRate` | 1/s | sta | 0.05 | 0.03 | 0.012 | x fatigueEffect | kinematics (in-play fatigue build-up) | Fatigue gained per second of full-speed sprinting. |

### Mental

| `player.d.` | Unit | Blend | @0 | @50 | @99 | Modifiers | Used by | Notes |
|---|---|---|---|---|---|---|---|---|
| `reactionTime` | s | rea | 0.48 | 0.33 | 0.18 | x reactionTimeScale x fatigueReactMul x variance.reaction | perception (sample delay), every brain | Delay between a visible stimulus and the start of the response. |
| `recognitionTime` | s | 0.7·prc + 0.3·awr | 0.9 | 0.55 | 0.25 | x recognitionDelayScale x fatigueReactMul x variance.reaction | coverageBrain, linePlay, pursuit | Additional time to diagnose the play (pass/run, rotation, screen) beyond raw reaction. |
| `consistencySigma` | sigma | 0.5·dis + 0.5·awr | 0.06 | 0.035 | 0.012 | x varianceScale | world creation (sampleVarianceMul) | Per-play execution standard deviation. |
| `falseStepProb` | prob | 0.6·dis + 0.25·prc + 0.15·awr | 0.45 | 0.2 | 0.03 | x mentalErrorScale, clamped 0..1 | coverageBrain (false steps on stems / play fakes) | Probability of a false step when presented with a deceptive stem or fake. |
| `commErrorProb` | prob | 0.5·awr + 0.3·dis + 0.2·prc | 0.22 | 0.09 | 0.01 | x defCommErrorRate, clamped 0..1 | matchRules / coverageBrain (pass-offs, exchanges) | Probability a coverage hand-off or stunt exchange is blown. |
| `optionReadSkill` | 0..1 | 0.6·awr + 0.4·prc | 0 | 0.505 | 1 | x variance.skill | routeRunner (option routes), qbBrain (pre-snap read vs disguise) | Quality of reading leverage / coverage from what can be seen. (linear 0..1) |

### Receiving

| `player.d.` | Unit | Blend | @0 | @50 | @99 | Modifiers | Used by | Notes |
|---|---|---|---|---|---|---|---|---|
| `releaseVsPress` | 0..1 | 0.6·rel + 0.25·agi + 0.15·str | 0 | 0.505 | 1 | x variance.skill | routeRunner vs pressSkill | Ability to defeat a jam at the line. (linear 0..1) |
| `hands` | 0..1 | 0.85·cth + 0.15·awr | 0 | 0.505 | 1 | ^ catchDifficulty, x variance.skill | catch | Base catch security on a catchable ball. (linear 0..1) |
| `trafficCatch` | 0..1 | 0.75·cit + 0.15·str + 0.1·cth | 0 | 0.505 | 1 | ^ catchDifficulty, x variance.skill | catch (defender within contact range) | Catch security through contact. (linear 0..1) |
| `contestedCatch` | 0..1 | 0.7·ctc + 0.15·str + 0.15·cth | 0 | 0.505 | 1 | ^ catchDifficulty, x variance.skill | catch (defender also playing the ball) | Winning 50/50 balls. (linear 0..1) |

### Quarterback

| `player.d.` | Unit | Blend | @0 | @50 | @99 | Modifiers | Used by | Notes |
|---|---|---|---|---|---|---|---|---|
| `throwVelMax` | yd/s | thp | 18 | 22 | 26.5 | x ballVelocityScale | ball, qbEval (time of flight) | Maximum release velocity. |
| `releaseTime` | s | 0.4·pro + 0.3·agi + 0.3·thp | 0.6 | 0.46 | 0.34 | none | qbBrain (windup) | Time from throw commit to ball release. |
| `readTime` | s | 0.75·pro + 0.25·awr | 0.8 | 0.48 | 0.24 | x qbProcessingScale x fatigueReactMul x variance.reaction | qbBrain | Minimum time spent evaluating one read before progressing. |
| `accSigmaShort` | yd | sac | 1.6 | 0.95 | 0.48 | / throwAccuracyScale / variance.skill | ball (aim error) | Aim-error sigma at 10 yd. |
| `accSigmaMedium` | yd | mac | 2.8 | 1.7 | 0.9 | / throwAccuracyScale / variance.skill | ball (aim error) | Aim-error sigma at 20 yd. |
| `accSigmaDeep` | yd | dac | 7 | 3.6 | 1.8 | / throwAccuracyScale / variance.skill | ball (aim error) | Aim-error sigma at 40 yd. |
| `pressurePenalty` | x | tup | 2 | 1 | 0.25 | x pressureSensitivity | ball / qbBrain: sigma x (1 + pressurePenalty x pressure) | Fractional aim-error increase at full pressure (pressure 0..1). |
| `anticipationLead` | s | 0.8·ant + 0.2·awr | 0 | 0.15 | 0.5 | x anticipationScale | qbBrain / qbEval | How long before the break the QB may commit to a throw. |
| `pocketSense` | 0..1 | 0.7·pka + 0.3·awr | 0 | 0.505 | 1 | x variance.skill | qbBrain (pressure detection outside vision cone, step-up / escape) | Feel for pressure. (linear 0..1) |

### Coverage

| `player.d.` | Unit | Blend | @0 | @50 | @99 | Modifiers | Used by | Notes |
|---|---|---|---|---|---|---|---|---|
| `manSkill` | 0..1 | 0.7·mcv + 0.15·agi + 0.15·awr | 0 | 0.505 | 1 | x variance.skill | coverageBrain (man tracking error, hip-turn timing) | Man-coverage technique. (linear 0..1) |
| `zoneSkill` | 0..1 | 0.7·zcv + 0.15·awr + 0.15·prc | 0 | 0.505 | 1 | x variance.skill | coverageBrain / matchRules (landmark discipline, QB-eye reads) | Zone technique. (linear 0..1) |
| `pressSkill` | 0..1 | 0.65·prs + 0.2·str + 0.15·agi | 0 | 0.505 | 1 | x variance.skill | coverageBrain vs releaseVsPress | Jam / re-route effectiveness. (linear 0..1) |
| `recoveryBurst` | x accel | 0.8·rcv + 0.2·acc | 1 | 1.12 | 1.45 | none (also exposed as closeBurst) | coverageBrain / kinematics when trailing or breaking on the ball | Acceleration multiplier while recovering or driving on a throw. |
| `ballSkill` | 0..1 | 0.65·bsk + 0.2·cth + 0.15·awr | 0 | 0.505 | 1 | x variance.skill | catch / ball (tips, PBU, INT) | Playing the ball in the air. (linear 0..1) |
| `routeRecogTime` | s | 0.7·rrc + 0.3·prc | 0.75 | 0.42 | 0.16 | x recognitionDelayScale x fatigueReactMul x variance.reaction | coverageBrain / matchRules | Delay before a defender identifies a route break (added to reactionTime). |

### Blocking

| `player.d.` | Unit | Blend | @0 | @50 | @99 | Modifiers | Used by | Notes |
|---|---|---|---|---|---|---|---|---|
| `passBlockPower` | 0..1 | 0.6·pbk + 0.4·str | 0 | 0.505 | 1 | x blockStrengthScale x variance.skill | linePlay | Pass-block contest strength. (linear 0..1) |
| `runBlockPower` | 0..1 | 0.7·rbk + 0.3·str | 0 | 0.505 | 1 | x blockStrengthScale x variance.skill | linePlay (how long a block is sustained after the throw) | Drive-block strength: staying on a defender once the ball is out. (linear 0..1) |
| `anchor` | 0..1 | 0.7·anc + 0.3·str | 0 | 0.505 | 1 | x lineMassFactor x blockStrengthScale x variance.skill | linePlay vs powerRush | Resistance to being driven back. (linear 0..1) |
| `mirrorSkill` | 0..1 | 0.65·ftw + 0.25·agi + 0.1·pbk | 0 | 0.505 | 1 | x variance.skill | linePlay vs finesseRush | Staying square to a rusher laterally. (linear 0..1) |
| `pickupAwareness` | 0..1 | 0.7·bwr + 0.2·awr + 0.1·prc | 0 | 0.505 | 1 | x variance.skill | linePlay (blitz / stunt pickup, check-release) | Identifying the right rusher. (linear 0..1) |
| `push` | 0..1 | 0.7·str + 0.15·rbk + 0.15·pmv | 0 | 0.505 | 1 | x lineMassFactor | linePlay / kinematics body collisions | Raw shoving strength in a body-on-body contest. (linear 0..1) |

### Pass Rush

| `player.d.` | Unit | Blend | @0 | @50 | @99 | Modifiers | Used by | Notes |
|---|---|---|---|---|---|---|---|---|
| `powerRush` | 0..1 | 0.55·pmv + 0.35·str + 0.1·bsh | 0 | 0.505 | 1 | x lineMassFactor x rushWinRateScale x variance.skill | linePlay vs anchor / passBlockPower | Bull-rush strength. (linear 0..1) |
| `finesseRush` | 0..1 | 0.55·fmv + 0.25·acc + 0.2·agi | 0 | 0.505 | 1 | x rushWinRateScale x variance.skill | linePlay vs mirrorSkill | Speed / finesse rush strength. (linear 0..1) |
| `shedRate` | 1/s | 0.75·bsh + 0.25·str | 0.15 | 0.45 | 1.1 | x rushWinRateScale | linePlay | Rate of disengagement when winning the leverage contest. |
| `pursuitAngleSkill` | 0..1 | 0.7·pur + 0.3·awr | 0 | 0.505 | 1 | x variance.skill | pursuit, linePlay (rush track to QB) | Fraction of the ideal intercept lead a pursuer actually takes. (linear 0..1) |

### Tackling

| `player.d.` | Unit | Blend | @0 | @50 | @99 | Modifiers | Used by | Notes |
|---|---|---|---|---|---|---|---|---|
| `tackleSkill` | 0..1 | 0.7·tak + 0.2·str + 0.1·hit | 0 | 0.505 | 1 | ^ tackleDifficulty, x variance.skill | pursuit.resolveTackles, linePlay (sack) | Finishing a tackle in close quarters. (linear 0..1) |
| `openFieldTackle` | 0..1 | 0.7·oft + 0.2·agi + 0.1·pur | 0 | 0.505 | 1 | ^ tackleDifficulty, x variance.skill | pursuit.resolveTackles | Tackling in space vs elusiveness. (linear 0..1) |
| `hitPower` | 0..1 | 0.6·hit + 0.4·str | 0 | 0.505 | 1 | x skillMassFactor | pursuit (momentum stop), catch (jarring hit) | Force of a hit. (linear 0..1) |
| `tackleRangeFrac` | frac of reach | 0.5·tak + 0.5·oft | 0.7 | 0.85 | 1 | tackleRange = reach x frac | pursuit.resolveTackles | Usable share of arm reach when tackling. |

### Ball Carrier

| `player.d.` | Unit | Blend | @0 | @50 | @99 | Modifiers | Used by | Notes |
|---|---|---|---|---|---|---|---|---|
| `breakTackle` | 0..1 | 0.55·str + 0.2·agi + 0.15·acc + 0.1·cod | 0 | 0.505 | 1 | x skillMassFactor x variance.skill | pursuit.resolveTackles vs tackleSkill / hitPower | Running through contact. (linear 0..1) |
| `elusiveness` | 0..1 | 0.5·agi + 0.35·cod + 0.15·acc | 0 | 0.505 | 1 | x variance.skill | carrier / pursuit.resolveTackles vs openFieldTackle | Making a tackler miss. (linear 0..1) |

### Composite / body fields also on `player.d`

| `player.d.` | Formula |
|---|---|
| `mass` | `weightLb` (lb) |
| `heightIn`, `armIn` | clamped body measurements |
| `reach` | `(armIn + 0.12·heightIn) / 36` yd — horizontal reach radius (6'0", 32" arms → 1.13 yd) |
| `standingReach` | `(0.86·heightIn + armIn) / 36` yd — overhead reach, feet on the ground |
| `jumpReach` | `standingReach + vertical/36` yd — highest point a player can touch the ball |
| `bodyRadius` | `0.32 + 0.0009·(weightLb − 180)` yd — collision radius |
| `catchRadius` | `reach · (0.8 + 0.25·hands)` yd |
| `tackleRange` | `reach · tackleRangeFrac` yd |
| `lineMassFactor` | `clamp(√(weightLb/300), 0.7, 1.25)` |
| `skillMassFactor` | `clamp(√(weightLb/230), 0.7, 1.25)` |
| `closeBurst` | alias of `recoveryBurst` (contract name) |
| `routeRecogDelay` | alias of `routeRecogTime` |
| `accuracySigma` | `{ short, medium, deep }` = `accSigmaShort/Medium/Deep` |
| `fatigue`, `fatigueSpeedMul`, `fatigueAccelMul`, `fatigueReactMul` | the fatigue level used and its multipliers (section 5) |
| `accelCurveExp`, `routeBreakPenalty` | copies of the params used by the function fields |
| `cutSpeedRetention(angleRad, depthClass)` | section 4.1 |
| `turnRateAtSpeed(v)` | section 4.2 |
| `accelAtSpeed(v)` | section 4.3 |
| `accuracySigmaAt(distYd)` | section 4.4 |

The four function fields are closures over the numbers on `d`; `JSON.stringify(d)` simply omits them. Equivalent
module-level functions taking `d` are exported (`cutSpeedRetention(d, …)`, `turnRateAtSpeed(d, v)`, `accelAtSpeed(d, v)`, `accuracySigmaAt(d, dist)`).

## 4. Shaped formulas

### 4.1 Speed retained through a cut — `cutRetention(q, angle, penalty)`

```
sev       = (1 − cos angle) / 2                 0 straight · 0.5 at 90° · 1 at a full reversal
loss      = sev^(0.6 + 0.95·q²) · (0.99 − 0.11·q²) · routeBreakPenalty
retention = clamp(1 − loss, 0.03, 1)
```

`q` is the cutting skill for the route depth class: `cutSkillShort` (uses `srr`), `cutSkillMedium` (`mrr`), `cutSkillDeep` (`drr`),
each `0.45·cod + 0.40·route-running + 0.15·agi`, or `cutSkillBase` (`0.7·cod + 0.3·agi`) when no class is given
(defenders, ball carriers). `routeDepthClass(depthYd)`: < 8 yd short, < 14 yd medium, else deep.
Nobody turns 90° at full speed: even q = 1 keeps only 70 %. Poor route runners lose far more on sharp cuts (Integrity rule 3):

| q | 30° | 45° | 90° | 135° | 180° |
|---|---|---|---|---|---|
| 0 | 0.80 | 0.69 | 0.35 | 0.10 | 0.03 |
| 0.25 | 0.83 | 0.72 | 0.38 | 0.11 | 0.03 |
| 0.5 | 0.90 | 0.81 | 0.46 | 0.16 | 0.04 |
| 0.65 | 0.94 | 0.86 | 0.53 | 0.19 | 0.06 |
| 0.8 | 0.96 | 0.91 | 0.60 | 0.24 | 0.08 |
| 0.9 | 0.98 | 0.94 | 0.65 | 0.27 | 0.10 |
| 1 | 0.99 | 0.96 | 0.70 | 0.31 | 0.12 |

The plant itself costs time: `plantTime` is the 90° reference; `plantTimeForCut(plantTime, angle) = plantTime · min(2, angle / 90°)`.
"Round"/"speed" cuts are modelled by the route runner as a sequence of smaller angles.

### 4.2 Turning — `turnRate(lateralAccel, maxTurnRate, v)`

`turn rate = min(maxTurnRate, lateralAccel / |v|)` rad/s — a centripetal-acceleration limit, so turning radius grows with v².
An agility-80 player at 9.8 yd/s turns at ≈ 0.85 rad/s (radius ≈ 11.5 yd).

### 4.3 Acceleration curve — `accelAt(accel, maxSpeed, n, v)`

`a(v) = accel · (1 − (v / maxSpeed)^n)`, `n = accelCurveExp` (default 2 → `v(t) = maxSpeed · tanh(accel·t / maxSpeed)`).
Integrated 40-yard dash from a standing start (spd = acc = rating):

| rating | maxSpeed | accel | 40-yd time |
|---|---|---|---|
| 50 | 8.60 | 7.50 | 5.45 s |
| 60 | 9.00 | 8.23 | 5.20 s |
| 70 | 9.40 | 9.00 | 4.98 s |
| 80 | 9.81 | 9.82 | 4.77 s |
| 90 | 10.22 | 10.69 | 4.57 s |
| 99 | 10.60 | 11.50 | 4.41 s |

### 4.4 Throw accuracy by distance — `sigmaAtDistance(short, medium, deep, dist)`

Aim-error standard deviation in yards at the target point, piecewise-linear through `(0, 0.35·short) (10, short) (20, medium) (40, deep)`;
past 40 yd it keeps growing at `max((deep − medium)/20, deep/40)` per yard. Under pressure the thrower multiplies it by
`1 + pressurePenalty · pressure` (pressure 0..1).

| QB | σ@10 | σ@20 | σ@40 | pressurePenalty | readTime | releaseTime | throwVelMax | anticipationLead |
|---|---|---|---|---|---|---|---|---|
| qb_pocket | 0.31 | 0.60 | 1.56 | 0.43 | 0.29 | 0.38 | 25.7 | 0.38 |
| qb_field_general | 0.29 | 0.57 | 1.71 | 0.35 | 0.25 | 0.37 | 24.9 | 0.47 |
| qb_scrambler | 0.40 | 0.76 | 1.79 | 0.52 | 0.35 | 0.38 | 25.5 | 0.28 |
| qb_gunslinger | 0.40 | 0.64 | 1.27 | 0.46 | 0.33 | 0.38 | 26.4 | 0.35 |

## 5. Fatigue and per-play variance

```
e = clamp(fatigue, 0, 1) · fatigueEffect · staminaSusceptibility(sta)      (sta 0 → 1.30, 50 → 1.00, 99 → 0.55)
maxSpeed            × max(0.5, 1 − 0.10·e)
accel, decel, lateralAccel × max(0.4, 1 − 0.18·e)
reactionTime, recognitionTime, routeRecogTime, readTime × (1 + 0.25·e)
```

`fatigue` comes from `opts.fatigue`, else `player.fatigue`, else 0 (`situation.fatigue` is passed by world creation).
`fatigueRate` (sta 0 → 0.05 /s, 50 → 0.03, 99 → 0.012, × fatigueEffect) is the in-play build-up per second of full sprint.

Per-play execution variance — `sampleVarianceMul(rng, attrs, params, amounts)` — always consumes exactly 6 draws:

```
σ        = consistencySigma = curve(0.5·dis + 0.5·awr; 0.06, 0.035, 0.012) · varianceScale
physical = clamp(1 + σ·aP·g₁, 0.88, 1.08)        → maxSpeed, accel
reaction = clamp(1 + 2.5·σ·aR·g₂, 0.70, 1.60)    → reactionTime, recognitionTime, routeRecogTime, readTime
skill    = clamp(1 + 1.5·σ·aE·g₃, 0.80, 1.15)    → every "× variance.skill" number; aim sigmas are divided by it
a* = PlayConfig.variance.{performance, reaction, execution} / 0.5        g = rngGauss(world.rng)
```

The draws are execution variance sampled at world creation (contract rule 0.2a): they perturb physical capability,
never an outcome. Disciplined, aware players are more consistent.

## 6. Mass factors

`massFactor(w, ref) = clamp(√(w/ref), 0.7, 1.25)`. Line contests use ref 300 lb (`anchor`, `push`, `powerRush`);
open-field collisions use ref 230 lb (`hitPower`, `breakTackle`). A 335-lb nose tackle anchors 1.06×; a 190-lb corner hits 0.91×.
These numbers are nominally 0..1 but may exceed 1 for heavy elite players — consumers compare them as ratios/differences.

## 7. Coaching-Lab parameters

`[derive]` parameters are applied inside `derive()` exactly as the Modifiers column states. The rest are consumed by the named sim module.

| Key | Label | Group | Min | Max | Step | Default | Effect |
|---|---|---|---|---|---|---|---|
| `topSpeedScale` | Top-speed scale | Movement | 0.7 | 1.3 | 0.01 | 1 | [derive] Multiplies every player's maximum speed (yd/s). |
| `accelScale` | Acceleration scale | Movement | 0.5 | 1.6 | 0.01 | 1 | [derive] Multiplies peak acceleration (yd/s^2) from a standing start. |
| `accelCurveExp` | Acceleration curve shape | Movement | 1 | 4 | 0.1 | 2 | [derive] Exponent n in a(v) = accel * (1 - (v/maxSpeed)^n). 1 = exponential approach to top speed; higher holds acceleration longer. |
| `decelScale` | Deceleration scale | Movement | 0.5 | 1.6 | 0.01 | 1 | [derive] Multiplies braking deceleration (yd/s^2). |
| `turnScale` | Turning / lateral agility scale | Movement | 0.5 | 1.6 | 0.01 | 1 | [derive] Multiplies lateral acceleration; turn rate = lateralAccel / speed. |
| `routeBreakPenalty` | Route-break speed penalty | Movement | 0 | 2 | 0.05 | 1 | [derive] Scales the speed lost through cuts and the plant time. 0 = free cuts, 2 = double loss. |
| `contactSlowdown` | Contact / collision slowdown | Movement | 0 | 1 | 0.05 | 0.5 | Fraction of speed removed per second while bodies overlap (kinematics collisions). |
| `reactionTimeScale` | Reaction-time scale | Reaction & Recognition | 0.25 | 3 | 0.05 | 1 | [derive] Multiplies every player's physical reaction time (s). |
| `recognitionDelayScale` | Coverage recognition delay scale | Reaction & Recognition | 0.25 | 3 | 0.05 | 1 | [derive] Multiplies play-recognition and route-recognition delays (s). |
| `defCommErrorRate` | Defensive communication error rate | Reaction & Recognition | 0 | 5 | 0.1 | 1 | [derive] Multiplier on the attribute-derived probability of a blown pass-off / coverage exchange. |
| `mentalErrorScale` | False-step / bite rate | Reaction & Recognition | 0 | 5 | 0.1 | 1 | [derive] Multiplier on the attribute-derived probability of a false step on a fake or route stem. |
| `zoneBreakAggression` | Zone break aggression | Reaction & Recognition | 0 | 1 | 0.05 | 0.5 | How early zone defenders leave their landmark to drive on a threatening receiver (coverageBrain). |
| `qbProcessingScale` | QB processing time scale | Quarterback | 0.25 | 3 | 0.05 | 1 | [derive] Multiplies the time the QB needs per read (s). |
| `throwAccuracyScale` | Throw accuracy scale | Quarterback | 0.25 | 4 | 0.05 | 1 | [derive] Divides the aim-error sigma (yd). 2 = twice as accurate. |
| `pressureSensitivity` | Pressure sensitivity | Quarterback | 0 | 3 | 0.05 | 1 | [derive] Scales how much pocket pressure inflates aim error (and feeds QB decision urgency). |
| `anticipationScale` | Anticipation window scale | Quarterback | 0 | 2.5 | 0.05 | 1 | [derive] Scales how far ahead of a receiver's break the QB may commit to a throw (s). |
| `qbVisionHalfAngleDeg` | QB vision cone half-angle | Quarterback | 10 | 90 | 1 | 32 | Half-angle (degrees) of the cone in which the QB perceives defenders at full fidelity (qbBrain). |
| `qbRiskScale` | QB risk tolerance scale | Quarterback | 0.25 | 3 | 0.05 | 1 | Multiplies the interception-risk threshold the QB accepts before rejecting a read (qbEval). |
| `ballVelocityScale` | Ball velocity scale | Ball Physics | 0.6 | 1.5 | 0.01 | 1 | [derive] Multiplies maximum throw velocity (yd/s). |
| `gravity` | Gravity | Ball Physics | 5 | 16 | 0.025 | 10.725 | Gravitational acceleration in yd/s^2 (9.807 m/s^2 = 10.725 yd/s^2). Used by ball flight. |
| `airDrag` | Air drag | Ball Physics | 0 | 0.05 | 0.001 | 0.003 | Quadratic drag coefficient k (1/yd): a_drag = -k * |v| * v. Used by ball flight. |
| `windEffect` | Wind effect scale | Ball Physics | 0 | 3 | 0.05 | 1 | Multiplies the influence of situation.weather wind on ball flight. |
| `tipReachScale` | Tip / deflection reach scale | Ball Physics | 0.5 | 1.5 | 0.01 | 1 | Multiplies defenders' effective reach when the ball passes near them (ball / catch). |
| `catchDifficulty` | Catch difficulty | Catch & Tackle | 0.25 | 3 | 0.05 | 1 | [derive] Exponent applied to 0..1 catching skills (skill^difficulty). >1 makes every catch harder. |
| `tackleDifficulty` | Tackle difficulty | Catch & Tackle | 0.25 | 3 | 0.05 | 1 | [derive] Exponent applied to 0..1 tackling skills (skill^difficulty). >1 produces more missed tackles. |
| `rushWinRateScale` | Pass-rush win-rate scale | Line Play | 0.25 | 3 | 0.05 | 1 | [derive] Multiplies rusher power / finesse / shed rate. |
| `blockStrengthScale` | Block strength scale | Line Play | 0.25 | 3 | 0.05 | 1 | [derive] Multiplies blocker pass-block power, run-block power and anchor. |
| `sackRange` | Sack contact range | Line Play | 0.4 | 2 | 0.05 | 1 | Multiplies the rusher tackle range used for QB contact (linePlay). |
| `fatigueEffect` | Fatigue effect | Fatigue & Variance | 0 | 3 | 0.05 | 1 | [derive] Scales how strongly fatigue (0..1) reduces speed, acceleration and reaction; Stamina resists it. |
| `varianceScale` | Performance variance scale | Fatigue & Variance | 0 | 4 | 0.05 | 1 | [derive] Multiplies each player's per-play execution sigma (discipline/awareness-derived). |
| `perceptionNoise` | Perception noise | Perception | 0 | 2 | 0.05 | 1 | Scales distance-dependent error on perceived opponent velocity (perception.js). |

`catchDifficulty` / `tackleDifficulty` act as exponents (`skill^difficulty`) so the result stays in 0..1 at any setting.

## 8. Archetype reference values

Fresh (fatigue 0), default params, no variance.

| Archetype | Pos | Ht/Wt | maxSpeed | accel | lateralAccel | reaction | cut 90° | key numbers |
|---|---|---|---|---|---|---|---|---|
| `qb_pocket` Pocket Passer | QB | 77"/228 | 9.08 | 8.53 | 7.07 | 0.232 | 0.50 | throwVelMax 25.65, readTime 0.29, accSigmaMedium 0.60, pocketSense 0.92 |
| `qb_field_general` Field General | QB | 75"/220 | 9.24 | 8.84 | 7.46 | 0.214 | 0.53 | throwVelMax 24.90, readTime 0.25, accSigmaMedium 0.57, pocketSense 0.93 |
| `qb_scrambler` Scrambler | QB | 74"/212 | 10.10 | 10.60 | 9.14 | 0.220 | 0.64 | throwVelMax 25.46, readTime 0.35, accSigmaMedium 0.76, pocketSense 0.78 |
| `qb_gunslinger` Gunslinger | QB | 76"/232 | 9.32 | 9.00 | 7.54 | 0.226 | 0.53 | throwVelMax 26.41, readTime 0.33, accSigmaMedium 0.64, pocketSense 0.75 |
| `rb_power` Power Back | RB | 72"/232 | 10.02 | 10.34 | 8.31 | 0.238 | 0.53 | elusiveness 0.79, breakTackle 0.86, passBlockPower 0.71, pickupAwareness 0.65 |
| `rb_speed` Speed Back | RB | 70"/198 | 10.43 | 11.23 | 9.43 | 0.220 | 0.59 | elusiveness 0.94, breakTackle 0.72, passBlockPower 0.51, pickupAwareness 0.56 |
| `rb_receiving` Receiving Back | RB | 70"/205 | 10.22 | 10.78 | 9.43 | 0.220 | 0.63 | elusiveness 0.93, breakTackle 0.73, passBlockPower 0.57, pickupAwareness 0.70 |
| `rb_passpro` Pass-Pro Back | RB | 71"/224 | 10.02 | 10.34 | 8.45 | 0.226 | 0.54 | elusiveness 0.81, breakTackle 0.82, passBlockPower 0.82, pickupAwareness 0.90 |
| `fb_lead` Lead Fullback | FB | 73"/248 | 9.65 | 9.66 | 7.54 | 0.244 | 0.48 | runBlockPower 0.89, passBlockPower 0.80, breakTackle 0.85 |
| `wr_deep` Deep Threat | WR | 72"/190 | 10.52 | 11.23 | 9.00 | 0.214 | 0.62 | releaseVsPress 0.79, hands 0.82, contestedCatch 0.72, jumpReach 3.64 |
| `wr_possession` Possession Receiver | WR | 74"/212 | 10.06 | 10.34 | 8.81 | 0.226 | 0.63 | releaseVsPress 0.82, hands 0.94, contestedCatch 0.86, jumpReach 3.70 |
| `wr_slot` Slot Receiver | WR | 70"/188 | 10.22 | 11.14 | 9.75 | 0.202 | 0.67 | releaseVsPress 0.78, hands 0.89, contestedCatch 0.67, jumpReach 3.56 |
| `wr_technician` Route Technician | WR | 72"/198 | 10.22 | 10.87 | 9.61 | 0.208 | 0.68 | releaseVsPress 0.87, hands 0.91, contestedCatch 0.77, jumpReach 3.63 |
| `wr_x_iso` X-Iso Big Body | WR | 76"/226 | 10.18 | 10.34 | 8.39 | 0.232 | 0.60 | releaseVsPress 0.90, hands 0.90, contestedCatch 0.95, jumpReach 3.79 |
| `te_receiving` Receiving TE | TE | 77"/245 | 10.02 | 10.17 | 8.39 | 0.238 | 0.60 | hands 0.88, contestedCatch 0.86, passBlockPower 0.64, runBlockPower 0.64 |
| `te_blocking` Blocking TE | TE | 78"/268 | 9.56 | 9.33 | 7.41 | 0.251 | 0.50 | hands 0.71, contestedCatch 0.68, passBlockPower 0.85, runBlockPower 0.91 |
| `te_balanced` Balanced TE | TE | 77"/255 | 9.81 | 9.82 | 7.96 | 0.244 | 0.56 | hands 0.81, contestedCatch 0.79, passBlockPower 0.75, runBlockPower 0.79 |
| `ol_lt_passpro` Pass-Pro Tackle | OL | 78"/315 | 8.92 | 8.84 | 7.36 | 0.226 | 0.52 | passBlockPower 0.92, anchor 0.89, mirrorSkill 0.89, pickupAwareness 0.90 |
| `ol_tackle_mauler` Mauler Tackle | OL | 78"/330 | 8.76 | 8.38 | 6.72 | 0.251 | 0.47 | passBlockPower 0.86, anchor 0.98, mirrorSkill 0.72, pickupAwareness 0.79 |
| `ol_guard_passpro` Pass-Pro Guard | OL | 76"/312 | 8.68 | 8.53 | 6.97 | 0.232 | 0.49 | passBlockPower 0.90, anchor 0.92, mirrorSkill 0.82, pickupAwareness 0.88 |
| `ol_guard_mauler` Mauler Guard | OL | 76"/328 | 8.60 | 8.38 | 6.60 | 0.251 | 0.46 | passBlockPower 0.86, anchor 1.01, mirrorSkill 0.69, pickupAwareness 0.77 |
| `ol_center_passpro` Pass-Pro Center | OL | 75"/302 | 8.68 | 8.53 | 7.09 | 0.226 | 0.50 | passBlockPower 0.88, anchor 0.87, mirrorSkill 0.82, pickupAwareness 0.97 |
| `ol_center_mauler` Mauler Center | OL | 75"/318 | 8.60 | 8.38 | 6.72 | 0.244 | 0.47 | passBlockPower 0.85, anchor 0.97, mirrorSkill 0.71, pickupAwareness 0.87 |
| `de_speed` Speed Rusher | DE | 76"/252 | 10.02 | 10.78 | 8.77 | 0.205 | 0.62 | powerRush 0.69, finesseRush 0.93, shedRate 0.82, tackleSkill 0.80 |
| `de_power` Power Rusher | DE | 77"/278 | 9.65 | 9.82 | 7.63 | 0.232 | 0.54 | powerRush 0.91, finesseRush 0.72, shedRate 0.97, tackleSkill 0.88 |
| `dt_nose` Nose Tackle | DT | 74"/335 | 8.92 | 8.69 | 6.48 | 0.244 | 0.45 | powerRush 0.97, finesseRush 0.52, shedRate 0.94, anchor 0.76 |
| `dt_3tech` 3-Technique | DT | 75"/298 | 9.40 | 9.99 | 7.57 | 0.214 | 0.53 | powerRush 0.88, finesseRush 0.83, shedRate 0.96, anchor 0.55 |
| `olb_edge` Edge OLB | OLB | 76"/255 | 10.02 | 10.51 | 8.54 | 0.220 | 0.60 | finesseRush 0.87, powerRush 0.75, zoneSkill 0.66, tackleSkill 0.84 |
| `olb_coverage` Coverage OLB | OLB | 74"/235 | 10.06 | 10.43 | 8.75 | 0.220 | 0.62 | finesseRush 0.71, powerRush 0.55, zoneSkill 0.83, tackleSkill 0.80 |
| `ilb_mike` Mike Thumper | ILB | 74"/248 | 9.81 | 9.99 | 7.96 | 0.226 | 0.56 | zoneSkill 0.77, manSkill 0.64, recognitionTime 0.29, tackleSkill 0.95 |
| `ilb_coverage` Coverage LB | ILB | 73"/232 | 10.10 | 10.51 | 8.86 | 0.214 | 0.63 | zoneSkill 0.87, manSkill 0.81, recognitionTime 0.31, tackleSkill 0.82 |
| `cb_press` Press-Man Corner | CB | 73"/198 | 10.35 | 10.96 | 9.28 | 0.208 | 0.66 | manSkill 0.93, zoneSkill 0.78, pressSkill 0.91, recoveryBurst 1.39, ballSkill 0.77, routeRecogTime 0.23 |
| `cb_zone` Zone Corner | CB | 72"/192 | 10.22 | 10.78 | 9.17 | 0.214 | 0.65 | manSkill 0.82, zoneSkill 0.94, pressSkill 0.67, recoveryBurst 1.35, ballSkill 0.87, routeRecogTime 0.19 |
| `cb_slot` Slot / Nickel Corner | CB | 70"/190 | 10.22 | 11.05 | 9.67 | 0.202 | 0.68 | manSkill 0.91, zoneSkill 0.87, pressSkill 0.74, recoveryBurst 1.38, ballSkill 0.77, routeRecogTime 0.21 |
| `s_free` Free Safety (Center Fielder) | S | 72"/200 | 10.31 | 10.78 | 9.06 | 0.214 | 0.64 | zoneSkill 0.95, manSkill 0.80, ballSkill 0.90, hitPower 0.58, openFieldTackle 0.80 |
| `s_box` Box / Strong Safety | S | 73"/215 | 10.06 | 10.43 | 8.45 | 0.226 | 0.60 | zoneSkill 0.83, manSkill 0.75, ballSkill 0.71, hitPower 0.88, openFieldTackle 0.84 |
| `s_hybrid` Hybrid Safety | S | 72"/208 | 10.18 | 10.69 | 8.90 | 0.217 | 0.63 | zoneSkill 0.87, manSkill 0.86, ballSkill 0.80, hitPower 0.70, openFieldTackle 0.86 |

"cut 90°" uses the medium route class for WR/TE/RB/FB and the generic (cod + agi) class otherwise.

## 9. Honest simplifications

- Top speeds follow the contract anchors (99 → 10.6 yd/s). Real peak GPS speeds are a little higher; the acceleration curve is tuned so 40-yard times stay realistic.
- One reaction-time number per player; stimulus-specific delays are built by the brains as `reactionTime + recognitionTime` or `+ routeRecogTime`.
- Fatigue is a single 0..1 scalar; there is no separate aerobic/anaerobic model.
- Mass affects strength contests through a square-root factor rather than a full momentum simulation here; momentum (`mass × velocity`) is available to the contact resolvers.
- `rbk` (run blocking) matters in a pass-only simulator through `runBlockPower` - how long a blocker stays on his man once the ball is thrown (linePlay: let-go time = his reaction + clamp(SUSTAIN_BASE + SUSTAIN_POWER x runBlockPower x fatigue - SUSTAIN_SHED x the rusher's shedRate, 0, SUSTAIN_MAX) s), which keeps rushers out of the pursuit - and a 15% share of `push`. There are no drive blocks, screens or downfield blocks in this simulator; the measured effect on yards after the catch is close to zero (see `notes/phase2-audit.md`, finding 30).

## 10. Phase 4 additions (quarterback perception, escape, rush angle)

| constant | file | value | meaning |
|---|---|---|---|
| `MISREAD_WINDOW_YD` | qbEval | 3.0 | sigma (yd) of his error on a window's projected separation, x `(1 - optionReadSkill)^1.5`; one draw per look |
| `MISREAD_LANE_YD` | qbEval | 2.4 | a lane closed by less than this x `(1 - skill)^1.5` x \|N(0,1)\| is judged open |
| `WAIT_CARRY_TAU` | qbEval | 0.6 s | how much of the wait for a route's break a defender is assumed to keep moving for |
| `PUMP_LATEST_FRAC` / `PUMP_LATEST_SKILL` | qbBrain | 0.35 / 0.5 | he can pull the ball down while at least 0.35 + 0.5 x (0.55 - skill) of the motion is still to come (stock QB 0.19: later for better readers) |
| `PUMP_RISK_MUL` / `PUMP_RISK_SKILL` | qbBrain | 2 / 1.0 | he pulls it down when his estimate passes (2 + (0.55 - skill)) x the risk he accepts |
| `RELEASE_BAIL_MIN` / `RELEASE_BAIL_EXTRA` | qbBrain | 0.4 / 1.6 | at the release he wastes the ball when his estimate is above 0.4 and above (pump multiple + 1.6) x accepted |
| `ESCAPE_LOOK_SEC`, `ESCAPE_ACCEL_TAU`, `ESCAPE_PURSUIT_SPEED`, `ESCAPE_REACH_YD` | qbBrain | 1.25 s, 0.45 s, 8 yd/s, 1.1 yd | the race he runs in his head: his distance after t (exponential acceleration to his top speed) against each perceived defender's (speed x t + reach) |
| `ESCAPE_MARGIN_SEC` | qbBrain | 0.4 s | he looks to escape when the free rusher's ETA is inside release time + this, after recognition time |
| `SCRAMBLE_MAX_DEPTH`, `SCRAMBLE_MAX_SEC` | qbBrain | 12 yd, 4 s | no lane deeper than this behind the line; after this long behind the line he throws it away or turns upfield |
| `BLIND_SIDE_SEE_ANGLE`, `BLIND_SIDE_FIELD_ANGLE` | qbBrain | 0.85, 0.3 rad | left of his eyes by more than the first AND left of straight downfield by more than the second = not seen |
| `BLIND_FEEL_BASE`, `BLIND_FEEL_GAIN` | qbBrain | 1.0, 2.5 yd | unseen rusher is felt inside base + gain x pocketSense |
| `RUSH_LEAD_MAX_SEC`, `RUSH_LEAD_POCKET_SEC`, `RUSH_LEAD_RUN_SPEED` | linePlay | 1.0 s, 0.6 s, 5 yd/s | free rusher aims pursuitAngleSkill x min(intercept time, cap) ahead of the QB he observes; the smaller cap while the QB moves slower than 5 yd/s |
| `BAT_POP_FULL_SPEED` | catch | 14 yd/s | a batted ball pops up 2 yd/s x min(1, ball speed / 14) |

Scramble decision: lane score = `min(margin, 3) + 0.9 x cos(lane) - 0.08 x |lane angle|`; he goes when the best
lane's margin is at least `0.25 + clamp01((9 - maxSpeed) / 2)` s (a slow quarterback needs a full extra second).

## 11. Final-pass additions (end of Phase 4)

| constant | file | value | meaning |
|---|---|---|---|
| `ENGAGED_REACH_FRAC` | catch | 0.8 | a defender locked in a block gets a hand up to 0.8 x his standing reach (a free pass rusher with his hands up: all of it). Was 0.95 |
| (lane scan, locked defender) | qbEval | `ENGAGED_REACH_FRAC - 0.03` | the height the quarterback credits a blocked rusher with when he checks the lane: just under what the catch model gives him, so the two agree |
| `RUSHER_INT_SHARE` | qbEval | 0.2 | share of the lane interception risk the quarterback keeps when the man in the lane is a rusher within `RUSHER_DEPTH_YD` of the line: a lineman bats a ball down far more often than he catches it |
| `MISREAD_LANE_YD` (changed) | qbEval | 2.4 | the lane error is now signed: one draw x 2.4 x `(1 - skill)^1.5` yd is added to the lane margin, so a poor reader both throws into lanes that are closed and holds the ball on lanes that are open. Before, the error could only open a lane |
| `SIGMA_BELIEF_CAP` | qbEval | 1.5 | the scatter the quarterback believes he has is at most 1.5 x the scatter of a rating-50 passer at that distance (with the same pressure, platform and throw-type multipliers). The ball still flies with his real scatter (`accuracySigmaAt`); only his estimate is capped, so an inaccurate quarterback throws and misses instead of refusing every throw |
| `SLOW_READER_DWELL` | qbBrain | 0.8 | time on a read is multiplied by `1 + 0.8 x s x sqrt(s)`, `s = 1 - optionReadSkill`. A slow processor stays on each read longer |
| `QB_DROP_AGI` | attributes | 0.75 | a quarterback's `backpedalSpeedFrac` (his drop) is read from `0.75 agi + 0.25 ftw` on the same curve; man / zone coverage ratings no longer enter it. Everyone else is unchanged |

Other final-pass rules, in words:

* **Option routes** (`routeRunner.js`). When the receiver picks his option, the quarterback's read of the same
  leverage is taken once, through the quarterback's own delayed observation, and kept (`rr.opt.qbAlt`). Before, his
  expectation was re-read every tick and could flip between the decision to throw and the release.
* **Counter-based noise** (`core/rng.js`). `rngHash(seed, a, b)` and `rngHashNormal(h)` are the one sanctioned
  source of noise that is not a stream draw: a hash of the play seed and two integers (player, tick or look).
  `perception.js` and `qbEval.js` use them where a value must be the same whether or not some other code drew from
  a stream first. A static test scans `src/sim`, `src/core`, `src/offense` and `src/defense` for `Math.random` and
  home-made integer hashes anywhere else.
* **Pass rush: one rusher, two moves** (`linePlay.js`). Power and finesse are separate shed rates against the same
  blocker (`rateP` from `powerRush` against anchor, `rateF` from `finesseRush` against `mirrorSkill`) and the
  rusher works whichever is winning. A power rusher's Finesse Moves rating therefore changes nothing until it is
  high enough for the finesse rate to pass his power rate: for the stock defensive line, Finesse Moves 25 and 50
  give identical results. The rating is live at the top of its range (the verifier's 5-against-95 sweep changed telemetry for every rating); its lower half is dead for a power rusher.
* **Yard lines in text** (`constants.js` `yardLineLabel`). Spots in the play-by-play are written as yard lines
  ("own 42", "opp 23"), never as raw field coordinates.

## 12. Phase 5 additions (quarterback: read through the break, down and distance)

| constant | file | value | meaning |
|---|---|---|---|
| `WINDOW_LOOK` | qbEval | on | for the receiver he is reading or throwing to, once he has watched the route break: a defender counts as seen when he is inside the vision cone around the receiver OR around the catch point |
| `TIGHT_NEEDS_MIRROR`, `TIGHT_REL_SPEED` | qbEval | on, 3.5 yd/s | the tight-coverage cap (a defender within `TIGHT_COVERAGE_YD` is granted no more than the present gap plus what a break wins) applies only when the defender's perceived velocity is within 3.5 yd/s of the receiver's |
| `VERTICAL_BY_ROUTE` | qbEval | on | "vertical" placements (back shoulder, over the top) also need the line from the receiver to the solved catch point to be vertical: `abs(gy) <= 0.6 x gx` |
| `SMOOTH_LEVERAGE_RISK` | qbEval | on | interception share by the arrival defender's leverage `u` (yd on the passer's side of the catch point): 0.07 for `u <= -1`, `0.16 + 0.09 u` for `-1 < u < 0`, `0.16 + 0.18 u` for `0 <= u < 1`, 0.34 for `u >= 1` (was a step at +/- 0.5) |
| `PLACE_WITHIN_REACH`, `PLACE_MOVING_SPEED` | qbEval | on, 4 yd/s | the aim shift away from a defender's leverage (`0.8 x (1 - projSep / 2.5)` yd) loses its component along the receiver's travel into the catch point when he moves faster than 4 yd/s and nobody is within `TIGHT_COVERAGE_YD` of him |
| `STICKS_TAIL` | qbEval | on | 3rd / 4th-down multiplier for a throw `s` yd short of the marker after expected YAC: `1 - k s` down to the old floor `f` (3rd: k 0.14, f 0.3; 4th: k 0.2, f 0.15), then `f x knee / s` with `knee = (1 - f) / k` (5.0 / 4.25 yd) instead of staying at `f` |
| `HOLD_FIRST_READ` | qbBrain | on | the first real read is held through its break when ALL hold: entry kind `read`, first cycle, released, route's last leg gains less than `CLIMB_MIN_FRAC` of its length in depth, he counted one deep safety at the first post-snap confirmation, (down >= 3 or blended aggressiveness >= `HOLD_AGGR`), felt pressure < `HOLD_MAX_FELT`, more than `HOLD_CLOCK_RESERVE_SEC` left on his clock |
| `HOLD_AGGR` | qbBrain | 0.6 | blended aggressiveness `0.7 x plan + 0.3 x situation` (+ late-game terms): a plan slider of 0.65 with a neutral situation reaches it, the default 0.5 does not |
| `HOLD_MAX_DWELL_SEC`, `POST_BREAK_BEAT_SEC` | qbBrain | 2.3 s, 0.5 s | before the break he stays while the break is within `FIRST_READ_PATIENCE_SEC` and he has been on the read less than 2.3 s, unless a defender sits on the spot (`SITTING_YD`, `SITTING_SPEED`) or a settled defender (`LANE_SETTLED_SPEED`) is in the lane; after a break he watched he stays 0.5 s |
| `HOLD_MAX_FELT`, `HOLD_CLOCK_RESERVE_SEC` | qbBrain | 0.35, 0.6 s | the hold ends when he feels this much pressure or has less than this left on his clock |
| `CLIMB_MIN_FRAC` | qbBrain | 0.35 | a route "keeps climbing" (corner, post, vertical: no hold) when its last leg gains more than 0.35 of its length in depth (about 20 degrees upfield) |
| `CONFIRM_WINDOW` | qbBrain | on | he commits when the window was also open on the previous decision look (2 ticks earlier); anticipation throws are exempt |
| `CLOCK_AWARE_PROGRESSION`, `LOOK_COST_SEC` | qbBrain | on, 0.12 s | reads that still fit: `floor((clock - t - releaseTime) / (readTime x clockMul + 0.12))`, at least 1; when more reads remain than fit, he skips to `fit - 1` reads before the check-down |
| `QUICK_OUTLET` | qbBrain | 'throw' | when only the check-down fits he makes the `tryOutlet` throw (release time + `OUTLET_LOOK_SEC`); 'glance' = eyes travel, no read time; false = a full read |
| `VERTICAL_CLEAR_BEAT`, `VERTICAL_CLEAR_SEC`, `VERTICAL_CLEAR_GROW_YD` | qbBrain | on, 0.4 s, 0.05 yd | a route with no break left, running downfield faster than `VERTICAL_MIN_SPEED` 6 yd/s past a defender who is underneath it and at least `PASSING_REL_SPEED` 3.5 yd/s slower downfield, is watched for up to 0.4 s after he would have left it, while the projected window grows by 0.05 yd a look |
| `STICKS_AWARE`, `STICKS_REACH_YD` | qbBrain | on, 1 yd | on 3rd / 4th down: an open throw short of the marker is deferred only when a later `read` entry's route ends within 1 yd of the marker or past it; hot and outlet throws take the best score among all released receivers; during the hold he leaves the stem when the next read is open with `sticks >= 1` |

None of these reads a hidden assignment or the coverage call: the shell count is his own post-snap confirmation,
route geometry is his own play, everything about defenders comes through `perception.observe` and his memory.
The two waits (`POST_BREAK_BEAT_SEC`, `VERTICAL_CLEAR_SEC`) are constants; they do not depend on a rating.

## 13. Phase 5 additions (zone coverage: rally to the man, flat trigger, Quarters solo check)

| constant | file | value | meaning |
|---|---|---|---|
| `RALLY_TO_MAN` | coverageBrain | on | a defender breaking on a thrown ball who cannot beat it to the catch point (`eta > rem + 0.05 + 0.15 x ballSkill`) and is at least `RALLY_MAN_LATE_SEC` late aims at `LAND + v x late` instead of `LAND`, where `v` is his own delayed observation of the receiver's velocity and `late = clamp(eta' - rem, 0, RALLY_MAN_MAX_SEC)` with `eta'` his time to the aim point itself (two fixed-point passes) |
| `RALLY_MAN_LATE_SEC`, `RALLY_MAN_MAX_SEC` | coverageBrain | 0.3 s, 1.0 s | below 0.3 s late he still drives through the receiver's hands at the catch point; the lead never exceeds 1 s of the receiver's observed velocity |
| `RALLY_MAN_NEAR_YD`, `RALLY_MAN_MIN_SPEED` | coverageBrain | 4 yd, 3 yd/s | "the receiver" is the eligible player whose observed position, run on at his observed velocity for the remaining flight (plus the observation's age), is nearest to the landing point and within 4 yd of it; no lead when he is observed slower than 3 yd/s |
| `FLAT_TRIGGER_MAX_SEC`, `FLAT_TRIGGER_SKILL0`, `flatTriggerSec(zs)` | coverageBrain | 1.3 s, 0.5 | a flat / curl-flat defender sinking under a route behind him leaves it for a shallow route when that route is more than 1.5 yd outside his landmark, or is moving outward faster than 2.5 yd/s and is no further inside the landmark than `3 + flatTriggerSec(zs) x vOut` yd, with `flatTriggerSec(zs) = 1.3 x clamp((zs - 0.5) / 0.5, 0, 1)` (zone skill 0.55 -> 0.13 s, 0.88 -> 0.99 s, 0.95 -> 1.17 s). At or below 0.5 it is the old fixed 3 yd |
| `SOLO_WEAK_APEX_ZONE` | coverages | 'hook' | Quarters Match against 3x1 ("solo" on the weak side, corner MEG on #1): the weak apex's base zone is `hook_<weak side>` instead of `curl_flat_<weak side>`; his rule set (`q_apex`) is unchanged |

Everything a defender uses here comes from `perception.observe` (his own reaction-delayed view) and the ball's
flight he has already perceived; no route, read or target is read from the offense.

## 14. Phase 5 additions (rating effects: high-low read from the key's feet, time-to-contact bias)

| constant | file | value | meaning |
|---|---|---|---|
| `HIGH_LOW_BY_FEET` | qbBrain | on | the high-low read (`progressionMode: 'high_low'`) is decided by the key defender's perceived velocity `v` (his reaction-delayed observation, `seeDefender`): with `cHi = v . unit(catchHigh - key)` and `cLo = v . unit(catchLow - key)`, "sinks" (throw low) when `cHi > cLo`, else "squats" (throw high) |
| `HIGH_LOW_DECLARED_SPEED` | qbBrain | 1.5 yd/s | the velocity rule applies once `|v|` is above this |
| `HIGH_LOW_HOLD_SEC` | qbBrain | 0.35 s | a key slower than that is watched this much longer than the read time; after it the old rule decides: "sinks" when `|key + 0.5 v - catchHigh| < |key + 0.5 v - catchLow|` |
| `ETA_ANTICIPATES_BURST` | qbBrain | on | time to contact of a loose rusher at perceived distance `d`, closing speed `c`, in a picture `age` s old, for pocket sense `s` (`pocketSense` = 0.7 pka + 0.3 awr): with `w = s / ETA_SENSE_FULL_FLOOR`, `naive = (d - 1) / max(c, floor)`, `floor = ETA_FLOOR_MIN + (ETA_FLOOR - ETA_FLOOR_MIN) x min(w, 1)`; for `w > 1`: `eta = naive + ((s - ETA_SENSE_FULL_FLOOR) / (1 - ETA_SENSE_FULL_FLOOR)) x (burstEta(d, c, age) - naive)`; then `x (1 + etaErr)` as before (`ETA_ERR_BASE`, `ETA_ERR_GAIN` unchanged) |
| `ETA_FLOOR`, `ETA_FLOOR_MIN`, `ETA_SENSE_FULL_FLOOR` | qbBrain | 4.5 yd/s, 2 yd/s, 0.92 | the closing speed he assumes a loose rusher is at least coming at: 2 yd/s at sense 0, the old 4.5 from sense 0.92 up (sense 0.5 -> 3.36, the stock 0.91 -> 4.47) |
| `ETA_GENERIC_ACCEL`, `ETA_GENERIC_TOP`, `burstEta(d, c, age)` | qbBrain | 8 yd/s^2, 7.5 yd/s | `top = max(c, 7.5)`, `v0 = min(max(c, 0) + 8 x age, top)`, `D = d - 1 - 4 x age^2` (no distance correction when `v0` was capped); time to cover `D` accelerating at 8 from `v0` up to `top`: `(-v0 + sqrt(v0^2 + 16 D)) / 8` if `top` is not reached, else `(top - v0) / 8 + (D - d1) / top` with `d1` the distance covered while accelerating. Example: 3.5 yd away, seen closing at 2 yd/s, picture 0.23 s old: 0.56 s by the old rule, 0.42 s here |

The numbers are generic: he has no access to a rusher's ratings, to linePlay's state or to who is about to shed.
Stock quarterback archetypes: Pocket Passer 0.92 and Field General 0.93 sit at the blend's start, Scrambler 0.78
and Gunslinger 0.75 assume 4.1 and 4.0 yd/s.

## 15. Phase 5 additions (rush: protection count, lane eyes, rub timing, hot throws need eyes)

| constant | file | value | meaning |
|---|---|---|---|
| `DECLARE_BY_DEPTH`, `DECLARE_DEPTH_W` | linePlay | on, 0.5 | the pre-snap protection count ranks a box defender (within 7.5 yd of the ball, `BOX_DEPTH`) by `declareDist = |dy| + 0.5 x max(0, x - losX)`: `dy` from the blocker's spot for an uncovered man-side lineman (still only defenders within 3.5 yd laterally), from the centre for the order the backs work through. Before: `|dy|` alone |
| `LANE_NEEDS_EYES`, `LANE_AWAY_SPEED`, `LANE_AWAY_COS` | qbEval | on, 4 yd/s, -0.17 | in `laneScan` a loose, non-rushing defender with perceived velocity `v`, `|v| > 4`, and `v . (passer - defender) < -0.17 |v| |passer - defender|` (the passer more than about 100 degrees off his direction of travel) is "away": reach = standing reach, slide = 0, no timed jump. Everybody else as before |
| `RUB_TIMING`, `rubWith` | qbBrain, concepts, playbuilder | on | a progression entry may carry `rubWith: <offense player id>` (Mesh: the two crossers name each other). With `A` the read, `B` the partner (both as the quarterback observes them, carried forward by the observation's age) and `side = homeY_A - homeY_B`: the throw is held while `(y_A - y_B) x side > 0` (they have not passed), `A` is running at the mesh (`|vy_A| >= 1`, toward `B`'s side) and a defender is carrying him |
| `RUB_CARRY_DIST`, `RUB_CARRY_SPEED`, `RUB_CARRY_COS` | qbBrain | 6 yd, 3 yd/s, 0.6 | "carrying": a defender not locked up or down, perceived within 6 yd of `A`, faster than 3 yd/s, with `v_D . v_A > 0.6 |v_D| |v_A|` |
| `HOT_NEEDS_EYES`, `HOT_EYES_SPEED` | qbBrain | on, 3 yd/s | in `tryHot` a candidate that is not a designated `hot` or `checkdown` entry is skipped when he is more than `BACKFIELD_LOOK_DX` (1.5 yd) past the line, perceived faster than 3 yd/s, and the passer lies outside a cone around his direction of travel: `DEFAULT_FOV_HALF_ANGLE` (95 degrees, perception.js) while his route has not broken, `LOOK_BACK_HALF_ANGLE` (2.7 rad, catch.js) after the break |

All four use only what the quarterback or the blockers can see (reaction-delayed observations, public alignment)
and their own play; none reads a defender's assignment or ratings.

## 16. Phase 5 additions (final pass: high-low key, hot throws, outlet pull-down, Quarters weak apex, declared linemen)

Model constants; none of them is a rating formula and none scales with a rating (listed as a limitation).

**High-low key in conflict** (`qbBrain.js`). With `hi` / `lo` the catch points he projects for the pair and `K` the
key's perceived position:

```
inConflict(K) =  K.x <= hi.x + HIGH_LOW_OVER_TOP_YD (3)                 not over the top of the high route
             and dist(K, segment lo-hi) <= HIGH_LOW_CONFLICT_YD (6)     standing between the two routes
             and min(|K - hi|, |K - lo|) <= HIGH_LOW_RANGE_YD (12)      one of the two balls in his range
not inConflict  ->  rule 'no_conflict': nobody is on the short route, he takes the low throw
inConflict      ->  cHi, cLo = K's velocity component toward hi, lo
                    speed > HIGH_LOW_DECLARED_SPEED (1.5) and |cHi - cLo| > HIGH_LOW_CLOSING_MARGIN (0.6)
                        ->  rule 'feet': sinks (take low) when cHi > cLo, squats (take high) otherwise
                    else wait up to HIGH_LOW_HOLD_SEC (0.35), then rule 'distance' (nearer of the two, 0.5 s ahead)
```

**Hot throw to a route with no break** (`qbBrain.js`, `HOT_BREAKLESS_ON_STEM`). A route whose legs never turn by
`BREAK_MIN_TURN` (0.45 rad) is "on its stem" - tested with the 95 degree field of view instead of the 155 degree
look-back angle - until the receiver is within `HOT_LANDMARK_YD` (2) of its last landmark or the progression entry's
`minTime` has passed. The backfield exemption uses `x + vx * releaseTime < losX + BACKFIELD_LOOK_DX`.

**Outlet pull-down** (`qbBrain.js`, `PUMP_ON_COLLAPSE`). During the motion of a throw committed as `outlet`, inside
the existing pull-down limits (once a play, while more than `PUMP_LATEST_FRAC` of the motion remains, adjusted by
processing): pull it down when `!windowOpen` and `compProb < compProb at the commit - PUMP_COMP_DROP (0.2)`.

**Match defender with no #2** (`matchRules.js`, `ABSENT_KEEPS_READING`). He plays his base zone and keeps reading:

```
crosserComing = a WR / TE / RB / FB perceived 0.5..CROSSER_MAX_DEPTH (8) yd past the line, moving toward the
                defender's side at >= CROSSER_MIN_SPEED (2.5) yd/s, more lateral than vertical, between
                CROSSER_REACH_YD (9) on the far side of the ball and 4 yd on his own
crosser seen for matchRecognitionTicks  ->  man on the crosser ("far-side #N" in the log)
else back moving toward the defender's sideline (lateral, not more than 1 yd on the far side of the ball) for
     matchRecognitionTicks  ->  man on the back, role flat
```

**Declared down lineman** (`linePlay.js`, `DL_STAYS_DECLARED`). From 0.6 s (`DECLARE_TICKS`) to 1.0 s
(`DL_DECLARE_TICKS`) after the snap a DE / DT who lined up on the line counts as a rusher while the protection sees
him (picture 1/6 s old) within the box width, moving back at less than `DROP_OUT_SPEED` (1.5 yd/s) and no more than
`DROP_OUT_YD` (1.5) beyond a line alignment. After 1.0 s the earlier rule applies (across the line or driving
downhill).

