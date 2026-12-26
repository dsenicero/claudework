// Pure scale / tick / colour math of src/ui/charts.js (the canvas drawing itself is checked in the browser).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  niceNum, niceTicks, ticksWithin, linearScale, bandScale, extent, formatTick, nearestIndex, truncateToWidth, mixHex,
  sequentialColor, divergingColor, inkOn, chartColor, CHART_COLORS, CHART_OTHER_COLOR, plotMargins,
} from '../../src/ui/charts.js';

test('niceNum: 1-2-5 steps', () => {
  assert.equal(niceNum(1, false), 1);
  assert.equal(niceNum(1.2, false), 2);
  assert.equal(niceNum(37, false), 50);
  assert.equal(niceNum(37, true), 50);
  assert.equal(niceNum(0.023, true), 0.02);
  assert.equal(niceNum(140, true), 100);
  assert.equal(niceNum(0, true), 1);
  assert.equal(niceNum(NaN, true), 1);
});

test('niceTicks: domain is rounded out to whole steps and every tick is a clean multiple', () => {
  assert.deepEqual(niceTicks(0, 100, 5), { min: 0, max: 100, step: 20, ticks: [0, 20, 40, 60, 80, 100] });
  const a = niceTicks(-6.4, 23.7, 5);
  assert.equal(a.step, 10);
  assert.deepEqual(a.ticks, [-10, 0, 10, 20, 30]);
  const b = niceTicks(0.12, 0.47, 4);
  assert.equal(b.step, 0.1);
  assert.deepEqual(b.ticks, [0.1, 0.2, 0.3, 0.4, 0.5]); // no 0.30000000000000004
  assert.ok(a.min <= -6.4 && a.max >= 23.7);
  // any range: covers the data, ticks ascend by exactly `step`, a sane number of ticks
  for (const [lo, hi, n] of [[0, 1, 5], [3, 1e6, 6], [-0.004, 0.003, 4], [61.2, 61.9, 3], [-250, -20, 5]]) {
    const t = niceTicks(lo, hi, n);
    assert.ok(t.min <= lo + 1e-12 && t.max >= hi - 1e-12, `${lo}..${hi} covered by ${t.min}..${t.max}`);
    assert.ok(t.ticks.length >= 2 && t.ticks.length <= 3 * n + 2, `${t.ticks.length} ticks`);
    for (let i = 1; i < t.ticks.length; i++) assert.ok(Math.abs(t.ticks[i] - t.ticks[i - 1] - t.step) < t.step * 1e-6);
  }
});

test('niceTicks: degenerate input still gives a usable axis', () => {
  assert.deepEqual(niceTicks(0, 0, 5).ticks, [0, 0.2, 0.4, 0.6, 0.8, 1]);
  const single = niceTicks(7, 7, 5);
  assert.equal(single.min, 0);
  assert.ok(single.max >= 7);
  const neg = niceTicks(-3, -3, 3);
  assert.ok(neg.min <= -3 && neg.max === 0);
  assert.deepEqual(niceTicks(10, 0, 5).ticks, [0, 2, 4, 6, 8, 10]); // reversed input
  assert.ok(niceTicks(NaN, NaN, 5).ticks.length >= 2);
  assert.deepEqual(niceTicks(0, 3, 10, { integer: true }).ticks, [0, 1, 2, 3]);
});

test('ticksWithin keeps the domain exactly', () => {
  assert.deepEqual(ticksWithin(0.3, 3.7, 4).ticks, [1, 2, 3]);
  assert.deepEqual(ticksWithin(0, 4, 4).ticks, [0, 1, 2, 3, 4]);
});

test('linearScale: maps, inverts, handles flipped ranges and flat domains', () => {
  const s = linearScale(0, 10, 100, 300);
  assert.equal(s(0), 100);
  assert.equal(s(5), 200);
  assert.equal(s(10), 300);
  assert.equal(s(20), 500);
  assert.equal(s.invert(250), 7.5);
  const y = linearScale(-10, 30, 180, 20); // pixel y grows downwards
  assert.equal(y(-10), 180);
  assert.equal(y(30), 20);
  assert.equal(y(0), 140);
  assert.equal(y.invert(100), 10);
  assert.equal(linearScale(0, 10, 0, 100, { clamp: true })(25), 100);
  assert.equal(linearScale(0, 10, 100, 0, { clamp: true })(-5), 100);
  assert.equal(linearScale(4, 4, 0, 100)(4), 50);
  assert.equal(linearScale(4, 4, 0, 100).invert(10), 4);
});

test('bandScale: bands tile the range and index() inverts start()', () => {
  const b = bandScale(4, 100, 300, 0.2);
  assert.equal(b.step, 50);
  assert.equal(b.bandwidth, 40);
  assert.equal(b.start(0), 105);
  assert.equal(b.center(0), 125);
  assert.equal(b.start(3) + b.bandwidth, 295);
  assert.equal(b.index(100), 0);
  assert.equal(b.index(149.9), 0);
  assert.equal(b.index(150), 1);
  assert.equal(b.index(299.9), 3);
  assert.equal(b.index(300), -1);
  assert.equal(b.index(99), -1);
  assert.equal(bandScale(0, 0, 100).index(50), -1);
  assert.equal(bandScale(3, 0, 90, 0).bandwidth, 30);
});

test('extent ignores nulls and non-finite values', () => {
  assert.deepEqual(extent([3, null, -2, NaN, 9, undefined, Infinity]), [-2, 9]);
  assert.deepEqual(extent([{ y: 4 }, { y: null }, { y: 1 }], (p) => p.y), [1, 4]);
  assert.equal(extent([]), null);
  assert.equal(extent([null, NaN]), null);
  assert.equal(extent(null), null);
});

test('formatTick: decimals follow the step', () => {
  assert.equal(formatTick(20, 20), '20');
  assert.equal(formatTick(0.5, 0.25), '0.50');
  assert.equal(formatTick(0.30000000000000004, 0.1), '0.3');
  assert.equal(formatTick(-5, 5), '\u22125');
  assert.equal(formatTick(-0.0001, 1), '0');
  assert.equal(formatTick(12500, 2500), '12,500');
  assert.equal(formatTick(NaN, 1), '');
  assert.equal(formatTick(3, 0), '3');
});

test('nearestIndex: binary search on ascending x', () => {
  const xs = [0, 0.5, 1, 2, 4];
  assert.equal(nearestIndex(xs, -3), 0);
  assert.equal(nearestIndex(xs, 0.2), 0);
  assert.equal(nearestIndex(xs, 0.3), 1);
  assert.equal(nearestIndex(xs, 1.4), 2);
  assert.equal(nearestIndex(xs, 3.1), 4);
  assert.equal(nearestIndex(xs, 99), 4);
  assert.equal(nearestIndex([7], 0), 0);
  assert.equal(nearestIndex([], 0), -1);
});

test('truncateToWidth: longest prefix + ellipsis that fits', () => {
  const measure = (s) => s.length * 6;
  assert.equal(truncateToWidth('Cover 3', 100, measure), 'Cover 3');
  assert.equal(truncateToWidth('Tampa 2 Robber', 48, measure), 'Tampa 2\u2026');
  assert.equal(truncateToWidth('Quarters', 5, measure), '');
  assert.equal(truncateToWidth(null, 50, measure), '');
  assert.ok(measure(truncateToWidth('A very long receiver name', 60, measure)) <= 60);
});

test('colours: fixed categorical order, ramps hit their end stops, ink flips on light fills', () => {
  assert.equal(CHART_COLORS.length, 8);
  assert.equal(new Set(CHART_COLORS).size, 8);
  assert.equal(chartColor(0), CHART_COLORS[0]);
  assert.equal(chartColor(7), CHART_COLORS[7]);
  assert.equal(chartColor(8), CHART_OTHER_COLOR);   // never cycles back to slot 0
  assert.equal(chartColor(-1), CHART_OTHER_COLOR);
  assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(mixHex('#102030', '#fff', 0), '#102030');
  assert.equal(mixHex('#102030', '#fff', 7), '#ffffff');
  assert.equal(sequentialColor(0), '#16283d');
  assert.equal(sequentialColor(1), '#cce3fd');
  assert.equal(sequentialColor(NaN), '#16283d');
  assert.equal(divergingColor(0.5), '#303841');
  assert.notEqual(divergingColor(0), divergingColor(1));
  const lum = (hex) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16);
  for (let i = 1; i <= 10; i++) assert.ok(lum(sequentialColor(i / 10)) > lum(sequentialColor((i - 1) / 10)), 'sequential ramp gets lighter');
  assert.equal(inkOn('#cce3fd'), '#0b0f14');
  assert.equal(inkOn('#16283d'), '#e6edf3');
});

test('plotMargins: leaves room for tick labels and axis titles, never a negative plot', () => {
  const m = plotMargins(320, 180, { yTickWidth: 24, xLabel: true, yLabel: true });
  assert.equal(m.left, 50);
  assert.equal(m.bottom, 38);
  assert.equal(m.width, 320 - 50 - 12);
  assert.equal(m.height, 180 - 10 - 38);
  const tiny = plotMargins(20, 20, { yTickWidth: 40 });
  assert.ok(tiny.width >= 10 && tiny.height >= 10);
});
