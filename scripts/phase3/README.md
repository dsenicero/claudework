# Phase 3 integration tools

One-off Playwright drivers used by the Phase-3 integrator. They are not part of `npm test` or the smoke run.
Run them with the global Playwright on the module path and an absolute path to a built file:

```
node scripts/build.mjs --out /tmp/gl/index.html
export NODE_PATH=$(npm root -g)
node scripts/phase3/survey.cjs /tmp/gl/index.html /tmp/gl/shots   # every panel at 1440, 1024, 412, 360: overflow, small targets, errors, screenshots
node scripts/phase3/sweep.cjs  /tmp/gl/index.html d1440           # dead-control sweep -> scripts/phase3/sweep-d1440.json (also d1024, m412, m360)
node scripts/phase3/verify.cjs /tmp/gl/index.html                 # second pass over the no-effect / disabled controls (needs sweep-d1440.json + sweep-m412.json)
python3 scripts/phase3/gen.py                                      # tables for notes/phase3-controls.md (run in this directory)
node scripts/phase3/perf.cjs   /tmp/gl/index.html                  # the numbers in notes/phase3-integration.md
```

A full sweep takes 25-35 minutes per viewport. The JSON outputs are not kept in the repository.
