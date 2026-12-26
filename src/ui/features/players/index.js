// GRIDIRON LAB - Phase 3 feature "players": the player attributes editor (docs/UI_GUIDE.md section 9).
// One panel with three views: Edit (ratings of the selected player with live derived numbers, archetype and tier
// presets, reset), Roster (all 22, sortable, group edit) and Match-up (two players side by side).

import { mountPlayersPanel } from './panel.js';

export const PLAYERS_PANEL_ID = 'players';

export function registerPlayersFeature(ctx) {
  ctx.registerPanel({
    id: PLAYERS_PANEL_ID, title: 'Attributes', icon: 'player', region: 'right', mobileTab: 'players', order: 300,
    mount: mountPlayersPanel,
  });
}
