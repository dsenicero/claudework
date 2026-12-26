// Heatmap binning for the Monte Carlo lab (SPEC section 12: "interactive heatmaps depicting frequently targeted
// areas, coverage vulnerabilities, receiver catch locations, interception locations, and quarterback pressure
// locations").
//
// Pure, DOM-free and deterministic. Every cell is a COUNT of completed simulations (integrity rule 12): the input is
// the rows of a batch run with opts.spatial (src/analysis/montecarlo.js: row.sp + the Result's own catch / end spots).
// Nothing is interpolated or invented; the optional smoothing is a display blur whose total is conserved and which is
// never used for the numbers shown to the user (counts / rates are read from the raw grid).
//
//   HEAT_LAYERS                       what can be drawn: [{ id, label, kind: 'density' | 'rate', doc }]
//   heatBounds(losX, opts?)           the window of the field that is binned -> { x0, y0, x1, y1 }
//   makeGrid(bounds, cell)            -> { x0, y0, cell, cols, rows }
//   layerPoints(rows, layerId)        -> flat [x, y, x, y, ...] field-frame points of that layer
//   binPoints(points, grid)           -> { counts: number[cols * rows], total, outside, max }
//   rateGrid(hits, all, minCount)     -> { values: (number | null)[], max, min }   hits / all per cell
//   smoothCounts(counts, grid)        -> number[]   3 x 3 binomial blur (display only)
//   buildHeatLayer(rows, layerId, opts) -> everything the overlay and the legend need (see below)
//   cellAt(grid, x, y)                -> cell index or -1
//
// Field frame (docs/ARCHITECTURE.md section 1): x 0..120 along the field (offense attacks +x), y 0..53.33 across.
// Cell (col, row) covers x0 + col * cell <= x < x0 + (col + 1) * cell, y0 + row * cell <= y < ...; index = row * cols + col.

/** Field width in yards (kept local: this module has no dependency at all). */
export const FIELD_WIDTH = 53.3333;
export const FIELD_LENGTH = 120;
/** Default cell edge in yards. */
export const DEFAULT_CELL = 2;
/** A completion-rate cell needs at least this many throws before it shows a rate (fewer = too noisy to colour). */
export const MIN_RATE_COUNT = 3;

export const HEAT_LAYERS = Object.freeze([
  Object.freeze({ id: 'targets', label: 'Target locations', kind: 'density', unit: 'throws',
    doc: 'Where the ball was thrown to: the spot each pass with an intended receiver was coming down. Brighter = thrown there more often.' }),
  Object.freeze({ id: 'catches', label: 'Catch points', kind: 'density', unit: 'catches',
    doc: 'Where completions were caught.' }),
  Object.freeze({ id: 'completion', label: 'Completion rate by area', kind: 'rate', unit: 'throws',
    doc: 'Of the passes thrown into each area, the share that were completed. Red = mostly completed, blue = mostly not; areas with fewer than 3 throws stay empty.' }),
  Object.freeze({ id: 'interceptions', label: 'Interception locations', kind: 'density', unit: 'interceptions',
    doc: 'Where the defense caught the ball.' }),
  Object.freeze({ id: 'pressure', label: 'Pressure locations', kind: 'density', unit: 'pressures',
    doc: 'Where the quarterback was standing when pressure first reached him.' }),
  Object.freeze({ id: 'sacks', label: 'Sack locations', kind: 'density', unit: 'sacks',
    doc: 'Where the quarterback went down.' }),
  Object.freeze({ id: 'defenders', label: 'Defenders at the throw', kind: 'density', unit: 'defender positions',
    doc: 'Where the eleven defenders were standing at the moment the ball was released, summed over every throw. Dark gaps are the areas the coverage leaves open.' }),
]);

/** The layer definition for an id, or null. */
export function getHeatLayer(id) {
  for (let k = 0; k < HEAT_LAYERS.length; k++) if (HEAT_LAYERS[k].id === id) return HEAT_LAYERS[k];
  return null;
}

function fin(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * The part of the field worth binning for a play snapped at losX: from `behind` yards behind the line (default 14,
 * the deepest drop / sack) to `ahead` yards past it (default 46), sideline to sideline, clipped to the field.
 */
export function heatBounds(losX, opts) {
  const o = opts || {};
  const los = fin(losX) ? losX : 35;
  const behind = fin(o.behind) ? o.behind : 14;
  const ahead = fin(o.ahead) ? o.ahead : 46;
  return { x0: Math.max(0, Math.floor(los - behind)), y0: 0, x1: Math.min(FIELD_LENGTH, Math.ceil(los + ahead)), y1: FIELD_WIDTH };
}

/** Grid geometry covering `bounds` with square cells of `cell` yards (the last column / row may overhang). */
export function makeGrid(bounds, cell) {
  const c = fin(cell) && cell > 0 ? cell : DEFAULT_CELL;
  const b = bounds || heatBounds();
  const cols = Math.max(1, Math.ceil((b.x1 - b.x0) / c - 1e-9));
  const rows = Math.max(1, Math.ceil((b.y1 - b.y0) / c - 1e-9));
  return { x0: b.x0, y0: b.y0, cell: c, cols, rows };
}

/** Index of the cell that contains (x, y), or -1 when the point is outside the grid. */
export function cellAt(grid, x, y) {
  if (!fin(x) || !fin(y)) return -1;
  const col = Math.floor((x - grid.x0) / grid.cell);
  const row = Math.floor((y - grid.y0) / grid.cell);
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return -1;
  return row * grid.cols + col;
}

/**
 * Count points per cell. `points` is a flat [x, y, x, y, ...] list; pairs with a non-finite coordinate are skipped
 * and counted in `skipped`, points outside the grid in `outside`.
 * -> { counts, total (points inside), outside, skipped, max }
 */
export function binPoints(points, grid) {
  const counts = new Array(grid.cols * grid.rows).fill(0);
  let total = 0;
  let outside = 0;
  let skipped = 0;
  let max = 0;
  const list = points || [];
  for (let k = 0; k + 1 < list.length; k += 2) {
    if (!fin(list[k]) || !fin(list[k + 1])) {
      skipped++;
      continue;
    }
    const c = cellAt(grid, list[k], list[k + 1]);
    if (c < 0) {
      outside++;
      continue;
    }
    counts[c]++;
    total++;
    if (counts[c] > max) max = counts[c];
  }
  return { counts, total, outside, skipped, max };
}

function isThrowAtReceiver(r) {
  return !!r.sp && fin(r.sp.aimX) && fin(r.sp.aimY) && (r.outcome === 'complete' || r.outcome === 'incomplete' || r.outcome === 'interception');
}

/**
 * The points of one layer, as a flat [x, y, ...] list in row order. Rows without the needed data contribute nothing
 * (a batch run without opts.spatial only has catch, interception and sack points).
 *   targets        aim point of every pass thrown at a receiver (complete, incomplete or intercepted)
 *   catches        catch spot of every completion
 *   completion     like 'targets' but ONLY the completed ones (the numerator of the rate; see buildHeatLayer)
 *   interceptions  where the defender caught it
 *   pressure       the quarterback's spot when pressure was first logged
 *   sacks          where the quarterback went down
 *   defenders      every defender at the release, for every play with a throw
 */
export function layerPoints(rows, layerId) {
  const out = [];
  const list = Array.isArray(rows) ? rows : [];
  for (let k = 0; k < list.length; k++) {
    const r = list[k];
    const sp = r.sp || null;
    if (layerId === 'targets') {
      if (isThrowAtReceiver(r)) out.push(sp.aimX, sp.aimY);
    } else if (layerId === 'completion') {
      if (isThrowAtReceiver(r) && r.outcome === 'complete') out.push(sp.aimX, sp.aimY);
    } else if (layerId === 'catches') {
      if (r.outcome === 'complete' && fin(r.catchX) && fin(r.catchY)) out.push(r.catchX, r.catchY);
    } else if (layerId === 'interceptions') {
      if (r.outcome === 'interception' && fin(r.catchX) && fin(r.catchY)) out.push(r.catchX, r.catchY);
    } else if (layerId === 'pressure') {
      if (sp && fin(sp.pressX) && fin(sp.pressY)) out.push(sp.pressX, sp.pressY);
    } else if (layerId === 'sacks') {
      if (r.outcome === 'sack' && fin(r.endX) && fin(r.endY)) out.push(r.endX, r.endY);
    } else if (layerId === 'defenders') {
      if (sp && Array.isArray(sp.defs)) for (let j = 0; j + 1 < sp.defs.length; j += 2) out.push(sp.defs[j], sp.defs[j + 1]);
    }
  }
  return out;
}

/**
 * Per-cell rate hits / all. Cells with fewer than `minCount` (default MIN_RATE_COUNT) in `all` are null.
 * -> { values: (0..1 | null)[], cells (how many have a rate), min, max }
 */
export function rateGrid(hits, all, minCount) {
  const need = fin(minCount) ? minCount : MIN_RATE_COUNT;
  const values = new Array(all.length);
  let cells = 0;
  let min = 1;
  let max = 0;
  for (let k = 0; k < all.length; k++) {
    if (all[k] >= need && all[k] > 0) {
      const v = hits[k] / all[k];
      values[k] = v;
      cells++;
      if (v < min) min = v;
      if (v > max) max = v;
    } else values[k] = null;
  }
  if (cells === 0) min = 0;
  return { values, cells, min, max };
}

/**
 * 3 x 3 binomial blur (weights 1-2-1 by 1-2-1, / 16) for DISPLAY: it turns a speckle of single counts into readable
 * blobs. Weight that would fall off the grid is folded back into the edge cell, so the total is conserved exactly
 * up to floating point. Returns a new array; `counts` is untouched.
 */
export function smoothCounts(counts, grid) {
  const { cols, rows } = grid;
  const tmp = new Array(counts.length).fill(0);
  const out = new Array(counts.length).fill(0);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = counts[r * cols + c];
      if (v === 0) continue;
      const l = c > 0 ? c - 1 : c;
      const rt = c < cols - 1 ? c + 1 : c;
      tmp[r * cols + l] += v * 0.25;
      tmp[r * cols + c] += v * 0.5;
      tmp[r * cols + rt] += v * 0.25;
    }
  }
  for (let r = 0; r < rows; r++) {
    const up = r > 0 ? r - 1 : r;
    const dn = r < rows - 1 ? r + 1 : r;
    for (let c = 0; c < cols; c++) {
      const v = tmp[r * cols + c];
      if (v === 0) continue;
      out[up * cols + c] += v * 0.25;
      out[r * cols + c] += v * 0.5;
      out[dn * cols + c] += v * 0.25;
    }
  }
  return out;
}

/**
 * One drawable layer from the rows of a batch.
 * opts = { losX (for the default window), bounds? (overrides it), cell? (default 2 yd), smooth? (default true;
 *          density layers only), minCount? (rate layers) }
 * ->
 *   { id, kind, label, unit, grid: { x0, y0, cell, cols, rows },
 *     counts         raw count per cell (rate layers: all throws into the cell)
 *     hits           rate layers only: completed throws per cell
 *     values         what to COLOUR, 0..1 or null per cell: density = (smoothed) count / the largest (smoothed) count,
 *                    rate = hits / counts (null below minCount)
 *     n              number of points binned (inside the window), outside (points beyond it), plays (rows.length),
 *     maxCount       largest raw count in a cell,
 *     overallRate    rate layers: sum(hits) / sum(counts) (null without throws) }
 * A layer with n === 0 has all-null (rate) or all-zero (density) values: draw nothing and say so.
 */
export function buildHeatLayer(rows, layerId, opts) {
  const o = opts || {};
  const def = getHeatLayer(layerId);
  if (!def) throw new Error(`buildHeatLayer: unknown layer '${layerId}'`);
  const grid = makeGrid(o.bounds || heatBounds(o.losX), o.cell);
  const list = Array.isArray(rows) ? rows : [];
  if (def.kind === 'rate') {
    const all = binPoints(layerPoints(list, 'targets'), grid);
    const hit = binPoints(layerPoints(list, layerId), grid);
    const rate = rateGrid(hit.counts, all.counts, o.minCount);
    return {
      id: def.id, kind: def.kind, label: def.label, unit: def.unit, grid,
      counts: all.counts, hits: hit.counts, values: rate.values,
      n: all.total, outside: all.outside, plays: list.length, maxCount: all.max,
      overallRate: all.total > 0 ? hit.total / all.total : null,
    };
  }
  const bin = binPoints(layerPoints(list, layerId), grid);
  const shown = o.smooth === false ? bin.counts : smoothCounts(bin.counts, grid);
  let top = 0;
  for (let k = 0; k < shown.length; k++) if (shown[k] > top) top = shown[k];
  const values = new Array(shown.length);
  for (let k = 0; k < shown.length; k++) values[k] = top > 0 ? shown[k] / top : 0;
  return {
    id: def.id, kind: def.kind, label: def.label, unit: def.unit, grid,
    counts: bin.counts, hits: null, values,
    n: bin.total, outside: bin.outside, plays: list.length, maxCount: bin.max, overallRate: null,
  };
}
