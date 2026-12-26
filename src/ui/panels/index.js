// GRIDIRON LAB - the panels that ship with the foundation. To add a panel: create src/ui/panels/<name>.js that exports
// a register function (see decisionLog.js), import it here and call it in registerCorePanels(). Order inside a
// region / mobile tab comes from each panel's `order`, not from this list.

import { registerPlaySetupPanel } from './playSetup.js';
import { registerRosterPanel } from './roster.js';
import { registerInspectorPanel } from './inspector.js';
import { registerDefenseSetupPanel } from './defenseSetup.js';
import { registerViewPanel } from './viewPanel.js';
import { registerDecisionLogPanel } from './decisionLog.js';
import { registerSummaryPanel } from './summary.js';

export function registerCorePanels() {
  registerPlaySetupPanel();
  registerRosterPanel();
  registerInspectorPanel();
  registerDefenseSetupPanel();
  registerViewPanel();
  registerDecisionLogPanel();
  registerSummaryPanel();
}
