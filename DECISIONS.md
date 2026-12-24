# DECISIONS

Design choices, simplifications and known limitations. Each area appends a section.

## Process
- Work happens on `feat/overnight-prototype` (requested by owner).
- Built `index.html` is committed at the repo root so it opens from GitHub Pages or a phone without a build step.
- Zero runtime and zero dev dependencies: tests use `node --test`, bundling uses `scripts/build.mjs`.
