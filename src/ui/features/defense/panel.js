// GRIDIRON LAB - defensive coordinator editor: the panel (right sidebar / Defense sheet).
//
// Sections: the call (package, front, coverage, disguise, plain-English coverage card), the coverage check, the
// selected defender's job / technique / alignment, the blitz builder, technique for the whole defense, and the
// assignment table. Every control dispatches a store action that changes play.defense; nothing here simulates.
//
// DOM is built once; update(state) only shows / hides boxes and sets values, so a slider being dragged is never
// re-created under the user's finger.

import { PACKAGES } from '../../../defense/personnel.js';
import { FRONTS } from '../../../defense/fronts.js';
import { COVERAGES, getCoverage, describeAssignment } from '../../../defense/coverages.js';
import { DISGUISES } from '../../../defense/alignment.js';
import { ZONE_PARAM_DEFS, zoneFamily } from '../../../defense/zones.js';
import { QUICK_COVERAGES, findPlayer } from '../../store.js';
import { movePlayer, resetDefenderSpot } from '../../editor/edits.js';
import { coverageNotes, FRONT_NOTES } from './notes.js';
import {
  JOBS, MATCH_PARAM_DEFS, defenseInfo, checkDefense, checkSummary, coverageCounts, shellNote, rotationNotes, matchRuleNotes,
  usesMatchRules, zoneFamiliesInUse, zoneParamValue, matchParamValue, eligibleTargets, zoneOptions, laneOptions, vacatedBy,
  pressureChanges, pressureCandidates, defenderSummary, effectiveAssignment, hasCustomWork, isCustom, isHandPlaced,
  setJob, setZone, adjustZone, resetZoneShape, patchAssignment, setSimPressure, addBlitzer, dropRusher, resetDefender,
  resetDefense, clearOverride, setZoneParam, setMatchParam,
} from './model.js';

const POS_WORDS = { DE: 'Defensive end', DT: 'Defensive tackle', OLB: 'Outside linebacker', ILB: 'Inside linebacker', CB: 'Cornerback', NB: 'Slot defender', S: 'Safety' };
const LEVEL_WORDS = { error: 'Problem', warn: 'Warning', info: 'Note' };
const PRESS_LEVELS = [{ value: '0', n: 0, label: 'Off' }, { value: '1', n: 0.5, label: 'Corners' }, { value: '2', n: 1, label: 'Everyone' }];
const DROP_ZONES = ['hook_L', 'hook_R', 'middle_hook', 'curl_flat_L', 'curl_flat_R', 'flat_L', 'flat_R'];

function pressValue(level) {
  const v = Number(level) || 0;
  return v >= 0.9 ? '2' : v >= 0.5 ? '1' : '0';
}

export function mountDefensePanel(el, ctx) {
  const { h, w, fmt, actions, dispatch } = ctx;
  el.classList.add('gl-defense');

  const edit = (mutator, opts) => dispatch(actions.updatePlay(mutator, opts));
  const endGesture = () => dispatch(actions.endGesture());
  const list = (cls) => h('ul', { class: `gl-defense__list${cls ? ` ${cls}` : ''}` });
  const fillList = (ul, lines) => {
    w.clear(ul);
    for (let i = 0; i < lines.length; i++) ul.appendChild(h('li', { text: lines[i] }));
  };
  const sub = (text) => h('h4', { class: 'gl-defense__sub', text });
  const note = (text, cls) => h('p', { class: `gl-note${cls ? ` ${cls}` : ''}`, text: text || '' });
  // A slider whose every movement is ONE undo step (coalesced until the thumb is released).
  const liveSlider = (o, apply) => w.slider({
    label: o.label, min: o.min, max: o.max, step: o.step, unit: o.unit, dataset: { gl: o.gl },
    onInput: (v) => edit((d) => apply(d, v), { coalesce: o.gl }),
    onChange: endGesture,
  });
  const seg = (label, gl, options, onChange) => {
    const s = w.segmented({ label, options: options.map((op) => ({ value: op.value, label: op.label, title: op.title, dataset: { gl: `${gl}-${op.value}` } })), onChange });
    s.el.dataset.gl = gl;
    return { el: w.field(label, s.el), set: s.set };
  };

  let info = null;
  let focusId = null; // the defender being edited

  // ---- A. the call --------------------------------------------------------------------------------------------
  const quick = QUICK_COVERAGES.map((q) => ({
    id: q.id,
    btn: w.button({ label: q.label, size: 'sm', dataset: { gl: `defense-quick-${q.id}` }, title: `Switch to ${q.label}`, onClick: () => dispatch(actions.setCoverage(q.id)) }),
  }));
  const quickRow = h('div', { class: 'gl-defense__quick', attrs: { role: 'group', 'aria-label': 'One-tap coverages' } }, quick.map((q) => q.btn.el));
  const pkg = w.select({ label: 'Personnel package', options: PACKAGES.map((p) => ({ value: p.id, label: p.label })), dataset: { gl: 'panel-def-personnel' }, onChange: (v) => dispatch(actions.setDefense({ personnel: v })) });
  const front = w.select({ label: 'Front (how the line sets up)', options: FRONTS.map((f) => ({ value: f.id, label: f.label })), dataset: { gl: 'panel-front' }, onChange: (v) => dispatch(actions.setDefense({ frontId: v })) });
  const frontDoc = note('', 'gl-defense__hint');
  const coverage = w.select({ label: 'Coverage', options: COVERAGES.map((c) => ({ value: c.id, label: c.label })), dataset: { gl: 'panel-coverage' }, onChange: (v) => dispatch(actions.setCoverage(v)) });
  const covLead = h('p', { class: 'gl-defense__lead' });
  const covCounts = h('p', { class: 'gl-defense__counts', dataset: { gl: 'defense-counts' } });
  const covRules = note('');
  const covGood = list('is-good');
  const covBad = list('is-bad');
  const covWatch = note('', 'gl-defense__hint');
  const covCard = h('div', { class: 'gl-defense__card', dataset: { gl: 'defense-coverage-card' } }, covLead, covCounts,
    sub('The rules'), covRules, sub('Strong against'), covGood, sub('Weak spots'), covBad, covWatch);
  const disguise = w.select({
    label: 'Disguise (what the defense shows before the snap)',
    options: [{ value: '', label: 'None - line up honestly' }].concat(DISGUISES.map((d) => ({ value: d.id, label: d.label }))),
    dataset: { gl: 'defense-disguise' },
    onChange: (v) => dispatch(actions.setDefense({ disguiseId: v || null })),
  });
  const shellDoc = note('', 'gl-defense__hint');
  const rotation = list('is-plain');
  const rotationHead = sub('Rotation after the snap');
  const secCall = w.section({ title: 'Defensive call' }, quickRow, pkg.el, front.el, frontDoc, coverage.el, covCard, disguise.el, shellDoc, rotationHead, rotation);

  // ---- B. coverage check --------------------------------------------------------------------------------------
  const issueList = h('ul', { class: 'gl-defense__issues', dataset: { gl: 'defense-issues' } });
  const secCheck = w.section({ title: 'Coverage check' }, issueList);
  secCheck.el.dataset.gl = 'defense-check';

  // ---- C. the selected defender -------------------------------------------------------------------------------
  const chipRow = h('div', { class: 'gl-defense__chips', attrs: { role: 'group', 'aria-label': 'Choose a defender' } });
  let chipKey = '';
  const chips = {};
  const who = h('div', { class: 'gl-defense__who' });
  const nowLine = h('p', { class: 'gl-defense__now', dataset: { gl: 'defense-now' } });
  const callLine = note('', 'gl-defense__hint');
  const vacatedBox = h('p', { class: 'gl-defense__warn', dataset: { gl: 'defense-vacated' }, attrs: { role: 'status' } });
  const pickText = h('span', {});
  const pickCancel = w.button({ label: 'Cancel', size: 'sm', dataset: { gl: 'defense-pick-cancel' }, onClick: () => dispatch({ type: 'defense/setPick', pick: null }) });
  const pickBanner = h('div', { class: 'gl-defense__pick', dataset: { gl: 'defense-pick-banner' }, attrs: { role: 'status' } }, pickText, pickCancel.el);
  const job = w.select({
    label: 'His job', options: JOBS.map((j) => ({ value: j.id, label: j.label })), dataset: { gl: 'defense-job' },
    onChange: (v) => { const id = focusId; if (id) edit((d) => setJob(d, id, v)); },
  });
  const startPick = (kind) => {
    if (!focusId) return;
    const s = ctx.getState();
    if (s.ui.layout === 'mobile' && s.ui.sheetSize === 'full') dispatch(actions.setUi({ sheetSize: 'half' })); // uncover the field
    dispatch({ type: 'defense/setPick', pick: { defId: focusId, kind } });
  };

  // man
  const manTarget = w.select({ label: 'Receiver he covers', options: [], dataset: { gl: 'defense-man-target' }, onChange: (v) => { const id = focusId; if (id) edit((d) => setJob(d, id, 'man', { targetId: v })); } });
  const manPick = w.button({ label: 'Pick him on the field', icon: 'target', size: 'sm', dataset: { gl: 'defense-man-pick' }, onClick: () => startPick('man') });
  const manTech = seg('Technique', 'defense-man-technique', [
    { value: 'press', label: 'Press', title: 'On the line, jam the receiver at the snap' },
    { value: 'off', label: 'Off', title: 'Start at the cushion depth and backpedal' },
    { value: 'trail', label: 'Trail', title: 'Run underneath and behind the receiver (needs deep help)' },
  ], (v) => { const id = focusId; if (id) edit((d) => patchAssignment(d, id, { technique: v })); });
  const manLev = seg('Leverage (which side of the receiver he takes away)', 'defense-man-leverage', [
    { value: 'inside', label: 'Inside' }, { value: 'head', label: 'Head-up' }, { value: 'outside', label: 'Outside' },
  ], (v) => { const id = focusId; if (id) edit((d) => patchAssignment(d, id, { leverage: v })); });
  const manCushion = liveSlider({ label: 'Cushion (yards off the receiver)', min: 1, max: 15, step: 0.5, unit: 'yd', gl: 'defense-man-cushion' }, (d, v) => patchAssignment(d, focusId, { cushion: v }));
  const manBox = h('div', { class: 'gl-defense__box', dataset: { gl: 'defense-box-man' } }, manTarget.el, h('div', { class: 'gl-panel__bar' }, manPick.el), manTech.el, manLev.el, manCushion.el);

  // zone
  const zoneSel = w.select({ label: 'Zone', options: zoneOptions(), dataset: { gl: 'defense-zone' }, onChange: (v) => { const id = focusId; if (id) edit((d) => setZone(d, id, v)); } });
  const zoneDoc = note('', 'gl-defense__hint');
  const zoneDepth = liveSlider({ label: 'Landmark depth (yards past the line)', min: 1, max: 40, step: 0.5, unit: 'yd', gl: 'defense-zone-depth' }, (d, v) => adjustZone(d, focusId, { landmarkDx: v }));
  const zoneLat = liveSlider({ label: 'Landmark side (+ left of the ball, - right)', min: -27, max: 27, step: 0.5, unit: 'yd', gl: 'defense-zone-lateral' }, (d, v) => adjustZone(d, focusId, { landmarkDy: v }));
  const zoneWidth = liveSlider({ label: 'Zone width (sideline to sideline)', min: 3, max: 53, step: 0.5, unit: 'yd', gl: 'defense-zone-width' }, (d, v) => adjustZone(d, focusId, { width: v }));
  const zoneSpan = liveSlider({ label: 'Zone depth (front to back)', min: 2, max: 60, step: 0.5, unit: 'yd', gl: 'defense-zone-span' }, (d, v) => adjustZone(d, focusId, { depth: v }));
  const zoneReset = w.button({ label: 'Standard landmark and size', size: 'sm', dataset: { gl: 'defense-zone-reset' }, onClick: () => { const id = focusId; if (id) edit((d) => resetZoneShape(d, id)); } });
  const zoneBox = h('div', { class: 'gl-defense__box', dataset: { gl: 'defense-box-zone' } }, zoneSel.el, zoneDoc, zoneDepth.el, zoneLat.el, zoneWidth.el, zoneSpan.el, h('div', { class: 'gl-panel__bar' }, zoneReset.el));

  // rush / blitz
  const rushLane = w.select({ label: 'Rush lane (gap or path)', options: laneOptions(), dataset: { gl: 'defense-rush-lane' }, onChange: (v) => { const id = focusId; if (id) edit((d) => patchAssignment(d, id, { lane: v })); } });
  const rushDelay = liveSlider({ label: 'Delay before he comes (0 = at the snap)', min: 0, max: 2, step: 0.1, unit: 's', gl: 'defense-rush-delay' }, (d, v) => patchAssignment(d, focusId, { delay: v }));
  const rushMove = seg('Pass-rush move', 'defense-rush-move', [
    { value: 'auto', label: 'His best', title: 'He picks power or finesse from his own ratings against this blocker' },
    { value: 'power', label: 'Power', title: 'Bull rush: strength and power moves against the blocker\'s anchor' },
    { value: 'finesse', label: 'Finesse', title: 'Speed / finesse moves against the blocker\'s footwork' },
  ], (v) => { const id = focusId; if (id) edit((d) => patchAssignment(d, id, { move: v })); });
  const rushSim = w.toggle({ label: 'Fake it: show the rush, then drop into coverage', dataset: { gl: 'defense-rush-sim' }, onChange: (v) => { const id = focusId; if (id) edit((d) => setSimPressure(d, id, v)); } });
  const rushSimDoc = note('', 'gl-defense__hint');
  const rushBox = h('div', { class: 'gl-defense__box', dataset: { gl: 'defense-box-rush' } }, rushLane.el, rushDelay.el, rushMove.el, h('div', { class: 'gl-defense__row' }, rushSim.el), rushSimDoc);

  // spy
  const spyDepth = liveSlider({ label: 'Depth he mirrors the quarterback from', min: 2, max: 15, step: 0.5, unit: 'yd', gl: 'defense-spy-depth' }, (d, v) => patchAssignment(d, focusId, { depth: v }));
  const spyBox = h('div', { class: 'gl-defense__box', dataset: { gl: 'defense-box-spy' } }, note('He shadows the quarterback sideways from this depth and attacks when the quarterback runs.', 'gl-defense__hint'), spyDepth.el);

  // double
  const dblTarget = w.select({ label: 'Receiver he helps on', options: [], dataset: { gl: 'defense-double-target' }, onChange: (v) => { const id = focusId; if (id) edit((d) => setJob(d, id, 'double', { targetId: v })); } });
  const dblPick = w.button({ label: 'Pick him on the field', icon: 'target', size: 'sm', dataset: { gl: 'defense-double-pick' }, onClick: () => startPick('double') });
  const dblRole = seg('Where he brackets from', 'defense-double-role', [
    { value: 'over', label: 'Over the top' }, { value: 'under', label: 'Underneath' }, { value: 'inside', label: 'Inside' }, { value: 'outside', label: 'Outside' },
  ], (v) => { const id = focusId; if (id) edit((d) => patchAssignment(d, id, { role: v })); });
  const dblBox = h('div', { class: 'gl-defense__box', dataset: { gl: 'defense-box-double' } }, dblTarget.el, h('div', { class: 'gl-panel__bar' }, dblPick.el), dblRole.el);

  // pattern-match rule (read-only, plus MOD / MEG for a quarters corner)
  const matchLead = h('p', { class: 'gl-defense__lead' });
  const matchLines = list('is-plain');
  const matchThresh = note('', 'gl-defense__hint');
  const matchTech = seg('Corner technique', 'defense-match-technique', [
    { value: 'MOD', label: 'MOD', title: 'Man Only Deep: take #1 man-to-man only once he is running deep' },
    { value: 'MEG', label: 'MEG', title: 'Man Everywhere he Goes: locked on #1 from the snap' },
  ], (v) => { const id = focusId; if (id) edit((d) => patchAssignment(d, id, { technique: v })); });
  const matchBox = h('div', { class: 'gl-defense__box', dataset: { gl: 'defense-box-match' } }, matchLead, matchLines, matchThresh, matchTech.el);

  // alignment (the same defense.alignOverrides the drag on the field writes)
  const alignMove = (patch, key) => {
    const id = focusId;
    if (!id) return;
    edit((d) => {
      const hit = findPlayer(d, id);
      if (!hit) return;
      movePlayer(d, id, patch.dx === undefined ? hit.player.align.dx : patch.dx, patch.dy === undefined ? hit.player.align.dy : patch.dy);
    }, { coalesce: key });
  };
  const alignDepth = w.slider({ label: 'Depth off the ball', min: 0.75, max: 30, step: 0.25, unit: 'yd', dataset: { gl: 'defense-align-depth' }, onInput: (v) => alignMove({ dx: v }, 'defense-align-depth'), onChange: endGesture });
  const alignLat = w.slider({ label: 'Shade (+ left of the ball, - right)', min: -27, max: 27, step: 0.25, unit: 'yd', dataset: { gl: 'defense-align-lateral' }, onInput: (v) => alignMove({ dy: v }, 'defense-align-lateral'), onChange: endGesture });
  const alignDoc = note('', 'gl-defense__hint');
  const alignReset = w.button({ label: 'Line him up by the call', size: 'sm', dataset: { gl: 'defense-align-reset' }, onClick: () => { const id = focusId; if (id) edit((d) => { resetDefenderSpot(d, id); }); } });
  const alignBox = h('div', { class: 'gl-defense__box', dataset: { gl: 'defense-box-align' } }, sub('Where he lines up'), alignDepth.el, alignLat.el, alignDoc, h('div', { class: 'gl-panel__bar' }, alignReset.el));

  const resetOne = w.button({ label: 'Reset defender', icon: 'undo', size: 'sm', dataset: { gl: 'defense-reset-defender' }, title: 'Remove his custom job and hand-placed spot', onClick: () => { const id = focusId; if (id) edit((d) => resetDefender(d, id)); } });
  const editor = h('div', { class: 'gl-defense__editor' }, who, nowLine, callLine, vacatedBox, pickBanner, job.el, manBox, zoneBox, rushBox, spyBox, dblBox, matchBox, alignBox, h('div', { class: 'gl-panel__bar' }, resetOne.el));
  const noFocus = w.emptyState('No defender selected', 'Tap a defender on the field, or one of the buttons above.');
  const secDef = w.section({ title: 'Selected defender' }, chipRow, editor, noFocus);
  secDef.el.dataset.gl = 'defense-defender';

  // ---- D. blitz builder ---------------------------------------------------------------------------------------
  const rushSummary = h('p', { class: 'gl-defense__counts', dataset: { gl: 'defense-rush-summary' } });
  const blitzWho = w.select({ label: 'Add a rusher', options: [], dataset: { gl: 'defense-blitz-who' }, onChange: () => paintBlitzPreview() });
  const blitzLane = w.select({ label: 'Through', options: [{ value: '', label: 'The nearest open lane' }].concat(laneOptions()), dataset: { gl: 'defense-blitz-lane' } });
  const blitzPreview = h('p', { class: 'gl-defense__warn', dataset: { gl: 'defense-blitz-preview' } });
  const blitzAdd = w.button({
    label: 'Send him', variant: 'primary', size: 'sm', dataset: { gl: 'defense-blitz-add' },
    onClick: () => { const id = blitzWho.input.value; const lane = blitzLane.input.value; if (id) { edit((d) => addBlitzer(d, id, lane || null)); dispatch(actions.select(id)); } },
  });
  const dropWho = w.select({ label: 'Drop a rusher into coverage', options: [], dataset: { gl: 'defense-drop-who' }, onChange: () => paintBlitzPreview() });
  const dropZone = w.select({ label: 'Into', options: [{ value: '', label: 'The hook zone on his side' }].concat(zoneOptions().filter((z) => DROP_ZONES.indexOf(z.value) >= 0).map((z) => ({ value: z.value, label: z.label }))), dataset: { gl: 'defense-drop-zone' } });
  const dropPreview = h('p', { class: 'gl-defense__warn', dataset: { gl: 'defense-drop-preview' } });
  const dropAdd = w.button({
    label: 'Drop him', variant: 'primary', size: 'sm', dataset: { gl: 'defense-drop-add' },
    onClick: () => { const id = dropWho.input.value; const z = dropZone.input.value; if (id) { edit((d) => dropRusher(d, id, z || null)); dispatch(actions.select(id)); } },
  });
  const changeList = h('ul', { class: 'gl-defense__changes', dataset: { gl: 'defense-pressure-changes' } });
  const secBlitz = w.section({ title: 'Blitz builder', open: false }, rushSummary,
    h('div', { class: 'gl-defense__box' }, blitzWho.el, blitzLane.el, blitzPreview, h('div', { class: 'gl-panel__bar' }, blitzAdd.el)),
    h('div', { class: 'gl-defense__box' }, dropWho.el, dropZone.el, dropPreview, h('div', { class: 'gl-panel__bar' }, dropAdd.el)),
    sub('Pressure changes you made'), changeList);
  secBlitz.el.dataset.gl = 'defense-blitz';

  function paintBlitzPreview() {
    if (!info) return;
    const b = blitzWho.input.value;
    const d = dropWho.input.value;
    w.setText(blitzPreview, b && info.current[b] ? `Sending ${b} takes him out of: ${describeAssignment(info.current[b])}. Nobody replaces him unless you move someone.` : '');
    blitzPreview.hidden = !b;
    w.setText(dropPreview, d && info.current[d] ? `Dropping ${d} removes a rusher (${describeAssignment(info.current[d])}): the blocker across from him is free to help elsewhere.` : '');
    dropPreview.hidden = !d;
  }

  // ---- E. technique for the whole defense ---------------------------------------------------------------------
  const defSlider = (key, label, min, max, gl) => w.slider({
    label, min, max, step: 0.5, unit: 'yd', dataset: { gl },
    onInput: (v) => dispatch(actions.setDefense({ [key]: v }, { coalesce: gl, rerun: false })),
    onChange: endGesture,
  });
  const cushion = defSlider('cushion', 'Corner cushion (yards off the outside receivers)', 1, 15, 'defense-cushion');
  const safety = defSlider('safetyDepth', 'Safety depth', 6, 25, 'defense-safety-depth');
  const leverage = seg('Corner leverage', 'defense-leverage', [{ value: 'outside', label: 'Outside' }, { value: 'head', label: 'Head-up' }, { value: 'inside', label: 'Inside' }],
    (v) => dispatch(actions.setDefense({ cornerLeverage: v }, { rerun: false })));
  const press = seg('Press at the line', 'defense-press', PRESS_LEVELS.map((p) => ({ value: p.value, label: p.label, title: p.n === 0 ? 'Nobody presses' : p.n === 0.5 ? 'Corners line up at 1 yard and jam' : 'Corners and slot defenders press' })),
    (v) => dispatch(actions.setDefense({ pressLevel: PRESS_LEVELS[Number(v)].n }, { rerun: false })));
  const techDoc = note('These settings apply to every defender who follows the coverage call. A defender with a custom job keeps his own technique.', 'gl-defense__hint');
  // zone sizes per family (defense.zoneParams)
  let zpFamily = '';
  const zpSel = w.select({ label: 'Zone type', options: [], dataset: { gl: 'defense-zoneparam-family' }, onChange: (v) => { zpFamily = v; paintZoneParams(ctx.getState().play, true); } });
  const zpDoc = note('', 'gl-defense__hint');
  const zpDepth = liveSlider({ label: 'Drop depth (landmark, yards past the line)', min: 1, max: 30, step: 0.5, unit: 'yd', gl: 'defense-zoneparam-depth' }, (d, v) => setZoneParam(d, zpFamily, 'depth', v));
  const zpWidth = liveSlider({ label: 'Width', min: 3, max: 30, step: 0.5, unit: 'yd', gl: 'defense-zoneparam-width' }, (d, v) => setZoneParam(d, zpFamily, 'width', v));
  const zpSpan = liveSlider({ label: 'Front-to-back size', min: 2, max: 30, step: 0.5, unit: 'yd', gl: 'defense-zoneparam-span' }, (d, v) => setZoneParam(d, zpFamily, 'span', v));
  const zpBox = h('div', { class: 'gl-defense__box', dataset: { gl: 'defense-box-zoneparams' } }, sub('Zone drops of this call'), zpSel.el, zpDoc, zpDepth.el, zpWidth.el, zpSpan.el);
  // pattern-match thresholds (defense.matchParams)
  const mpSliders = MATCH_PARAM_DEFS.map((m) => ({
    def: m,
    ctl: liveSlider({ label: m.label, min: m.min, max: m.max, step: m.step, unit: m.unit, gl: `defense-match-${m.key}` }, (d, v) => setMatchParam(d, m.key, v)),
  }));
  const mpCorner = seg('Quarters corners', 'defense-match-corner', [
    { value: 'MOD', label: 'MOD', title: 'Man Only Deep (default)' }, { value: 'MEG', label: 'MEG', title: 'Man Everywhere he Goes' },
  ], (v) => edit((d) => setMatchParam(d, 'cornerTechnique', v)));
  const mpBox = h('div', { class: 'gl-defense__box', dataset: { gl: 'defense-box-matchparams' } }, sub('Pattern-match thresholds'),
    mpSliders.map((m) => [m.ctl.el, note(m.def.doc, 'gl-defense__hint')]), mpCorner.el);
  const secTech = w.section({ title: 'Technique (whole defense)', open: false }, cushion.el, safety.el, leverage.el, press.el, techDoc, zpBox, mpBox);
  secTech.el.dataset.gl = 'defense-technique';

  function paintZoneParams(play, force) {
    const fams = zoneFamiliesInUse(play);
    const key = fams.map((f) => f.family).join(',');
    if (zpSel.el.dataset.key !== key) {
      zpSel.el.dataset.key = key;
      if (!fams.some((f) => f.family === zpFamily)) zpFamily = fams.length ? fams[0].family : '';
      zpSel.setOptions(fams.map((f) => ({ value: f.family, label: f.label })), zpFamily);
    }
    zpBox.hidden = fams.length === 0;
    const fam = fams.find((f) => f.family === zpFamily);
    if (!fam) return;
    const def = ZONE_PARAM_DEFS[zpFamily];
    w.setText(zpDoc, `${def.doc} Played by ${fam.ids.join(', ')}.`);
    if (force && el.contains(document.activeElement) && document.activeElement !== zpSel.input) document.activeElement.blur();
    zpDepth.set(zoneParamValue(play, zpFamily, 'depth'));
    zpWidth.el.hidden = def.width === null;
    if (def.width !== null) zpWidth.set(zoneParamValue(play, zpFamily, 'width'));
    zpSpan.el.hidden = def.floor !== undefined; // deep zones run to the end line
    if (def.floor === undefined) zpSpan.set(zoneParamValue(play, zpFamily, 'span'));
  }

  // ---- F. all assignments -------------------------------------------------------------------------------------
  const table = w.table({
    caption: 'Defensive assignments', dense: true,
    columns: [{ key: 'id', label: 'Who', width: '4.2em' }, { key: 'job', label: 'Assignment' }, { key: 'tag', label: '', width: '4.6em' }],
    rowKey: (r) => r.id,
    onRowClick: (r) => dispatch(actions.select(r.id)),
  });
  table.el.dataset.gl = 'defense-assignments';
  const resetCustom = w.button({ label: 'Remove custom jobs and spots', size: 'sm', dataset: { gl: 'defense-reset-custom' }, onClick: () => { edit((d) => resetDefense(d)); ctx.toast('Custom jobs and hand-placed spots removed. Undo brings them back.'); } });
  const resetAll = w.button({ label: 'Reset defense', variant: 'danger', size: 'sm', dataset: { gl: 'defense-reset-defense' }, title: 'Remove custom jobs and spots and put technique, disguise and zone sizes back to their defaults (the call is kept)', onClick: () => { edit((d) => resetDefense(d, { technique: true })); ctx.toast('Defense reset to the plain call. Undo brings your changes back.'); } });
  const secAsg = w.section({ title: 'All assignments', open: false }, table.el, h('div', { class: 'gl-panel__bar' }, resetCustom.el, resetAll.el));
  secAsg.el.dataset.gl = 'defense-all';

  el.append(secCall.el, secCheck.el, secDef.el, secBlitz.el, secTech.el, secAsg.el);

  // ---- painting -----------------------------------------------------------------------------------------------
  let lastPlay = null;
  let lastSel = undefined;
  let lastPick = undefined;
  let lastFocus = null;
  let targetKey = '';
  let pressureKey = '';

  function paintCall(play) {
    const d = play.defense;
    pkg.set(typeof d.personnel === 'string' ? d.personnel : '');
    front.set(d.frontId);
    w.setText(frontDoc, FRONT_NOTES[d.frontId] || '');
    coverage.set(d.coverageId);
    disguise.set(d.disguiseId || '');
    const c = getCoverage(d.coverageId);
    secCall.setBadge(c.label);
    for (let i = 0; i < quick.length; i++) quick[i].btn.setPressed(quick[i].id === c.id);
    w.setText(covLead, c.description);
    const n = coverageCounts(play);
    const bits = [`${n.rushers} rush`, `${n.deep} deep`, `${n.under} underneath zone`];
    if (n.man > 0) bits.push(`${n.man} man`);
    if (n.double > 0) bits.push(`${n.double} double`);
    if (n.spy > 0) bits.push(`${n.spy} spy`);
    w.setText(covCounts, `Right now: ${bits.join(' \u00b7 ')}`);
    w.setText(covRules, c.ruleDoc);
    const notes = coverageNotes(c.id);
    fillList(covGood, notes ? notes.strengths : []);
    fillList(covBad, notes ? notes.weaknesses : []);
    w.setText(covWatch, notes ? notes.watch : '');
    w.setText(shellDoc, shellNote(play));
    const rot = rotationNotes(play, 4);
    rotationHead.hidden = rot.length === 0;
    rotation.hidden = rot.length === 0;
    fillList(rotation, rot.map((r) => r.text));
  }

  function paintCheck(play) {
    const issues = checkDefense(play, info);
    const sum = checkSummary(issues);
    secCheck.setBadge(sum.text);
    secCheck.el.dataset.tone = sum.tone;
    w.clear(issueList);
    if (issues.length === 0) {
      issueList.appendChild(h('li', { class: 'gl-defense__issue is-good', dataset: { gl: 'defense-issue-none' } },
        h('span', { class: 'gl-defense__tag', text: 'Sound' }),
        h('span', { text: 'No problems found: no zone of the call is empty, no receiver is left without a defender in a man call, and no two defenders share a job.' })));
      return;
    }
    for (let i = 0; i < issues.length; i++) {
      const it = issues[i];
      const target = it.ids.find((id) => !!findPlayer(play, id));
      const row = h('li', { class: `gl-defense__issue is-${it.level}`, dataset: { gl: `defense-issue-${i}`, code: it.code } },
        h('span', { class: 'gl-defense__tag', text: LEVEL_WORDS[it.level] }), h('span', { text: it.text }));
      if (target) row.appendChild(w.button({ label: `Show ${target}`, size: 'sm', variant: 'ghost', dataset: { gl: `defense-issue-show-${i}` }, onClick: () => dispatch(actions.select(target)) }).el);
      issueList.appendChild(row);
    }
  }

  function paintChips(play, state) {
    const ids = play.defense.players.map((p) => p.id);
    const key = ids.join(',');
    if (key !== chipKey) {
      chipKey = key;
      w.clear(chipRow);
      for (const k of Object.keys(chips)) delete chips[k];
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const b = h('button', { class: 'gl-defense__chip', type: 'button', text: id, dataset: { gl: `defense-defender-${id}` }, attrs: { 'aria-pressed': 'false' } });
        b.addEventListener('click', () => dispatch(actions.select(id)));
        chips[id] = b;
        chipRow.appendChild(b);
      }
    }
    for (let i = 0; i < ids.length; i++) {
      const b = chips[ids[i]];
      const on = ids[i] === focusId;
      const custom = isCustom(play, ids[i]) || isHandPlaced(play, ids[i]);
      b.classList.toggle('is-active', on);
      b.classList.toggle('is-custom', custom);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.title = `${ids[i]}: ${describeAssignment(info.current[ids[i]])}${custom ? ' (custom)' : ''}`;
    }
    table.setRows(play.defense.players.map((p) => ({
      id: p.id, job: describeAssignment(p.assignment),
      tag: isCustom(play, p.id) ? 'custom' : isHandPlaced(play, p.id) ? 'moved' : '',
    })));
    table.setActive(state.selection.playerId);
  }

  function paintTargets() {
    const targets = eligibleTargets(info);
    const key = targets.map((t) => t.text).join('|');
    if (key === targetKey) return;
    targetKey = key;
    const opts = targets.map((t) => ({ value: t.id, label: t.text }));
    manTarget.setOptions(opts);
    dblTarget.setOptions(opts);
  }

  function paintDefender(play, state, focusChanged) {
    const sum = focusId ? defenderSummary(info, focusId) : null;
    editor.hidden = !sum;
    noFocus.hidden = !!sum;
    secDef.setBadge(sum ? `${sum.id}${sum.custom ? ' \u00b7 custom' : ''}` : '');
    if (!sum) return;
    // a slider that still has focus would refuse the new defender's value
    if (focusChanged && el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') document.activeElement.blur();
    const p = findPlayer(play, focusId).player;
    const raw = p.assignment;
    const a = raw || {};
    w.setText(who, `${sum.id} \u00b7 ${POS_WORDS[sum.pos] || sum.pos}${sum.name && sum.name !== sum.id ? ` \u00b7 ${sum.name}` : ''}`);
    w.setText(nowLine, sum.now);
    w.setText(callLine, sum.custom ? `Custom job. The call (${getCoverage(play.defense.coverageId).label}) would give him: ${sum.call}.` : `This is his job in ${getCoverage(play.defense.coverageId).label}. Change anything below to give him a custom job.`);
    const v = vacatedBy(info, focusId);
    vacatedBox.hidden = !v;
    w.setText(vacatedBox, v ? `Left open: ${v.text}` : '');
    const pick = state.defense && state.defense.pick && state.defense.pick.defId === focusId ? state.defense.pick : null;
    pickBanner.hidden = !pick;
    if (pick) w.setText(pickText, pick.kind === 'double' ? `Tap the receiver ${focusId} should help on.` : `Tap the receiver ${focusId} should cover.`);
    manPick.setPressed(!!pick && pick.kind === 'man');
    dblPick.setPressed(!!pick && pick.kind === 'double');
    job.set(sum.job);

    const type = a.type;
    manBox.hidden = type !== 'man';
    zoneBox.hidden = type !== 'zone';
    rushBox.hidden = type !== 'rush' && type !== 'blitz';
    spyBox.hidden = type !== 'spy';
    dblBox.hidden = type !== 'double';
    matchBox.hidden = type !== 'match';
    if (type === 'man') {
      manTarget.set(a.targetId);
      manTech.set(a.technique);
      manLev.set(a.leverage);
      manCushion.set(a.cushion);
      manCushion.setDisabled(a.technique === 'press');
    } else if (type === 'zone') {
      zoneSel.set(a.zone);
      const fam = zoneFamily(a.zone);
      w.setText(zoneDoc, fam === 'custom' ? 'A hand-made area: he drops to the landmark and covers the rectangle around it.' : `${ZONE_PARAM_DEFS[fam] ? ZONE_PARAM_DEFS[fam].doc : ''}${a.edited ? ' You have reshaped this zone.' : ''}`);
      zoneDepth.set(a.landmark.dx);
      zoneLat.set(a.landmark.dy);
      zoneWidth.set(a.width);
      zoneSpan.set(Math.min(60, a.depth));
      const poly = Array.isArray(a.poly);
      zoneWidth.setDisabled(poly);
      zoneSpan.setDisabled(poly);
      zoneReset.el.hidden = fam === 'custom' || !a.edited;
    } else if (type === 'rush' || type === 'blitz') {
      rushLane.set(a.lane);
      rushDelay.set(a.delay || 0);
      rushMove.set(a.move || 'auto');
      rushMove.el.hidden = !!a.sim;
      rushSim.set(!!a.sim);
      const eff = effectiveAssignment(a);
      w.setText(rushSimDoc, a.sim ? `He steps toward the line as if rushing, then drops to: ${describeAssignment(eff)}.` : 'A real rusher. Turn this on to show pressure and then drop into coverage (a simulated pressure).');
    } else if (type === 'spy') {
      spyDepth.set(a.depth);
    } else if (type === 'double') {
      dblTarget.set(a.targetId);
      dblRole.set(a.role);
    } else if (type === 'match') {
      const m = matchRuleNotes(a);
      w.setText(matchLead, m ? `${m.label}: he reads ${m.key} and reacts after his recognition delay.` : 'Pattern-match rule');
      fillList(matchLines, m ? m.lines : []);
      w.setText(matchThresh, m ? `${m.thresholds} Change them under "Technique (whole defense)".` : '');
      matchTech.el.hidden = a.rule !== 'q_corner';
      if (a.rule === 'q_corner') matchTech.set(a.technique === 'MEG' ? 'MEG' : 'MOD');
    }
    alignDepth.set(p.align.dx);
    alignLat.set(p.align.dy);
    w.setText(alignDoc, `${fmt.depth(p.align.dx)}, ${fmt.lateral(p.align.dy)} of the ball. ${sum.handPlaced ? 'Placed by hand: he stays here whatever the call says.' : 'Lined up by the call. Drag him on the field or use the sliders to place him by hand.'}`);
    alignReset.el.hidden = !sum.handPlaced;
    resetOne.setDisabled(!sum.custom && !sum.handPlaced);
  }

  function paintBlitz(play) {
    const n = coverageCounts(play);
    w.setText(rushSummary, `${n.rushers} rush the quarterback \u00b7 ${11 - n.rushers} in coverage${n.sim > 0 ? ` (${n.sim} faking a rush)` : ''}`);
    const cand = pressureCandidates(info);
    const key = `${cand.canBlitz.map((c) => c.text).join('|')}#${cand.canDrop.map((c) => c.text).join('|')}`;
    if (key !== pressureKey) {
      pressureKey = key;
      const keepB = blitzWho.input.value;
      const keepD = dropWho.input.value;
      blitzWho.setOptions(cand.canBlitz.map((c) => ({ value: c.id, label: c.text })), cand.canBlitz.some((c) => c.id === keepB) ? keepB : cand.canBlitz.length ? cand.canBlitz[0].id : '');
      dropWho.setOptions(cand.canDrop.map((c) => ({ value: c.id, label: c.text })), cand.canDrop.some((c) => c.id === keepD) ? keepD : cand.canDrop.length ? cand.canDrop[0].id : '');
    }
    blitzAdd.setDisabled(cand.canBlitz.length === 0);
    dropAdd.setDisabled(cand.canDrop.length === 0);
    paintBlitzPreview();
    const changes = pressureChanges(info);
    secBlitz.setBadge(changes.length ? `${changes.length} change${changes.length === 1 ? '' : 's'}` : `${n.rushers} rushers`);
    w.clear(changeList);
    if (changes.length === 0) {
      changeList.appendChild(h('li', { class: 'gl-defense__change is-none', text: 'None: the rush is exactly what the call sends.' }));
      return;
    }
    for (let i = 0; i < changes.length; i++) {
      const c = changes[i];
      const id = c.id;
      changeList.appendChild(h('li', { class: `gl-defense__change is-${c.kind}`, dataset: { gl: `defense-pressure-${id}` } },
        h('div', { class: 'gl-defense__change-text' },
          h('strong', { text: `${id}: ${c.kind === 'added' ? 'added rusher' : c.kind === 'sim' ? 'fake rush' : 'dropped out of the rush'}` }),
          h('span', { text: ` \u2014 ${c.text}` }),
          c.vacated ? h('p', { class: 'gl-defense__warn', text: c.vacated }) : null),
        w.button({ label: 'Undo', size: 'sm', dataset: { gl: `defense-pressure-undo-${id}` }, onClick: () => edit((d) => clearOverride(d, id)) }).el));
    }
  }

  function paintTechnique(play) {
    const d = play.defense;
    cushion.set(d.cushion);
    safety.set(d.safetyDepth);
    leverage.set(d.cornerLeverage);
    press.set(pressValue(d.pressLevel));
    paintZoneParams(play, false);
    const match = usesMatchRules(play);
    mpBox.hidden = !match;
    if (match) {
      for (let i = 0; i < mpSliders.length; i++) mpSliders[i].ctl.set(matchParamValue(play, mpSliders[i].def.key));
      mpCorner.set(d.matchParams && d.matchParams.cornerTechnique === 'MEG' ? 'MEG' : 'MOD');
    }
    resetCustom.setDisabled(!hasCustomWork(play));
  }

  function update(state) {
    const play = state.play;
    const sel = state.selection.playerId;
    const pick = state.defense ? state.defense.pick : null;
    const playChanged = play !== lastPlay;
    if (!playChanged && sel === lastSel && pick === lastPick) return;
    if (playChanged) info = defenseInfo(play);
    // which defender is being edited: the selected one; while a receiver is being picked, the one who is picking;
    // otherwise the last one, so selecting an offensive player does not blank the editor
    const hit = sel ? findPlayer(play, sel) : null;
    if (pick && findPlayer(play, pick.defId)) focusId = pick.defId;
    else if (hit && hit.team === 'D') focusId = sel;
    else if (focusId && !findPlayer(play, focusId)) focusId = null;
    const focusChanged = focusId !== lastFocus;
    lastPlay = play;
    lastSel = sel;
    lastPick = pick;
    lastFocus = focusId;
    if (playChanged) {
      paintCall(play);
      paintCheck(play);
      paintTargets();
      paintBlitz(play);
      paintTechnique(play);
    }
    paintChips(play, state);
    paintDefender(play, state, focusChanged);
  }

  return { update };
}
