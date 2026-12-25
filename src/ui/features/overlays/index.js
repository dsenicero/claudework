// GRIDIRON LAB - film-study overlays feature (docs/UI_GUIDE.md section 9; feature id 'overlays').
//
// Registers the analysis overlays of catalog.js (own: true) through the overlay registry. Their toggles, the presets
// and the colour legend are rendered by src/ui/overlayMenu.js (the Layers popover on the field and the View panel),
// which reads the same catalogue, so this feature needs no panel of its own.
//
//   separation   Offense       ring + yards to the nearest defender
//   leverage     Defense       inside / outside, over / under of every coverage pair
//   conflict     Defense       zone defenders in a high-low or horizontal bind (replay)
//   qb-vision    Quarterback   recorded vision cone, look point and current read (replay)
//   lanes        Quarterback   QB -> receiver lanes coloured by obstruction
//   windows      Quarterback   recorded window score + window size at the projected catch point (replay)
//   catch-point  Quarterback   projected catch points, ball flight arc / height, landing and catch spot (replay)
//   pressure     Protection    pocket shape, rusher distance and time to the quarterback
//   blocking     Protection    engaged pairs and who is winning (replay)
//   pursuit      Movement      intercept lines after the catch, graded against the real pursuit direction (replay)

import { OVERLAY_INFO } from './catalog.js';
import { DRAW } from './draw.js';

/** Overlay ids this feature registers, in catalogue order. */
export const OVERLAY_IDS = Object.freeze(OVERLAY_INFO.filter((o) => o.own).map((o) => o.id));

export function registerOverlaysFeature(ctx) {
  for (let i = 0; i < OVERLAY_INFO.length; i++) {
    const o = OVERLAY_INFO[i];
    if (!o.own) continue;
    ctx.registerOverlay({
      id: o.id, label: o.label, group: o.group, defaultOn: false, layer: o.layer, order: o.order,
      modes: o.modes || null, draw: DRAW[o.id],
    });
  }
}
