# RESUME NOTICE (phase 4) - read if you are the optimizer, sim-realism, perf-bundle or repair engineer
The previous engineers for **optimizer**, **sim-realism** and **perf-bundle** were cut off mid-work by a usage limit.
Their partial edits are committed as a WIP checkpoint (see `git log -1` and `git show --stat HEAD`). Before the cut-off
the tree was fully green (1239/1239 at commit 2f66b48); at the checkpoint npm test is 1329 pass / 6 fail:
- no-omniscience (defence) x3: late reads swapped / QB plan cautious vs aggressive / QB accuracy 40 vs 95  (sim-realism: half-finished qbBrain/qbEval/linePlay edits)
- "a throwaway is a driven ball that is down within 2.2 s ..."  (sim-realism)
- "every field the editor offers a control for changes the simulation"  (sim-realism, probably)
- "nine features, one reserved line each ..." in tests/ui/features.test.js (FEATURE_IDS must include conflict + optimizer; integrator/repair)
Continue from the existing files: review `git diff 2f66b48 HEAD -- <your files>`, keep what is sound, finish the task,
and get your tests green without weakening integrity tests.
