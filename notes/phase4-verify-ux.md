# Phase 4 - end-to-end UX acceptance (adversarial verifier, read-only)

Nothing under src/, tests/, scripts/ or docs/ was edited. Build: `node scripts/build.mjs --out /tmp/gl-verify-ux/index.html`
(1.96 MB, working tree on top of a79db64, other engineers' uncommitted edits included).
Playwright scripts: `/tmp/gl-verify-ux/s/p1..p22.mjs` (+ `lib.mjs`, `n1..n3.mjs` node probes); run as
`node pN.mjs phone|desktop`. Screenshots: `/tmp/gl-verify-ux/shots/{phone,desktop,landscape}-*.png`.
Phone = 412x915 touch (taps via touchscreen / CDP touch drags), desktop = 1440x900, plus one 915x412 landscape check.
No console error, warning or page error in any run.

## Loop result (phone and desktop unless noted)
Works: first open + hint, Run, replay (restart/step/scrub/speed/loop), overlay toggles and presets, one-tap coverages
(same seed re-run), draw route + drag waypoint + undo/redo, drag defender, attribute edit (slower H: complete +13 ->
incomplete), Monte Carlo 100 / 1000 / cancel (3 workers, longest frame 115 ms), sample replay, coverage matrix
(1,500 plays in 11 s), heatmap, What-If snapshot / same seed / split / ghost / paired batch / sweep, conflict analyzer
(design + this run + field overlay), optimizer quick run (768 sims, 15 s) + Apply, save / reload persistence /
export file + clipboard / PNG / import paste + file / bad JSON refused, help, landscape phone.
Latency (in-page click -> second rAF): first Run 208 ms (cold), afterwards <= 115 ms even at 4x CPU throttle.

## Open issues
1. MAJOR sim realism on the demo play: vs Tampa 2 57/60 complete, 15.7 yd/play, 13 yd YAC (46 of 57 to the RB check
   release); Quarters Match 14.7 yd/play; Cover 3 5.0. Optimizer #1/#2 single changes give ~20 yd/play
   (H across motion: 23 of 24 seeds complete to H for 16-27 yd). The optimizer labels these "too good to be true".
2. MAJOR phone overlay menu: the legend sits inside the one-row chip strip (legend 1428 px wide, strip 4580 px,
   popover 166 px tall) - unreadable. Shots phone-09, phone-10.
3. MINOR engine.js:241 "H is out of bounds at the 58" (raw field x, not a yard line).
4. MINOR phone coverage matrix: column headers scroll away (phone-38); "best for the defense" is drawn in the bad tone.
5. MINOR phone split view: A/B result tags are behind the half sheet (tags at y 692, sheet from ~y 800/2).
6. MINOR optimizer fell back to "on this page (slower)" with 305 ms frames when the machine was loaded
   (5 pages at once); alone it used the background workers. Not reproduced on a real phone.
7. MINOR toasts stack up to four deep and cover sheet controls for a few seconds (phone-86, phone-52).
Checked and NOT a problem: What-If sweep of corner cushion reports "no change" in completion % - the cushion does move
the corners and changes yards on 17 of 60 seeds (n3.mjs); completion % just does not react on this play.
