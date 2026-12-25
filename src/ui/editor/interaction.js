// GRIDIRON LAB - field interaction: one pointer-event state machine for mouse, touch and pen.
//
//   one pointer on a player (design mode)        drag = move his alignment          tap = select
//   one pointer on a route handle                drag = reshape the route           tap = select the point
//                                                long-press / right-click = cut menu (sharp / round / speed / delete)
//   one pointer on a "+" between two points      tap or drag = insert a control point there
//   one pointer on empty field                   drag = pan the camera              tap = deselect
//   two pointers                                 pinch zoom + two-finger pan (cancels any drag in progress)
//   wheel                                        zoom at the cursor
//   "draw route" tool (ui.tool === 'draw')       tap successive spots to lay a new route for the selected receiver;
//                                                double-tap or the Done button finishes
//
// Every edit goes through store.dispatch(actions.updatePlay(mutator, { coalesce })) so one gesture is ONE undo step.
// In replay mode only selection, pan and zoom are active: a recording is never edited.
// The editor's handles, guides and read-out are drawn by a hidden overlay registered here.

import { actions, findPlayer } from '../store.js';
import { registerOverlay } from '../renderer/overlays.js';
import { routeWorldPoints } from '../renderer/basicOverlays.js';
import { lateral, depth } from '../format.js';
import { menu } from '../widgets.js';
import { ROUTE_MAX_POINTS } from '../../offense/playbuilder.js';
import {
  GRID_STEP, movePlayer, moveRoutePoint, insertRoutePoint, deleteRoutePoint, setRoutePointCut, setRoute, canRunRoute,
  alignmentGuides, pickNearest,
} from './edits.js';

const LONG_PRESS_MS = 520;
const DOUBLE_TAP_MS = 340;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const ACCENT = '#35d0ba';

export function createInteraction(opts) {
  const canvas = opts.canvas;
  const store = opts.store;
  const renderer = opts.renderer;
  const camera = renderer.camera;
  const pointers = new Map(); // pointerId -> { x, y, type }
  let gesture = null;
  let gestureSeq = 0;
  let pinch = null;
  let pressTimer = 0;
  let lastTap = { t: 0, x: 0, y: 0 };
  let drawing = null; // { playerId, key, points: [{dx,dy}] } while the draw-route tool is laying points
  let hover = null; // read-out shown while dragging: { x, y, lines: [..] }
  let guides = null; // { depth: bool, lateral: bool, wx, wy }
  let openMenu = null;
  const w = { x: 0, y: 0 };
  const s = { x: 0, y: 0 };

  function local(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  function snapStep() {
    return store.getState().ui.snap ? GRID_STEP : 0;
  }

  function selectedRoutePlayer(state) {
    if (state.mode !== 'design' || !state.selection.playerId) return null;
    const hit = findPlayer(state.play, state.selection.playerId);
    return hit && hit.team === 'O' && hit.player.route ? hit.player : null;
  }

  /**
   * What is under a screen point? -> { kind: 'handle' | 'add' | 'player', ... } | null.
   * Touch gets a >= 22 px radius; a mouse can be precise.
   */
  function hitTest(sx, sy, pointerType) {
    const state = store.getState();
    const touch = pointerType === 'touch';
    const view = renderer.view;
    const mr = view.markerRadius;
    if (state.mode === 'design' && state.ui.tool !== 'draw') {
      const pl = selectedRoutePlayer(state);
      if (pl) {
        const pts = routeWorldPoints(state.play, pl);
        const handles = [];
        for (let i = 1; i < pts.length; i++) {
          camera.worldToScreen(pts[i].x, pts[i].y, s);
          handles.push({ x: s.x, y: s.y, kind: 'handle', playerId: pl.id, index: i - 1 });
        }
        const h = pickNearest(handles, sx, sy, touch ? 22 : 13);
        if (h) return h;
        const adds = [];
        for (let i = 0; i + 1 < pts.length; i++) {
          camera.worldToScreen((pts[i].x + pts[i + 1].x) / 2, (pts[i].y + pts[i + 1].y) / 2, s);
          // The "+" is only offered where the segment is long enough to hold it clear of its end handles.
          camera.worldToScreen(pts[i].x, pts[i].y, w);
          if (Math.hypot(s.x - w.x, s.y - w.y) < 20) continue;
          adds.push({ x: s.x, y: s.y, kind: 'add', playerId: pl.id, index: i, wx: (pts[i].x + pts[i + 1].x) / 2, wy: (pts[i].y + pts[i + 1].y) / 2 });
        }
        const a = pickNearest(adds, sx, sy, touch ? 20 : 11);
        if (a) return a;
      }
    }
    const list = view.frame.players;
    const items = [];
    for (let i = 0; i < list.length; i++) {
      camera.worldToScreen(list[i].x, list[i].y, s);
      items.push({ x: s.x, y: s.y, kind: 'player', playerId: list[i].id, team: list[i].team, wx: list[i].x, wy: list[i].y });
    }
    // While drawing a route the field itself is the target: only a tap squarely on a marker picks that player.
    if (state.mode === 'design' && state.ui.tool === 'draw') return pickNearest(items, sx, sy, mr + 3);
    return pickNearest(items, sx, sy, touch ? Math.max(22, mr + 9) : Math.max(12, mr + 4));
  }

  function clearPress() {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = 0;
    }
  }

  function endDrag() {
    if (gesture && (gesture.kind === 'player' || gesture.kind === 'handle')) store.dispatch(actions.endGesture());
    hover = null;
    guides = null;
  }

  function handleMenu(playerId, index, clientX, clientY) {
    const state = store.getState();
    const hit = findPlayer(state.play, playerId);
    if (!hit || !hit.player.route || !hit.player.route.points[index]) return;
    const cut = hit.player.route.points[index].cut || 'sharp';
    const setCut = (c) => store.dispatch(actions.updatePlay((d) => { setRoutePointCut(d, playerId, index, c); }));
    if (openMenu) openMenu.close();
    openMenu = menu({
      label: 'Route point',
      anchor: { x: clientX + 6, y: clientY + 6 },
      items: [
        { label: 'Sharp cut', checked: cut === 'sharp', onSelect: () => setCut('sharp'), dataset: { gl: 'cut-sharp' } },
        { label: 'Rounded cut', checked: cut === 'round', onSelect: () => setCut('round'), dataset: { gl: 'cut-round' } },
        { label: 'Speed cut', checked: cut === 'speed', onSelect: () => setCut('speed'), dataset: { gl: 'cut-speed' } },
        'separator',
        { label: 'Delete point', icon: 'trash', danger: true, dataset: { gl: 'cut-delete' }, onSelect: () => store.dispatch(actions.updatePlay((d) => { deleteRoutePoint(d, playerId, index); })) },
      ],
      onClose: () => { openMenu = null; },
    });
  }

  // ---- draw-route tool --------------------------------------------------------------------------------------

  function finishDrawing() {
    if (drawing) store.dispatch(actions.endGesture());
    drawing = null;
    if (store.getState().ui.tool !== 'select') store.dispatch(actions.setUi({ tool: 'select' }));
    renderer.requestRender();
  }

  function drawTap(pos) {
    const state = store.getState();
    const hit = state.selection.playerId ? findPlayer(state.play, state.selection.playerId) : null;
    if (!hit || hit.team !== 'O' || !canRunRoute(hit.player)) {
      if (opts.toast) opts.toast('Select a receiver, tight end or back first, then tap the field to draw his route.');
      return;
    }
    const id = hit.player.id;
    if (!drawing || drawing.playerId !== id) {
      gestureSeq++;
      drawing = { playerId: id, key: `draw:${id}:${gestureSeq}`, points: [] };
    }
    camera.screenToWorld(pos.x, pos.y, w);
    const sx = state.play.situation.losX + hit.player.align.dx;
    const sy = state.play.situation.ballY + hit.player.align.dy;
    if (drawing.points.length >= ROUTE_MAX_POINTS) {
      if (opts.toast) opts.toast(`A route can have at most ${ROUTE_MAX_POINTS} points.`);
      return;
    }
    drawing.points.push({ dx: w.x - sx, dy: w.y - sy, cut: 'sharp' });
    const pts = drawing.points.slice();
    const step = snapStep();
    store.dispatch(actions.updatePlay((d) => { setRoute(d, id, pts, { snap: step }); }, { coalesce: drawing.key }));
  }

  // ---- pointer handlers -------------------------------------------------------------------------------------

  function onDown(ev) {
    if (ev.pointerType === 'mouse' && ev.button === 1) return;
    try { canvas.setPointerCapture(ev.pointerId); } catch (err) { /* synthetic pointers cannot be captured */ }
    const pos = local(ev);
    pointers.set(ev.pointerId, { x: pos.x, y: pos.y, type: ev.pointerType });
    clearPress();
    if (pointers.size === 2) {
      // Second finger: whatever the first was doing stops, the pair now drives the camera.
      endDrag();
      gesture = { kind: 'pinch' };
      const it = Array.from(pointers.values());
      pinch = { d: Math.hypot(it[0].x - it[1].x, it[0].y - it[1].y) || 1, cx: (it[0].x + it[1].x) / 2, cy: (it[0].y + it[1].y) / 2 };
      ev.preventDefault();
      return;
    }
    if (pointers.size > 2) return;
    const state = store.getState();
    const hit = hitTest(pos.x, pos.y, ev.pointerType);
    gesture = { kind: 'pending', id: ev.pointerId, hit, x0: pos.x, y0: pos.y, lx: pos.x, ly: pos.y, type: ev.pointerType, offX: 0, offY: 0, right: ev.button === 2 };
    const drawTool = state.mode === 'design' && state.ui.tool === 'draw';
    if (hit && hit.kind === 'player') {
      if (state.selection.playerId !== hit.playerId) {
        store.dispatch(actions.select(hit.playerId));
        if (drawTool) drawing = null; // a different receiver: the next tap starts HIS route
        gesture.selectedNow = true;
      }
      camera.worldToScreen(hit.wx, hit.wy, s);
      gesture.offX = s.x - pos.x;
      gesture.offY = s.y - pos.y;
    } else if (hit && hit.kind === 'handle') {
      store.dispatch(actions.select(hit.playerId, hit.index));
      gesture.offX = hit.x - pos.x;
      gesture.offY = hit.y - pos.y;
      if (ev.button === 2) {
        handleMenu(hit.playerId, hit.index, ev.clientX, ev.clientY);
        gesture = { kind: 'ignore' };
      } else {
        const cx = ev.clientX;
        const cy = ev.clientY;
        pressTimer = setTimeout(() => {
          pressTimer = 0;
          if (gesture && gesture.kind === 'pending') {
            handleMenu(hit.playerId, hit.index, cx, cy);
            gesture = { kind: 'ignore' };
          }
        }, LONG_PRESS_MS);
      }
    }
    if (ev.pointerType !== 'mouse') ev.preventDefault();
  }

  function startDrag(g) {
    const state = store.getState();
    const design = state.mode === 'design';
    const hit = g.hit;
    gestureSeq++;
    if (design && state.ui.tool !== 'draw' && hit && hit.kind === 'player') {
      g.kind = 'player';
      g.key = `move:${hit.playerId}:${gestureSeq}`;
    } else if (design && hit && hit.kind === 'handle') {
      g.kind = 'handle';
      g.key = `pt:${hit.playerId}:${hit.index}:${gestureSeq}`;
      g.index = hit.index;
    } else if (design && hit && hit.kind === 'add') {
      // Dragging the "+" inserts a point and keeps hold of it.
      const key = `ins:${hit.playerId}:${gestureSeq}`;
      const pl = findPlayer(state.play, hit.playerId).player;
      const sx = state.play.situation.losX + pl.align.dx;
      const sy = state.play.situation.ballY + pl.align.dy;
      let at = -1;
      store.dispatch(actions.updatePlay((d) => { at = insertRoutePoint(d, hit.playerId, hit.index, { dx: hit.wx - sx, dy: hit.wy - sy }); }, { coalesce: key }));
      if (at < 0) {
        g.kind = 'pan';
        return;
      }
      store.dispatch(actions.select(hit.playerId, at));
      g.kind = 'handle';
      g.key = key;
      g.index = at;
    } else g.kind = 'pan';
    canvas.classList.toggle('is-dragging', g.kind !== 'pan');
    canvas.classList.toggle('is-panning', g.kind === 'pan');
  }

  function dragPlayer(g, pos) {
    const state = store.getState();
    const id = g.hit.playerId;
    camera.screenToWorld(pos.x + g.offX, pos.y + g.offY, w);
    const dx = w.x - state.play.situation.losX;
    const dy = w.y - state.play.situation.ballY;
    const step = snapStep();
    let applied = null;
    store.dispatch(actions.updatePlay((d) => { applied = movePlayer(d, id, dx, dy, { snap: step }); }, { coalesce: g.key }));
    const now = findPlayer(store.getState().play, id);
    if (!now) return;
    const al = applied || now.player.align;
    const gd = alignmentGuides(store.getState().play, id, al.dx, al.dy);
    const wx = state.play.situation.losX + al.dx;
    const wy = state.play.situation.ballY + al.dy;
    guides = { depth: gd.depth.length > 0, lateral: gd.lateral.length > 0, wx, wy };
    const side = Math.min(wy, 53.333 - wy);
    hover = {
      x: pos.x, y: pos.y,
      lines: [`${now.player.label || id}  ${depth(al.dx)}`, `${lateral(al.dy)} of ball \u00b7 ${side.toFixed(1)} yd to sideline`],
    };
  }

  function dragHandle(g, pos) {
    const state = store.getState();
    const id = g.hit.playerId;
    const hit = findPlayer(state.play, id);
    if (!hit) return;
    camera.screenToWorld(pos.x + g.offX, pos.y + g.offY, w);
    const sx = state.play.situation.losX + hit.player.align.dx;
    const sy = state.play.situation.ballY + hit.player.align.dy;
    const step = snapStep();
    let p = null;
    store.dispatch(actions.updatePlay((d) => { p = moveRoutePoint(d, id, g.index, w.x - sx, w.y - sy, { snap: step }); }, { coalesce: g.key }));
    if (p) {
      const downfield = hit.player.align.dx + p.dx;
      hover = { x: pos.x, y: pos.y, lines: [`${hit.player.label || id} point ${g.index + 1}`, `${downfield >= 0 ? downfield.toFixed(1) + ' yd deep' : depth(downfield)} \u00b7 ${lateral(hit.player.align.dy + p.dy)}`] };
    }
  }

  function onMove(ev) {
    const pos = local(ev);
    const ptr = pointers.get(ev.pointerId);
    if (!ptr) {
      if (ev.pointerType === 'mouse') {
        const hit = hitTest(pos.x, pos.y, 'mouse');
        const state = store.getState();
        canvas.style.cursor = state.mode === 'design' && state.ui.tool === 'draw' ? 'crosshair' : hit ? 'pointer' : '';
      }
      return;
    }
    ptr.x = pos.x;
    ptr.y = pos.y;
    if (gesture && gesture.kind === 'pinch' && pointers.size >= 2 && pinch) {
      const it = Array.from(pointers.values());
      const d = Math.hypot(it[0].x - it[1].x, it[0].y - it[1].y) || 1;
      const cx = (it[0].x + it[1].x) / 2;
      const cy = (it[0].y + it[1].y) / 2;
      camera.panBy(cx - pinch.cx, cy - pinch.cy);
      camera.zoomAt(cx, cy, d / pinch.d);
      pinch.d = d;
      pinch.cx = cx;
      pinch.cy = cy;
      renderer.userMoved();
      ev.preventDefault();
      return;
    }
    const g = gesture;
    if (!g || g.id !== ev.pointerId) return;
    if (g.kind === 'pending') {
      const slop = g.type === 'touch' ? 8 : 4;
      if (Math.hypot(pos.x - g.x0, pos.y - g.y0) < slop) return;
      clearPress();
      startDrag(g);
    }
    if (g.kind === 'pan') {
      camera.panBy(pos.x - g.lx, pos.y - g.ly);
      renderer.userMoved();
    } else if (g.kind === 'player') dragPlayer(g, pos);
    else if (g.kind === 'handle') dragHandle(g, pos);
    g.lx = pos.x;
    g.ly = pos.y;
    if (ev.cancelable) ev.preventDefault();
  }

  function tap(g, ev) {
    const state = store.getState();
    const pos = { x: g.x0, y: g.y0 };
    const t = ev.timeStamp || 0;
    const dbl = t - lastTap.t < DOUBLE_TAP_MS && Math.hypot(pos.x - lastTap.x, pos.y - lastTap.y) < 26;
    lastTap = { t, x: pos.x, y: pos.y };
    const hit = g.hit;
    if (state.mode === 'design' && state.ui.tool === 'draw') {
      if (hit && hit.kind === 'player') return; // picking a receiver is not a route point
      if (dbl && drawing && drawing.points.length > 0) {
        finishDrawing();
        return;
      }
      drawTap(pos);
      return;
    }
    if (!hit) {
      if (state.selection.playerId !== null) store.dispatch(actions.select(null));
      return;
    }
    if (hit.kind === 'add' && state.mode === 'design') {
      const pl = findPlayer(state.play, hit.playerId).player;
      const sx = state.play.situation.losX + pl.align.dx;
      const sy = state.play.situation.ballY + pl.align.dy;
      let at = -1;
      store.dispatch(actions.updatePlay((d) => { at = insertRoutePoint(d, hit.playerId, hit.index, { dx: hit.wx - sx, dy: hit.wy - sy }, { snap: snapStep() }); }));
      if (at >= 0) store.dispatch(actions.select(hit.playerId, at));
    }
  }

  function onUp(ev) {
    const had = pointers.delete(ev.pointerId);
    try { canvas.releasePointerCapture(ev.pointerId); } catch (err) { /* not captured */ }
    if (!had) return;
    clearPress();
    canvas.classList.remove('is-dragging', 'is-panning');
    if (gesture && gesture.kind === 'pinch') {
      pinch = null;
      gesture = pointers.size === 0 ? null : { kind: 'ignore' }; // the finger left over must lift before a new gesture
      return;
    }
    const g = gesture;
    if (!g || (g.id !== undefined && g.id !== ev.pointerId)) {
      if (pointers.size === 0) gesture = null;
      return;
    }
    if (g.kind === 'pending' && ev.type !== 'pointercancel' && !g.right) tap(g, ev);
    else endDrag();
    gesture = null;
    renderer.requestRender();
  }

  function onWheel(ev) {
    ev.preventDefault();
    const pos = local(ev);
    const unit = ev.deltaMode === 1 ? 18 : 1;
    const k = ev.ctrlKey ? 0.012 : 0.0016; // ctrl+wheel is a trackpad pinch: finer steps
    camera.zoomAt(pos.x, pos.y, Math.exp(-ev.deltaY * unit * k));
    renderer.userMoved();
  }

  function onContext(ev) {
    ev.preventDefault();
  }

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContext);

  // Leaving the draw tool by any route (Done button, Escape, running the play) closes the gesture.
  const unsubTool = store.subscribe((st) => st.ui.tool, (tool) => {
    if (tool !== 'draw' && drawing) {
      drawing = null;
      store.dispatch(actions.endGesture());
    }
    canvas.style.cursor = '';
  });

  // ---- editor overlay ---------------------------------------------------------------------------------------

  function drawEditor(ctx, view) {
    const state = view.state;
    const pl = selectedRoutePlayer(state);
    if (pl) {
      const pts = routeWorldPoints(state.play, pl);
      const draw = state.ui.tool === 'draw';
      if (!draw) {
        for (let i = 0; i + 1 < pts.length; i++) {
          view.toScreen((pts[i].x + pts[i + 1].x) / 2, (pts[i].y + pts[i + 1].y) / 2, s);
          view.toScreen(pts[i].x, pts[i].y, w);
          if (Math.hypot(s.x - w.x, s.y - w.y) < 20) continue;
          ctx.beginPath();
          ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(9,13,18,0.82)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(53,208,186,0.8)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(s.x - 3.5, s.y);
          ctx.lineTo(s.x + 3.5, s.y);
          ctx.moveTo(s.x, s.y - 3.5);
          ctx.lineTo(s.x, s.y + 3.5);
          ctx.strokeStyle = ACCENT;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
      for (let i = 1; i < pts.length; i++) {
        view.toScreen(pts[i].x, pts[i].y, s);
        const on = state.selection.routePointIndex === i - 1;
        ctx.beginPath();
        if (pts[i].cut === 'sharp') ctx.rect(s.x - 6, s.y - 6, 12, 12); // square = sharp plant, circle = rounded / speed
        else ctx.arc(s.x, s.y, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = on ? ACCENT : '#0b1016';
        ctx.fill();
        ctx.strokeStyle = on ? '#ffffff' : ACCENT;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    if (guides) {
      ctx.setLineDash([4, 5]);
      ctx.strokeStyle = 'rgba(53,208,186,0.75)';
      ctx.lineWidth = 1;
      if (guides.depth) {
        view.toScreen(guides.wx, 0, s);
        view.toScreen(guides.wx, 53.333, w);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(w.x, w.y);
        ctx.stroke();
      }
      if (guides.lateral) {
        view.toScreen(guides.wx - 30, guides.wy, s);
        view.toScreen(guides.wx + 40, guides.wy, w);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(w.x, w.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    if (hover) {
      ctx.font = `600 12px ${FONT}`;
      let tw = 0;
      for (let i = 0; i < hover.lines.length; i++) tw = Math.max(tw, ctx.measureText(hover.lines[i]).width);
      const bw = tw + 18;
      const bh = hover.lines.length * 16 + 10;
      let bx = hover.x + 18;
      let by = hover.y - bh - 22;
      if (bx + bw > view.width - 6) bx = hover.x - bw - 18;
      if (bx < 6) bx = 6;
      if (by < 6) by = hover.y + 26;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 6);
      else ctx.rect(bx, by, bw, bh);
      ctx.fillStyle = 'rgba(9,13,18,0.92)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(53,208,186,0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < hover.lines.length; i++) {
        ctx.fillStyle = i === 0 ? '#ffffff' : 'rgba(214,224,234,0.92)';
        ctx.fillText(hover.lines[i], bx + 9, by + 13 + i * 16);
      }
    }
  }

  registerOverlay({ id: 'editor', label: 'Editor handles', group: 'Editor', hidden: true, layer: 'over', order: 1000, modes: ['design'], draw: drawEditor });

  function destroy() {
    clearPress();
    unsubTool();
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onUp);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onContext);
  }

  return { hitTest, finishDrawing, destroy, isDrawing: () => drawing !== null };
}
