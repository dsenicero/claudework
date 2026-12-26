// src/analysis/heatmap.js: binning of batch rows into field cells.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEAT_LAYERS, getHeatLayer, heatBounds, makeGrid, cellAt, binPoints, layerPoints, rateGrid, smoothCounts, buildHeatLayer,
  FIELD_WIDTH, DEFAULT_CELL, MIN_RATE_COUNT,
} from '../../src/analysis/heatmap.js';
import { runBatchSync } from '../../src/analysis/montecarlo.js';
import { demoPlay } from './helpers.js';

const sum = (a) => a.reduce((s, v) => s + v, 0);

test('layers: the five the brief asks for exist, each with a plain-English explanation', () => {
  const ids = HEAT_LAYERS.map((l) => l.id);
  for (const id of ['targets', 'catches', 'completion', 'pressure', 'sacks', 'defenders', 'interceptions']) assert.ok(ids.includes(id), id);
  assert.equal(new Set(ids).size, ids.length);
  for (const l of HEAT_LAYERS) {
    assert.ok(l.label.length > 3 && l.doc.length > 15, l.id);
    assert.ok(l.kind === 'density' || l.kind === 'rate');
  }
  assert.equal(getHeatLayer('completion').kind, 'rate');
  assert.equal(getHeatLayer('nope'), null);
});

test('heatBounds / makeGrid: a window around the line of scrimmage, clipped to the field', () => {
  assert.deepEqual(heatBounds(35), { x0: 21, y0: 0, x1: 81, y1: FIELD_WIDTH });
  assert.equal(heatBounds(12).x0, 0, 'never behind the back of the end zone');
  assert.equal(heatBounds(105).x1, 120, 'never past the far end line');
  const g = makeGrid(heatBounds(35), 2);
  assert.deepEqual(g, { x0: 21, y0: 0, cell: 2, cols: 30, rows: 27 });
  assert.equal(makeGrid(heatBounds(35)).cell, DEFAULT_CELL);
  assert.equal(makeGrid(heatBounds(35), 1).cols, 60);
  assert.equal(makeGrid(heatBounds(35), 4).rows, 14, 'the last row overhangs the sideline rather than dropping points');
});

test('cellAt / binPoints: edges, outside points and bad values', () => {
  const g = makeGrid({ x0: 10, y0: 0, x1: 20, y1: 10 }, 2);
  assert.equal(g.cols, 5);
  assert.equal(cellAt(g, 10, 0), 0, 'the lower edge belongs to the cell');
  assert.equal(cellAt(g, 11.99, 1.99), 0);
  assert.equal(cellAt(g, 12, 0), 1);
  assert.equal(cellAt(g, 10, 2), 5);
  assert.equal(cellAt(g, 19.99, 9.99), 24);
  assert.equal(cellAt(g, 20, 5), -1, 'the upper edge is outside');
  assert.equal(cellAt(g, 9.99, 5), -1);
  assert.equal(cellAt(g, NaN, 5), -1);
  const b = binPoints([10, 0, 11, 1, 12, 0, 25, 5, 19.9, 9.9, null, 3, 4, undefined], g);
  assert.equal(b.counts[0], 2);
  assert.equal(b.counts[1], 1);
  assert.equal(b.counts[24], 1);
  assert.equal(b.total, 4);
  assert.equal(b.outside, 1);
  assert.equal(b.skipped, 2);
  assert.equal(b.max, 2);
  assert.equal(sum(b.counts), b.total);
  assert.deepEqual(binPoints([], g), { counts: new Array(25).fill(0), total: 0, outside: 0, skipped: 0, max: 0 });
});

const ROWS = [
  { outcome: 'complete', catchX: 47, catchY: 30, endX: 52, endY: 31, sp: { throwX: 29, throwY: 26, aimX: 46.5, aimY: 30.2, pressX: null, pressY: null, defs: [40, 20, 50, 30] } },
  { outcome: 'complete', catchX: 46.2, catchY: 30.9, endX: 46.2, endY: 30.9, sp: { throwX: 29, throwY: 26, aimX: 46.1, aimY: 30.8, pressX: 29.5, pressY: 26, defs: [41, 21, 50.5, 30.5] } },
  { outcome: 'incomplete', catchX: null, catchY: null, endX: 35, endY: 26.7, sp: { throwX: 28, throwY: 27, aimX: 46.9, aimY: 31.5, pressX: null, pressY: null, defs: [40.2, 20.4, 49, 29] } },
  { outcome: 'interception', catchX: 55, catchY: 12, endX: 50, endY: 12, sp: { throwX: 28, throwY: 27, aimX: 55.5, aimY: 12.5, pressX: 28, pressY: 27, defs: [55, 12, 44, 28] } },
  { outcome: 'sack', catchX: null, catchY: null, endX: 27.3, endY: 25.1, sp: { throwX: null, throwY: null, aimX: null, aimY: null, pressX: 28.4, pressY: 25.5, defs: null } },
  { outcome: 'throwaway', catchX: null, catchY: null, endX: 35, endY: 26.7, sp: { throwX: 30, throwY: 22, aimX: null, aimY: null, pressX: 30, pressY: 23, defs: [42, 22, 48, 26] } },
  { outcome: 'complete', catchX: 40, catchY: 20, endX: 44, endY: 20 }, // a row from a batch without spatial samples
];

test('layerPoints: each layer takes exactly the plays it describes', () => {
  assert.deepEqual(layerPoints(ROWS, 'targets'), [46.5, 30.2, 46.1, 30.8, 46.9, 31.5, 55.5, 12.5], 'thrown at a receiver: complete, incomplete, intercepted');
  assert.deepEqual(layerPoints(ROWS, 'completion'), [46.5, 30.2, 46.1, 30.8], 'the completed ones');
  assert.deepEqual(layerPoints(ROWS, 'catches'), [47, 30, 46.2, 30.9, 40, 20], 'catch points need no spatial samples');
  assert.deepEqual(layerPoints(ROWS, 'interceptions'), [55, 12]);
  assert.deepEqual(layerPoints(ROWS, 'pressure'), [29.5, 26, 28, 27, 28.4, 25.5, 30, 23]);
  assert.deepEqual(layerPoints(ROWS, 'sacks'), [27.3, 25.1]);
  assert.equal(layerPoints(ROWS, 'defenders').length, 5 * 4, 'two defenders on each of the five plays with a throw');
  assert.deepEqual(layerPoints(ROWS, 'unknown'), []);
  assert.deepEqual(layerPoints(null, 'targets'), []);
});

test('rateGrid: hits / all, empty below the minimum count', () => {
  const r = rateGrid([2, 0, 1, 3, 0], [4, 3, 2, 3, 0], 3);
  assert.deepEqual(r.values, [0.5, 0, null, 1, null]);
  assert.equal(r.cells, 3);
  assert.equal(r.min, 0);
  assert.equal(r.max, 1);
  assert.deepEqual(rateGrid([0], [0]).values, [null]);
  assert.equal(rateGrid([1, 1], [2, 2]).cells, 0, `fewer than ${MIN_RATE_COUNT} throws: no rate`);
});

test('smoothCounts: a display blur that conserves the total and never invents mass elsewhere', () => {
  const g = { x0: 0, y0: 0, cell: 1, cols: 5, rows: 4 };
  const raw = new Array(20).fill(0);
  raw[7] = 16; // col 2, row 1
  const s = smoothCounts(raw, g);
  assert.equal(raw[7], 16, 'input untouched');
  assert.ok(Math.abs(sum(s) - 16) < 1e-9);
  assert.equal(s[7], 4, 'centre keeps 1/4');
  assert.equal(s[6], 2);
  assert.equal(s[8], 2);
  assert.equal(s[2], 2);
  assert.equal(s[12], 2);
  assert.equal(s[1], 1);
  assert.equal(s[19], 0, 'nothing two cells away');
  const corner = new Array(20).fill(0);
  corner[0] = 16;
  const sc = smoothCounts(corner, g);
  assert.ok(Math.abs(sum(sc) - 16) < 1e-9, 'weight that would leave the grid is folded back');
  assert.equal(sc[0], 9);
  assert.deepEqual(smoothCounts(new Array(20).fill(0), g), new Array(20).fill(0));
});

test('buildHeatLayer: density layers count points; the rate layer divides completions by throws per cell', () => {
  const t = buildHeatLayer(ROWS, 'targets', { losX: 35, cell: 2, smooth: false });
  assert.equal(t.kind, 'density');
  assert.equal(t.n, 4);
  assert.equal(t.plays, ROWS.length);
  assert.equal(sum(t.counts), 4);
  const g = t.grid;
  const hot = cellAt(g, 46.5, 30.2);
  assert.equal(t.counts[hot], 3, '46.1, 46.5 and 46.9 by 30.2..31.5 share one 2-yard cell');
  assert.equal(t.maxCount, 3);
  assert.equal(t.values[hot], 1, 'the busiest cell is the top of the colour scale');
  assert.ok(Math.abs(t.values[cellAt(g, 55.5, 12.5)] - 1 / 3) < 1e-12);
  assert.equal(t.values.filter((v) => v > 0).length, 2);

  const smooth = buildHeatLayer(ROWS, 'targets', { losX: 35, cell: 2 });
  assert.deepEqual(smooth.counts, t.counts, 'the counts shown to the user are never smoothed');
  assert.ok(smooth.values.filter((v) => v > 0).length > 2, 'only the picture is blurred');
  assert.equal(Math.max(...smooth.values), 1);

  const r = buildHeatLayer(ROWS, 'completion', { losX: 35, cell: 2 });
  assert.equal(r.kind, 'rate');
  assert.equal(r.counts[hot], 3);
  assert.equal(r.hits[hot], 2);
  assert.ok(Math.abs(r.values[hot] - 2 / 3) < 1e-12);
  assert.equal(r.values[cellAt(g, 55.5, 12.5)], null, 'one throw is not enough for a rate');
  assert.equal(r.overallRate, 0.5, '2 of the 4 throws at a receiver were completed');
  assert.equal(buildHeatLayer(ROWS, 'completion', { losX: 35, cell: 2, minCount: 1 }).values[cellAt(g, 55.5, 12.5)], 0);

  const none = buildHeatLayer([], 'sacks', { losX: 35 });
  assert.equal(none.n, 0);
  assert.ok(none.values.every((v) => v === 0));
  assert.equal(buildHeatLayer([], 'completion', { losX: 35 }).overallRate, null);
  assert.throws(() => buildHeatLayer(ROWS, 'nope', {}), /unknown layer/);
});

test('real batch: every layer is a count of that batch, deterministic, and inside the field', () => {
  const play = demoPlay();
  const batch = runBatchSync(play, { n: 30, seedBase: 77, spatial: true });
  const losX = play.situation.losX;
  const rows = batch.plays;
  const expected = {
    targets: rows.filter((r) => ['complete', 'incomplete', 'interception'].includes(r.outcome) && r.sp.aimX !== null).length,
    catches: rows.filter((r) => r.outcome === 'complete').length,
    interceptions: rows.filter((r) => r.outcome === 'interception').length,
    pressure: rows.filter((r) => r.timeToPressure !== null).length,
    sacks: rows.filter((r) => r.outcome === 'sack').length,
    defenders: 11 * rows.filter((r) => r.timeToThrow !== null).length,
  };
  for (const id of Object.keys(expected)) {
    const layer = buildHeatLayer(rows, id, { losX });
    assert.equal(layer.n + layer.outside, expected[id], `${id}: one point per event`);
    assert.equal(sum(layer.counts), layer.n);
    assert.ok(layer.outside <= expected[id] * 0.2 + 1, `${id}: the default window holds (almost) everything (${layer.outside} outside)`);
    assert.deepEqual(buildHeatLayer(runBatchSync(play, { n: 30, seedBase: 77, spatial: true }).plays, id, { losX }), layer, `${id}: deterministic`);
  }
  assert.ok(expected.targets > 10 && expected.defenders > 100);
  const rate = buildHeatLayer(rows, 'completion', { losX });
  assert.equal(sum(rate.counts), buildHeatLayer(rows, 'targets', { losX }).n);
  assert.ok(sum(rate.hits) <= batch.stats.completions);
  for (let k = 0; k < rate.values.length; k++) {
    if (rate.values[k] === null) continue;
    assert.ok(rate.counts[k] >= MIN_RATE_COUNT && rate.values[k] >= 0 && rate.values[k] <= 1);
  }
});
