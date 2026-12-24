// Panel registry and overlay registry: the two plug-in points every feature module uses. No DOM.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  registerPanel, unregisterPanel, listPanels, getPanel, panelsForRegion, panelsForTab, onPanelsChanged, MOBILE_TABS, REGIONS,
} from '../../src/ui/panels/registry.js';
import {
  registerOverlay, unregisterOverlay, listOverlays, getOverlay, overlayGroups, overlayEnabled, onOverlaysChanged, drawOverlays,
} from '../../src/ui/renderer/overlays.js';
import { registerCorePanels } from '../../src/ui/panels/index.js';
import { registerBasicOverlays } from '../../src/ui/renderer/basicOverlays.js';
import { currentEventIndex, filterEvents } from '../../src/ui/panels/decisionLog.js';

const mount = () => ({});

test('mobile tabs and regions are the contract ones', () => {
  assert.deepEqual(MOBILE_TABS.map((t) => t.id), ['design', 'players', 'defense', 'replay', 'analyze', 'more']);
  assert.deepEqual(MOBILE_TABS.map((t) => t.label), ['Design', 'Players', 'Defense', 'Replay', 'Analyze', 'More']);
  assert.deepEqual(REGIONS.slice(), ['left', 'right', 'bottom']);
});

test('registerPanel validates, fills defaults, orders and replaces by id', () => {
  assert.throws(() => registerPanel({ title: 'x', mount }), TypeError);
  assert.throws(() => registerPanel({ id: 't-bad' }), TypeError);
  let changes = 0;
  const off = onPanelsChanged(() => { changes++; });
  const a = registerPanel({ id: 't-a', title: 'A', region: 'bottom', mobileTab: 'analyze', order: 50, mount });
  const b = registerPanel({ id: 't-b', region: 'bottom', order: 5, mount });
  const c = registerPanel({ id: 't-c', region: 'sideways', mobileTab: 'nope', mount });
  assert.equal(changes, 3);
  assert.equal(b.title, 't-b');
  assert.equal(b.mobileTab, 'analyze', 'bottom panels default to the Analyze tab');
  assert.equal(c.region, 'right');
  assert.equal(c.mobileTab, 'defense');
  assert.equal(c.order, 100);
  assert.deepEqual(panelsForRegion('bottom').filter((p) => p.id.startsWith('t-')).map((p) => p.id), ['t-b', 't-a']);
  assert.deepEqual(panelsForTab('analyze').filter((p) => p.id.startsWith('t-')).map((p) => p.id), ['t-b', 't-a']);
  assert.equal(getPanel('t-a'), a);
  // Re-registering replaces in place (same slot in the tie-break order).
  const a2 = registerPanel({ id: 't-a', title: 'A2', region: 'left', mobileTab: 'design', mount });
  assert.equal(getPanel('t-a'), a2);
  assert.equal(listPanels().filter((p) => p.id === 't-a').length, 1);
  assert.equal(panelsForRegion('left').some((p) => p.id === 't-a'), true);
  assert.equal(unregisterPanel('t-a'), true);
  assert.equal(unregisterPanel('t-a'), false);
  unregisterPanel('t-b');
  unregisterPanel('t-c');
  off();
  const n = changes;
  registerPanel({ id: 't-d', mount });
  unregisterPanel('t-d');
  assert.equal(changes, n, 'unsubscribed listener is not called');
});

test('core panels: every desktop region and the reference Decision Log are registered', () => {
  registerCorePanels();
  const ids = listPanels().map((p) => p.id);
  for (const id of ['play-setup', 'roster', 'inspector', 'defense-setup', 'view', 'decision-log', 'summary']) assert.ok(ids.includes(id), id);
  for (const r of REGIONS) assert.ok(panelsForRegion(r).length >= 1, `region ${r} has a panel`);
  for (const t of MOBILE_TABS) assert.ok(panelsForTab(t.id).length >= 1, `mobile tab ${t.id} has a panel`);
  const log = getPanel('decision-log');
  assert.deepEqual([log.region, log.mobileTab, log.title], ['bottom', 'replay', 'Decision Log']);
  assert.equal(panelsForRegion('bottom')[0].id, 'decision-log');
  registerCorePanels();
  assert.equal(listPanels().length, ids.length, 'registering twice does not duplicate');
});

test('decision log helpers: current event by tick, QB filter', () => {
  const ev = [{ tick: 0, type: 'snap' }, { tick: 25, type: 'read_start', actor: 'QB' }, { tick: 25, type: 'route_break', actor: 'Z' }, { tick: 90, type: 'throw_release', actor: 'QB' }, { tick: 130, type: 'catch', actor: 'Z' }];
  assert.equal(currentEventIndex(ev, -1), -1);
  assert.equal(currentEventIndex(ev, 0), 0);
  assert.equal(currentEventIndex(ev, 24.9), 0);
  assert.equal(currentEventIndex(ev, 25), 2, 'the last event at the cursor tick');
  assert.equal(currentEventIndex(ev, 1000), 4);
  assert.equal(currentEventIndex([], 5), -1);
  assert.equal(filterEvents(ev, 'all'), ev);
  assert.deepEqual(filterEvents(ev, 'qb').map((e) => e.type), ['read_start', 'throw_release']);
});

test('registerOverlay validates, orders by (order, registration), groups and replaces by id', () => {
  assert.throws(() => registerOverlay({ label: 'x', draw() {} }), TypeError);
  assert.throws(() => registerOverlay({ id: 'o-bad' }), TypeError);
  let changes = 0;
  const off = onOverlaysChanged(() => { changes++; });
  registerOverlay({ id: 'o-b', label: 'B', group: 'Test', order: 20, draw() {} });
  registerOverlay({ id: 'o-a', label: 'A', group: 'Test', order: 10, defaultOn: true, layer: 'over', modes: ['replay'], draw() {} });
  registerOverlay({ id: 'o-h', group: 'Test', hidden: true, draw() {} });
  assert.equal(changes, 3);
  const mine = listOverlays().filter((o) => o.id.startsWith('o-')).map((o) => o.id);
  assert.deepEqual(mine, ['o-a', 'o-b', 'o-h']);
  assert.equal(listOverlays(), listOverlays(), 'the sorted list is cached between changes');
  const g = overlayGroups().find((x) => x.group === 'Test');
  assert.deepEqual(g.items.map((o) => o.id), ['o-a', 'o-b'], 'hidden overlays get no chip');
  const a = getOverlay('o-a');
  assert.deepEqual([a.layer, a.defaultOn, a.order], ['over', true, 10]);
  assert.deepEqual([getOverlay('o-b').layer, getOverlay('o-b').defaultOn, getOverlay('o-h').label], ['under', false, 'o-h']);
  registerOverlay({ id: 'o-b', label: 'B2', group: 'Test', order: 20, draw() {} });
  assert.equal(getOverlay('o-b').label, 'B2');
  assert.equal(listOverlays().filter((o) => o.id === 'o-b').length, 1);
  off();
  for (const id of ['o-a', 'o-b', 'o-h']) assert.equal(unregisterOverlay(id), true);
  assert.equal(unregisterOverlay('o-a'), false);
  assert.equal(getOverlay('o-a'), null);
});

test('overlayEnabled: user toggle beats defaultOn; modes gate; hidden overlays are always on', () => {
  const def = { id: 'x', defaultOn: true, modes: null, hidden: false };
  assert.equal(overlayEnabled(def, { mode: 'design', overlays: {} }), true);
  assert.equal(overlayEnabled(def, { mode: 'design', overlays: { x: false } }), false);
  assert.equal(overlayEnabled({ ...def, defaultOn: false }, { mode: 'design', overlays: {} }), false);
  assert.equal(overlayEnabled({ ...def, defaultOn: false }, { mode: 'design', overlays: { x: true } }), true);
  assert.equal(overlayEnabled({ ...def, modes: ['replay'] }, { mode: 'design', overlays: { x: true } }), false);
  assert.equal(overlayEnabled({ ...def, modes: ['replay'] }, { mode: 'replay', overlays: {} }), true);
  assert.equal(overlayEnabled({ ...def, hidden: true, defaultOn: false }, { mode: 'design', overlays: { x: false } }), true);
});

test('drawOverlays: draws the enabled ones of a layer in order, isolates canvas state, disables a throwing overlay', () => {
  const calls = [];
  const ctx = { saved: 0, save() { this.saved++; }, restore() { this.saved--; } };
  registerOverlay({ id: 'd-1', order: 1, defaultOn: true, draw: (c, v) => calls.push(['d-1', c === ctx, v.tag]) });
  registerOverlay({ id: 'd-2', order: 2, defaultOn: true, layer: 'over', draw: () => calls.push(['d-2']) });
  registerOverlay({ id: 'd-3', order: 3, defaultOn: false, draw: () => calls.push(['d-3']) });
  registerOverlay({ id: 'd-4', order: 4, defaultOn: true, draw: () => { calls.push(['d-4']); throw new Error('bad overlay'); } });
  registerOverlay({ id: 'd-5', order: 5, defaultOn: true, draw: () => calls.push(['d-5']) });
  const view = { tag: 'v', state: { mode: 'design', overlays: {} } };
  const errors = [];
  drawOverlays(ctx, view, 'under', (d, e) => errors.push([d.id, e.message]));
  assert.deepEqual(calls.filter((c) => c[0].startsWith('d-')), [['d-1', true, 'v'], ['d-4'], ['d-5']]);
  assert.deepEqual(errors, [['d-4', 'bad overlay']]);
  assert.equal(ctx.saved, 0, 'save / restore are balanced even when an overlay throws');
  calls.length = 0;
  drawOverlays(ctx, view, 'under', () => errors.push('again'));
  assert.deepEqual(calls.map((c) => c[0]), ['d-1', 'd-5'], 'the broken overlay stays disabled');
  assert.equal(errors.length, 1);
  calls.length = 0;
  drawOverlays(ctx, { ...view, state: { mode: 'design', overlays: { 'd-3': true, 'd-1': false } } }, 'under');
  assert.deepEqual(calls.map((c) => c[0]), ['d-3', 'd-5']);
  calls.length = 0;
  drawOverlays(ctx, view, 'over');
  assert.deepEqual(calls.map((c) => c[0]), ['d-2']);
  for (const id of ['d-1', 'd-2', 'd-3', 'd-4', 'd-5']) unregisterOverlay(id);
});

test('basic overlays: routes, trails, man lines, zones and velocity vectors are registered with chips', () => {
  registerBasicOverlays();
  const byId = Object.fromEntries(listOverlays().map((o) => [o.id, o]));
  for (const id of ['routes', 'trails', 'man', 'zones', 'velocity']) assert.ok(byId[id], id);
  assert.deepEqual([byId.routes.defaultOn, byId.zones.defaultOn, byId.man.defaultOn, byId.velocity.defaultOn], [true, true, true, false]);
  assert.deepEqual(byId.trails.modes, ['replay']);
  const groups = overlayGroups().map((g) => g.group);
  for (const g of ['Offense', 'Defense', 'Movement']) assert.ok(groups.includes(g), g);
});
