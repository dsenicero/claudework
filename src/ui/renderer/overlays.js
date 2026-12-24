// GRIDIRON LAB - overlay registry (docs/UI_GUIDE.md section 4). No DOM dependency.
//
//   registerOverlay({
//     id: 'separation',            unique; registering an existing id REPLACES it
//     label: 'Separation',         chip text
//     group: 'Offense',            chip group heading ('Offense' | 'Defense' | 'Movement' | 'Quarterback' | 'Analysis' | ...)
//     defaultOn: false,
//     layer: 'under' | 'over',     drawn before (default) or after the player markers
//     modes: ['design', 'replay'], optional: skip the overlay entirely in other modes
//     order: 100,                  draw / chip order inside the layer (ascending)
//     hidden: false,               true = no chip (always drawn; used by the editor adornments)
//     draw(ctx2d, view) { ... }
//   });
//
// `ctx2d` is in CSS-pixel screen space (the device-pixel-ratio scale is already applied). `view` is described in
// renderer.js (buildView): { camera, toScreen(x, y, out), zoom, frame, recording, play, state, mode, selection,
// assignments, width, height, now, playerById(id) }. Overlays only READ the view: never mutate frame, recording or play.

const defs = [];
const listeners = [];
let sorted = null;

function emit() {
  sorted = null;
  for (let i = 0; i < listeners.length; i++) listeners[i]();
}

export function registerOverlay(def) {
  if (!def || typeof def.id !== 'string' || !def.id) throw new TypeError('registerOverlay: id is required');
  if (typeof def.draw !== 'function') throw new TypeError(`registerOverlay(${def.id}): draw(ctx, view) is required`);
  const entry = {
    id: def.id,
    label: typeof def.label === 'string' ? def.label : def.id,
    group: typeof def.group === 'string' ? def.group : 'Other',
    defaultOn: !!def.defaultOn,
    layer: def.layer === 'over' ? 'over' : 'under',
    modes: Array.isArray(def.modes) ? def.modes.slice() : null,
    order: Number.isFinite(def.order) ? def.order : 100,
    hidden: !!def.hidden,
    draw: def.draw,
    seq: defs.length,
  };
  const i = defs.findIndex((d) => d.id === entry.id);
  if (i >= 0) {
    entry.seq = defs[i].seq;
    defs[i] = entry;
  } else defs.push(entry);
  emit();
  return entry;
}

export function unregisterOverlay(id) {
  const i = defs.findIndex((d) => d.id === id);
  if (i < 0) return false;
  defs.splice(i, 1);
  emit();
  return true;
}

/** All overlays in draw order (order, then registration order). The returned array is cached: do not mutate it. */
export function listOverlays() {
  if (!sorted) sorted = defs.slice().sort((a, b) => a.order - b.order || a.seq - b.seq);
  return sorted;
}

export function getOverlay(id) {
  for (let i = 0; i < defs.length; i++) if (defs[i].id === id) return defs[i];
  return null;
}

/** Chips model: [{ group, items: [overlay...] }] for overlays that are not hidden, groups in first-seen order. */
export function overlayGroups() {
  const out = [];
  const list = listOverlays();
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (d.hidden) continue;
    let g = out.find((x) => x.group === d.group);
    if (!g) {
      g = { group: d.group, items: [] };
      out.push(g);
    }
    g.items.push(d);
  }
  return out;
}

/** Is the overlay enabled for this state? (user toggle, else defaultOn; hidden overlays are always on). */
export function overlayEnabled(def, state) {
  if (def.modes && def.modes.indexOf(state.mode) < 0) return false;
  if (def.hidden) return true;
  const v = state.overlays[def.id];
  return v === undefined ? def.defaultOn : !!v;
}

/** Listen for registry changes (a late registerOverlay): returns an unsubscribe function. */
export function onOverlaysChanged(fn) {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

/**
 * Draw every enabled overlay of one layer. A throwing overlay is disabled for the session (and reported once) so one
 * broken panel cannot blank the field.
 */
export function drawOverlays(ctx, view, layer, onError) {
  const list = listOverlays();
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (d.layer !== layer || d.broken || !overlayEnabled(d, view.state)) continue;
    ctx.save();
    try {
      d.draw(ctx, view);
    } catch (err) {
      d.broken = true;
      if (onError) onError(d, err);
    }
    ctx.restore();
  }
}
