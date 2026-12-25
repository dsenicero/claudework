// GRIDIRON LAB - Phase 3 feature "film": film-study reports (docs/UI_GUIDE.md section 9).
//
//   panel   'film'         Film Study: Telemetry / Receivers / Diagnostics      bottom region, mobile tab "analyze"
//   panel   'film-events'  Event Log with topic / player / text filters         bottom region, mobile tab "replay"
//   overlay 'film-focus'   rings the players a report line is about (replay mode)
//   state   state.film = { focus: { ids, label, runId } | null }                action { type: 'film/focus', ids, label }
//
// Read-only: the feature never touches the play, the recording or the simulation. Its only writes are view state
// (replay cursor, selection, its own focus slice).

import { mountFilmPanel } from './filmPanel.js';
import { mountEventLog } from './eventLogView.js';
import { focusReducer, focusOf } from './model.js';

const RING = '#35d0ba';
const SCRATCH_A = { x: 0, y: 0 };
const SCRATCH_B = { x: 0, y: 0 };

function drawFocus(g, view) {
  const focus = focusOf(view.state);
  if (!focus) return;
  const ids = focus.ids;
  const r = view.markerRadius + 6;
  let first = null;
  g.lineWidth = 2;
  g.strokeStyle = RING;
  for (let i = 0; i < ids.length; i++) {
    const p = view.playerById(ids[i]);
    if (!p) continue;
    const s = view.toScreen(p.x, p.y, i === 0 ? SCRATCH_A : SCRATCH_B);
    if (i === 0) first = p;
    else if (first) {
      // a thin tie from the first player to each of the others, so a receiver / defender pair reads as one thing
      g.globalAlpha = 0.55;
      g.setLineDash([5, 5]);
      g.beginPath();
      g.moveTo(SCRATCH_A.x, SCRATCH_A.y);
      g.lineTo(s.x, s.y);
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = 1;
      const gap = Math.abs(SCRATCH_A.x - s.x) + Math.abs(SCRATCH_A.y - s.y);
      if (i === 1 && gap > r * 5) {
        const dx = p.x - first.x;
        const dy = p.y - first.y;
        const txt = `${Math.sqrt(dx * dx + dy * dy).toFixed(1)} yd`;
        const mx = (SCRATCH_A.x + s.x) / 2;
        const my = (SCRATCH_A.y + s.y) / 2;
        g.font = '600 11px system-ui, sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const tw = g.measureText(txt).width + 8;
        g.fillStyle = 'rgba(10, 14, 19, 0.85)';
        g.fillRect(mx - tw / 2, my - 8, tw, 16);
        g.fillStyle = RING;
        g.fillText(txt, mx, my);
      }
    }
    g.beginPath();
    g.arc(s.x, s.y, r, 0, Math.PI * 2);
    g.stroke();
  }
}

export function registerFilmFeature(ctx) {
  ctx.registerReducer('film/focus', focusReducer);
  ctx.registerOverlay({
    id: 'film-focus', label: 'Film highlight', group: 'Analysis', defaultOn: true, layer: 'over', modes: ['replay'], order: 190, draw: drawFocus,
  });
  ctx.registerPanel({ id: 'film', title: 'Film Study', icon: 'film', region: 'bottom', mobileTab: 'analyze', order: 100, mount: mountFilmPanel });
  ctx.registerPanel({ id: 'film-events', title: 'Event Log', icon: 'list', region: 'bottom', mobileTab: 'replay', order: 110, mount: mountEventLog });
}
