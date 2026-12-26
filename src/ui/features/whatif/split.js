// What-If feature - the two ways of SEEING play A next to play B, both driven by the one replay transport:
//
//   1. Ghost overlay ('whatif-ghost'): play A's players drawn as dashed violet outlines on the main field, at the
//      same moment after the snap as play B's replay cursor. Costs no screen space - the default on a phone.
//   2. Side-by-side pane: a second canvas (A on the left, B on the right) rendered by the SAME renderer module
//      (createRenderer) reading a read-only facade of the store in which play A takes play B's place. Its camera
//      mirrors the main camera, so pan / zoom / follow stay in lock step.
//
// Both only READ recordings: the ghost decodes play A's recording with frame.replayFrame, the pane is plain replay.

import { createRenderer } from '../../renderer/renderer.js';
import { createFrame, designFrame, replayFrame } from '../../renderer/frame.js';
import { describeResult } from '../../../analysis/whatif.js';
import { whatifState, syncedTick, compareInSync, createPaneStore, GHOST_OVERLAY_ID } from './state.js';

const GHOST = '#cdbfff';
const GHOST_FILL = 'rgba(152, 135, 239, 0.3)';
const GHOST_LINK = 'rgba(205, 191, 255, 0.6)';
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const TWO_PI = Math.PI * 2;
/** Below this gap (yards) the ghost would sit under play B's own marker: it is not drawn. */
export const GHOST_MIN_GAP = 0.35;

const ghostFrame = createFrame();
let ghostDesignPlay = null;
const pa = { x: 0, y: 0 };
const pb = { x: 0, y: 0 };

function drawGhost(ctx, view) {
  const state = view.state;
  if (state.whatifPane) return; // the A pane already shows play A itself
  const a = whatifState(state).a;
  if (!a) return;
  let f;
  if (view.mode === 'replay' && compareInSync(state)) {
    f = replayFrame(state.compare.recording, syncedTick(view.tick, view.recording, state.compare.recording), ghostFrame);
  } else if (view.mode === 'design') {
    if (ghostDesignPlay !== a.play || ghostFrame.source !== 'design') {
      designFrame(a.play, ghostFrame);
      ghostDesignPlay = a.play;
    }
    f = ghostFrame;
  }
  if (!f) return;
  const r = view.markerRadius;
  const triBase = view.camera.headingToScreen(Math.PI);
  ctx.lineWidth = 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.max(7, r * 0.8).toFixed(1)}px ${FONT}`;
  for (let i = 0; i < f.players.length; i++) {
    const g = f.players[i];
    const b = view.playerById(g.id);
    let gap = Infinity;
    if (b) {
      const dx = b.x - g.x;
      const dy = b.y - g.y;
      gap = Math.sqrt(dx * dx + dy * dy);
      if (gap < GHOST_MIN_GAP) continue;
    }
    view.toScreen(g.x, g.y, pa);
    if (pa.x < -30 || pa.y < -30 || pa.x > view.width + 30 || pa.y > view.height + 30) continue;
    if (b && gap * view.zoom > r * 2.2) {
      view.toScreen(b.x, b.y, pb);
      ctx.setLineDash([]);
      ctx.strokeStyle = GHOST_LINK;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
      ctx.lineWidth = 2;
    }
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = GHOST;
    ctx.fillStyle = GHOST_FILL;
    ctx.beginPath();
    if (g.team === 'D') {
      // defenders keep their triangle (tip toward the offense), like the real markers
      for (let k = 0; k < 3; k++) {
        const ang = triBase + (k * TWO_PI) / 3;
        const vx = pa.x + Math.cos(ang) * r * 1.38;
        const vy = pa.y + Math.sin(ang) * r * 1.38;
        if (k === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
    } else ctx.arc(pa.x, pa.y, r, 0, TWO_PI);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = GHOST;
    ctx.fillText(g.label || g.id, pa.x, pa.y + r * 0.06);
  }
  // play A's ball, when it is somewhere else
  if (view.mode === 'replay') {
    const dx = f.ball.x - view.frame.ball.x;
    const dy = f.ball.y - view.frame.ball.y;
    if (dx * dx + dy * dy > 0.25) {
      view.toScreen(f.ball.x, f.ball.y, pa);
      const s = Math.max(4, r * 0.55);
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = GHOST;
      ctx.fillStyle = GHOST_FILL;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y - s);
      ctx.lineTo(pa.x + s * 0.7, pa.y);
      ctx.lineTo(pa.x, pa.y + s);
      ctx.lineTo(pa.x - s * 0.7, pa.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
}

/** Register the ghost overlay (a chip also appears in the layers menu, under "Compare"). */
export function registerGhostOverlay(registerOverlay) {
  registerOverlay({
    id: GHOST_OVERLAY_ID, label: 'Play A ghost', group: 'Compare', defaultOn: false, layer: 'under', order: 820, draw: drawGhost,
  });
}

/**
 * The side-by-side pane. Needs the app to be ready (layout.stage + the main renderer).
 * -> { isOpen(), renderer() (the pane's renderer or null), destroy() }
 */
export function createSplitView(deps) {
  const { store, renderer, layout, h, registerOverlay } = deps;
  const stage = layout.stage;
  const paneStore = createPaneStore(store);
  const canvas = h('canvas', {
    class: 'gl-whatif__pane-canvas', dataset: { gl: 'whatif-pane-canvas' },
    attrs: { role: 'img', 'aria-label': 'Play A, replayed in step with play B' },
  });
  const tagA = h('div', { class: 'gl-whatif__tag gl-whatif__tag--a', dataset: { gl: 'whatif-tag-a' } });
  const tagB = h('div', { class: 'gl-whatif__tag gl-whatif__tag--b', dataset: { gl: 'whatif-tag-b' }, hidden: true });
  const pane = h('div', { class: 'gl-whatif__pane', dataset: { gl: 'whatif-pane' }, hidden: true }, canvas, tagA);
  stage.appendChild(pane);
  stage.appendChild(tagB);
  let paneRenderer = null;

  function mirrorCamera() {
    if (!paneRenderer) return;
    const mc = renderer.camera;
    const pc = paneRenderer.camera;
    const bottom = mc.insets.bottom;
    if (pc.insets.bottom !== bottom) paneRenderer.setInsets({ bottom });
    if (pc.cx !== mc.cx || pc.cy !== mc.cy || pc.zoom !== mc.zoom || pc.rotation !== mc.rotation) {
      pc.set({ cx: mc.cx, cy: mc.cy, zoom: mc.zoom, rotation: mc.rotation });
      paneRenderer.requestRender();
    }
  }

  // Runs inside every MAIN frame (hidden overlay = always on): the pane follows whatever the main camera just did.
  registerOverlay({
    id: 'whatif-camsync', label: 'Compare pane camera', group: 'Compare', hidden: true, layer: 'over', order: 9990,
    draw(ctx, view) {
      if (!view.state.whatifPane) mirrorCamera();
    },
  });

  function tags(state) {
    const wi = whatifState(state);
    const replay = state.mode === 'replay';
    const inSync = compareInSync(state);
    tagA.textContent = `A \u00b7 ${replay && inSync ? describeResult(state.compare.result) : 'snapshot'}`;
    tagB.textContent = `B \u00b7 ${replay && state.sim.result ? describeResult(state.sim.result) : 'current play'}`;
    tagA.hidden = !wi.a;
  }

  function apply() {
    const state = store.getState();
    const wi = whatifState(state);
    const on = !!(wi.split && wi.a);
    if (on && !paneRenderer) {
      stage.classList.add('gl-whatif--split');
      pane.hidden = false;
      tagB.hidden = false;
      renderer.resize();
      paneRenderer = createRenderer({ canvas, store: paneStore });
      paneRenderer.userMoved(); // no automatic re-fitting: the camera is a mirror of the main one
      mirrorCamera();
      renderer.requestRender();
    } else if (!on && paneRenderer) {
      paneRenderer.destroy();
      paneRenderer = null;
      pane.hidden = true;
      tagB.hidden = true;
      stage.classList.remove('gl-whatif--split');
      renderer.resize();
      renderer.requestRender();
    }
    if (on) tags(state);
  }

  const unsub = [
    store.subscribe((s) => [whatifState(s).split, whatifState(s).a], apply),
    store.subscribe((s) => [s.compare, s.sim.result, s.mode], () => { if (paneRenderer) tags(store.getState()); }),
  ];
  apply();

  return {
    el: pane,
    isOpen: () => paneRenderer !== null,
    renderer: () => paneRenderer,
    destroy() {
      for (const u of unsub) u();
      if (paneRenderer) paneRenderer.destroy();
      paneRenderer = null;
      pane.remove();
      tagB.remove();
      stage.classList.remove('gl-whatif--split');
    },
  };
}
