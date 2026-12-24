// GRIDIRON LAB - Defense panel: package, front, coverage, cushion / leverage / safety depth and the resulting
// assignment for every defender. All edits go through the store's setDefense / setCoverage actions.

import { registerPanel } from './registry.js';
import { packageOptions, coverageOptions } from '../toolbar.js';
import { FRONTS } from '../../defense/fronts.js';
import { getCoverage, describeAssignment } from '../../defense/coverages.js';
import { resetDefenderSpot } from '../editor/edits.js';

function mount(el, ctx) {
  const { h, w, actions, dispatch } = ctx;
  const pkg = w.select({ label: 'Personnel package', options: packageOptions(), dataset: { gl: 'panel-def-personnel' }, onChange: (v) => dispatch(actions.setDefense({ personnel: v })) });
  const front = w.select({ label: 'Front', options: FRONTS.map((f) => ({ value: f.id, label: f.label })), dataset: { gl: 'panel-front' }, onChange: (v) => dispatch(actions.setDefense({ frontId: v })) });
  const coverage = w.select({ label: 'Coverage', options: coverageOptions(), dataset: { gl: 'panel-coverage' }, onChange: (v) => dispatch(actions.setCoverage(v)) });
  const doc = h('p', { class: 'gl-note' });
  const slide = (key, label, min, max) => w.slider({
    label, min, max, step: 0.5, unit: 'yd',
    onInput: (v) => dispatch(actions.setDefense({ [key]: v }, { coalesce: `def-${key}`, rerun: false })),
    onChange: () => dispatch(actions.endGesture()),
  });
  const cushion = slide('cushion', 'Corner cushion', 1, 15);
  const safety = slide('safetyDepth', 'Safety depth', 6, 25);
  const leverage = w.segmented({
    label: 'Corner leverage',
    options: [{ value: 'outside', label: 'Outside' }, { value: 'head', label: 'Head-up' }, { value: 'inside', label: 'Inside' }],
    onChange: (v) => dispatch(actions.setDefense({ cornerLeverage: v }, { rerun: false })),
  });
  const table = w.table({
    caption: 'Defensive assignments',
    dense: true,
    columns: [{ key: 'label', label: 'Pos', width: '3.4em' }, { key: 'job', label: 'Assignment' }],
    rowKey: (r) => r.id,
    onRowClick: (r) => dispatch(actions.select(r.id)),
  });
  const reset = w.button({
    label: 'Reset hand-placed defenders', size: 'sm',
    onClick: () => dispatch(actions.updatePlay((d) => { for (const id of Object.keys(d.defense.alignOverrides || {})) resetDefenderSpot(d, id); })),
  });
  const secCall = w.section({ title: 'Defensive call' }, pkg.el, front.el, coverage.el, doc);
  const secTech = w.section({ title: 'Technique' }, cushion.el, safety.el, w.field('Corner leverage', leverage.el));
  const secAsg = w.section({ title: 'Assignments' }, table.el, h('div', { class: 'gl-panel__bar' }, reset.el));
  el.append(secCall.el, secTech.el, secAsg.el);
  let lastPlay = null;

  function update(state) {
    table.setActive(state.selection.playerId);
    const play = state.play;
    if (play === lastPlay) return;
    lastPlay = play;
    const d = play.defense;
    pkg.set(typeof d.personnel === 'string' ? d.personnel : '');
    front.set(d.frontId);
    coverage.set(d.coverageId);
    const c = getCoverage(d.coverageId);
    w.setText(doc, c.description);
    secCall.setBadge(c.label);
    cushion.set(d.cushion);
    safety.set(d.safetyDepth);
    leverage.set(d.cornerLeverage);
    table.setRows(d.players.map((p) => ({ id: p.id, label: p.label || p.id, job: describeAssignment(p.assignment) })));
    table.setActive(state.selection.playerId);
    reset.el.hidden = !d.alignOverrides || Object.keys(d.alignOverrides).length === 0;
  }

  return { update };
}

export function registerDefenseSetupPanel() {
  registerPanel({ id: 'defense-setup', title: 'Defense', icon: 'shield', region: 'right', mobileTab: 'defense', order: 20, mount });
}
