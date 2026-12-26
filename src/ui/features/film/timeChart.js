// GRIDIRON LAB - film study: a time-series chart that follows the replay.
//
// Wraps src/ui/charts.js lineChart (x = seconds since the snap):
//   * a "Now" reference line sits at the replay cursor (setCursor), so the chart and the field stay in sync;
//   * clicking / tapping the plot scrubs the replay to that moment (onScrub(seconds));
//   * setData({ series, markers }) replaces the curves; the event markers (Throw, Catch, ...) stay under the cursor.

import { lineChart } from '../../charts.js';

const ACCENT_FALLBACK = '#35d0ba';

/**
 * opts: lineChart options (title, yLabel, height, yMin, yMax, yFormat, gl, emptyText ...) plus onScrub(seconds).
 * -> { el, canvas, setData(data | null), setCursor(seconds | null), destroy() }
 */
export function timeChart(opts) {
  const o = opts || {};
  let hoverX = null;
  let data = null;
  let cursor = null;
  let accent = null;
  const chart = lineChart({
    xLabel: 'Seconds after the snap', yZero: true, height: 170, ...o,
    xFormat: (v) => `${v.toFixed(1)}`,
    onHover: (hit) => {
      hoverX = hit ? hit.x : null;
    },
  });
  chart.el.classList.add('gl-film__chart');

  function accentColor() {
    if (accent) return accent;
    if (typeof getComputedStyle === 'function' && chart.el.isConnected) {
      const v = getComputedStyle(chart.el).getPropertyValue('--gl-accent').trim();
      if (v) accent = v;
    }
    return accent || ACCENT_FALLBACK;
  }

  function push() {
    if (!data) {
      chart.set(null);
      return;
    }
    const first = data.series.length ? data.series[0].points : [];
    const span = first.length ? first[first.length - 1].x - first[0].x : 0;
    // event markers closer than 9% of the time axis share one caption ("Break / Throw") instead of overprinting
    const markers = [];
    const sorted = (data.markers || []).slice().sort((a, b) => a.x - b.x);
    let lead = null;
    for (let i = 0; i < sorted.length; i++) {
      const m = { ...sorted[i] };
      if (lead && m.label && m.x - lead.x < span * 0.09) {
        lead.label = `${lead.label} / ${m.label}`;
        m.label = '';
      } else if (m.label) lead = m;
      markers.push(m);
    }
    if (cursor !== null) {
      // no "Now" caption when the cursor sits on an event marker: the two captions would print over each other
      let clash = false;
      for (let i = 0; i < markers.length; i++) if (Math.abs(markers[i].x - cursor) < Math.max(0.12, span * 0.05)) clash = true;
      markers.push({ x: cursor, label: clash ? '' : 'Now', color: accentColor() });
    }
    chart.set({ ...data, markers });
  }

  // the base chart has already resolved the pointer position into the nearest sample (onHover) when this runs
  const onClick = () => {
    if (hoverX !== null && typeof o.onScrub === 'function') o.onScrub(hoverX);
  };
  chart.canvas.addEventListener('click', onClick);
  chart.canvas.addEventListener('keydown', (ev) => {
    if ((ev.key === 'Enter' || ev.key === ' ') && hoverX !== null && typeof o.onScrub === 'function') {
      ev.preventDefault();
      o.onScrub(hoverX);
    }
  });

  return {
    el: chart.el,
    canvas: chart.canvas,
    setData(next) {
      data = next && Array.isArray(next.series) ? next : null;
      hoverX = null;
      push();
    },
    /** Move the "Now" line (seconds since the snap, already rounded by the caller; null hides it). */
    setCursor(seconds) {
      const v = typeof seconds === 'number' && Number.isFinite(seconds) ? seconds : null;
      if (v === cursor) return;
      cursor = v;
      push();
    },
    destroy() {
      chart.canvas.removeEventListener('click', onClick);
      chart.destroy();
    },
  };
}
