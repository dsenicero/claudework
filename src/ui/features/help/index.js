// GRIDIRON LAB - Phase 3 feature "help" (docs/UI_GUIDE.md section 9).
//   Help panel ('help')    the lab loop in plain English, where every tool lives, shortcuts and touch gestures, and
//                          what the numbers are (simulated estimates from a deterministic engine).
//   First-run hint         a small dismissible card over the field the first time the app opens; "Got it" is
//                          remembered in browser storage (key help/seen). The Help panel can show it again.
// Nothing here reads or writes the play: it is view chrome only.

import { SHORTCUT_HELP } from '../../shortcuts.js';
import { storageGet, storageSet, storageRemove } from '../../storage.js';

export const HELP_PANEL_ID = 'help';
export const HELP_SEEN_KEY = 'help/seen';

export const LAB_LOOP = Object.freeze([
  ['Design', 'Pick a formation, a concept and a coverage, or drag players and routes on the field.'],
  ['Run', 'Press Run. The engine simulates the snap once, from the seed shown, and the result never changes for that seed.'],
  ['Watch', 'Scrub or step the replay. Switch overlays on (layers button) to see windows, leverage and pressure.'],
  ['Ask why', 'The Decision Log and Film Study say what each player saw and why the quarterback threw where he did.'],
  ['Change one thing', 'Edit a rating, a route, a rule or the coverage and run the same seed again, or run hundreds in Monte Carlo and What-If.'],
]);

export const PANEL_GUIDE = Object.freeze([
  ['Play, Designer', 'Formation, concept, situation; routes, motion, protection and quarterback reads.', 'Design'],
  ['Player, Roster, Attributes', 'Who is on the field and every 0-99 rating, with what each one changes.', 'Players'],
  ['Defense', 'Package, front, coverage, each defender\'s job, blitzes and pattern-match rules.', 'Defense'],
  ['Decision Log, Event Log', 'Everything that happened in the last run, in order. Tap a line to jump there.', 'Replay'],
  ['Summary, Film Study', 'The result, telemetry, a report for every receiver and plain-English diagnostics.', 'Analyze'],
  ['Monte Carlo', 'Run the play 10 to 10,000 times, compare coverages and see heatmaps.', 'Analyze'],
  ['What-If', 'Play A against play B on identical seeds, and one-variable experiments.', 'Analyze'],
  ['View, Coaching Lab, Dev Diagnostics, Playbook', 'Overlays, engine sliders and the game situation, engine self-checks, saved plays and export.', 'More'],
]);

export const TOUCH_HELP = Object.freeze([
  ['Tap a player', 'Select him'],
  ['Drag a player', 'Move his alignment (design mode)'],
  ['Drag a route point', 'Reshape the route; long-press it for the cut type'],
  ['Drag the field', 'Pan'],
  ['Pinch', 'Zoom'],
  ['Drag the sheet handle', 'Resize or close the bottom sheet'],
]);

export function openHelp(store) {
  const s = store.getState();
  const a = store.actions;
  if (s.ui.layout === 'mobile') store.dispatch(a.openSheet('more', 'full', HELP_PANEL_ID));
  else {
    store.dispatch(a.togglePanel('right', true));
    store.dispatch(a.setActivePanel('right', HELP_PANEL_ID));
  }
}

function createHint(ctx, host) {
  const { h, w } = ctx;
  let el = null;
  function close(remember) {
    if (remember) storageSet(HELP_SEEN_KEY, 1);
    if (el && el.parentNode) el.parentNode.removeChild(el);
    el = null;
  }
  function show() {
    if (el) return;
    const steps = h('ol', { class: 'gl-help-hint__steps' }, LAB_LOOP.map((s) => h('li', {}, h('b', { text: s[0] }), ` ${s[1]}`)));
    const ok = w.button({ label: 'Got it', variant: 'primary', dataset: { gl: 'help-hint-dismiss' }, onClick: () => close(true) });
    const more = w.button({ label: 'Open help', dataset: { gl: 'help-hint-open' }, onClick: () => { close(true); openHelp(ctx.store); } });
    el = h('div', { class: 'gl-help-hint', dataset: { gl: 'help-hint' }, attrs: { role: 'dialog', 'aria-label': 'How the lab works' } },
      h('div', { class: 'gl-help-hint__title', text: 'How the lab works' }),
      steps,
      h('div', { class: 'gl-help-hint__note', text: 'Every number is a simulated estimate from this engine, not a real-game statistic.' }),
      h('div', { class: 'gl-help-hint__actions' }, ok.el, more.el));
    host.appendChild(el);
  }
  return { show, close, isOpen: () => !!el };
}

function mountHelpPanel(hint) {
  return function mount(el, ctx) {
    const { h, w } = ctx;
    const rows = (list, cls) => h('dl', { class: `gl-help__list ${cls || ''}` }, list.map((r) => [h('dt', { text: r[0] }), h('dd', { text: r[1] })]));
    const loop = h('ol', { class: 'gl-help__loop' }, LAB_LOOP.map((s) => h('li', {}, h('b', { text: s[0] }), h('span', { text: s[1] }))));
    const guide = h('div', { class: 'gl-help__guide' }, PANEL_GUIDE.map((g) => h('div', { class: 'gl-help__guide-row' },
      h('div', { class: 'gl-help__guide-name' }, h('b', { text: g[0] }), h('span', { class: 'gl-help__tag', text: `phone: ${g[2]} tab` })),
      h('div', { class: 'gl-help__guide-text', text: g[1] }))));
    const again = w.button({ label: 'Show the first-run hint again', dataset: { gl: 'help-show-hint' }, onClick: () => {
      storageRemove(HELP_SEEN_KEY);
      if (ctx.getState().ui.layout === 'mobile') ctx.dispatch(ctx.actions.closeSheet());
      hint.show();
    } });
    const root = h('div', { class: 'gl-help', dataset: { gl: 'help-panel' } },
      w.section({ title: 'The lab loop' }, loop, again.el).el,
      w.section({ title: 'About the numbers' },
        h('p', { class: 'gl-help__p', dataset: { gl: 'help-estimates' }, text: 'Every result, percentage and chart in this app is a simulated estimate produced by this engine from the ratings, rules and sliders you can see and edit. They are not NFL statistics and have not been validated against real games. Use them to compare one design against another, not to predict a real game.' }),
        h('p', { class: 'gl-help__p', text: 'The engine is deterministic: the same play with the same seed always gives the same result, so when a result changes it is because of something you changed. Players only react to what they can see, after their reaction time; no outcome is scripted.' }),
        h('p', { class: 'gl-help__p', text: 'One play is one sample. For a claim like "this beats Cover 3", run a batch in Monte Carlo or a paired comparison in What-If and read the ranges, not a single replay.' })).el,
      w.section({ title: 'Where things are' }, guide).el,
      w.section({ title: 'Keyboard shortcuts' }, rows(SHORTCUT_HELP.concat([['Ctrl / Cmd + S', 'Save the play to the playbook']]), 'is-keys')).el,
      w.section({ title: 'Touch' }, rows(TOUCH_HELP)).el,
      w.section({ title: 'About', open: false },
        h('p', { class: 'gl-help__p', text: 'GRIDIRON LAB is a single self-contained page: it works offline, loads nothing from the internet and keeps your playbook in this browser\'s storage only. Use Playbook > Share to export plays as a file.' })).el);
    el.appendChild(root);
    return {};
  };
}

export function registerHelpFeature(ctx) {
  let hint = null;
  const lazyHint = { show: () => hint && hint.show() };
  ctx.registerPanel({ id: HELP_PANEL_ID, title: 'Help', icon: 'info', region: 'right', mobileTab: 'more', order: 950, mount: mountHelpPanel(lazyHint) });
  ctx.onReady(({ layout }) => {
    hint = createHint(ctx, layout.stage);
    if (!storageGet(HELP_SEEN_KEY, 0)) hint.show();
    // Running the play is the first step of the loop: the hint has done its job and must not cover the replay.
    ctx.subscribe((s) => s.mode, (mode) => { if (mode === 'replay' && hint.isOpen()) hint.close(true); });
  });
}
