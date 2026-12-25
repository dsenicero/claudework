// GRIDIRON LAB - offense designer feature (docs/UI_GUIDE.md section 9): route editor, concept / flip / mirror,
// pre-snap motion, protection, quarterback read order and the live legality checker, in one panel.
// Pure logic: ./edits.js, ./legality.js, ./catalog.js (tests/ui-offense/). DOM: ./panel.js. CSS: styles/offense.css.

import { mountOffensePanel } from './panel.js';

export const OFFENSE_PANEL_ID = 'offense';

export function registerOffenseFeature(ctx) {
  ctx.registerPanel({ id: OFFENSE_PANEL_ID, title: 'Designer', icon: 'edit', region: 'left', mobileTab: 'design', order: 600, mount: mountOffensePanel });
}
