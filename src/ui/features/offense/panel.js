// GRIDIRON LAB - offense designer panel (left region / Design tab).
//
// One panel, six collapsible sections: formation rules (live legality + sandbox + one-tap fixes), route editor for
// the selected receiver, concept / flip / mirror, pre-snap motion, protection, and the quarterback's read order.
// Every control dispatches actions.updatePlay with a pure edit from ./edits.js (or ./legality.js): the panel never
// computes an outcome, it only changes PlayConfig fields the engine consumes and shows what the play now says.
//
// Rendering: static controls are built once; lists that depend on the play (waypoints, roles, reads, violations) are
// rebuilt whenever the play or the selection changes, and focus is restored by data-gl so keyboard users keep
// their place. Sliders are never rebuilt (rebuilding would cancel the drag).

import { describeRoute, getRouteTemplate } from '../../../offense/routes.js';
import { CONCEPTS, getConcept } from '../../../offense/concepts.js';
import { MOTION_TYPES, MOTION_RULES, motionLength, motionDuration } from '../../../offense/motion.js';
import { getCoverage, isRusher } from '../../../defense/coverages.js';
import {
  CUT_OPTIONS, STEM_OPTIONS, AFTER_END_OPTIONS, OPTION_MODE_OPTIONS, OPTION_KIND_TEXT, ROLE_OPTIONS, PROTECTION_OPTIONS,
  DROP_OPTIONS, PROGRESSION_MODE_OPTIONS, READ_KIND_OPTIONS, QB_STYLE_SLIDERS, conceptNotes, conceptFit, routeShape,
  routeThumb, routeGroups, labelOf, docOf, THUMB_SIZE,
} from './catalog.js';
import {
  offPlayer, isSkill, skillPlayers, snapSpot, isTemplateRoute, applyPresetRoute, setRouteParams, setRoutePoint,
  addRoutePoint, removeRoutePoint, setReleaseDelay, setRouteStem, setRouteAfterEnd, optionModes, optionModeOf,
  setRouteOption, mirrorPlayerRoute, copyRoute, clearPlayerRoute, applyConceptHere, flipFormation, mirrorPlay,
  setMotion, setMotionSnap, setMotionEnd, setProtectionScheme, setRole, isProtector, setBlockTarget, hotReceiver,
  setHotReceiver, moveRead, setReadKind, setReadKey, setReadMinTime, removeRead, unreadReceivers, addRead, setQbPlan,
  setSandbox, PARAM_LIMITS, RELEASE_DELAY_MAX, POINT_PAUSE_MAX, POINT_SPEED_MIN, READ_MIN_TIME_MAX,
} from './edits.js';
import { ROUTE_MAX_POINTS } from '../../../offense/playbuilder.js';
import { legalityReport, applyLegalityFix } from './legality.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs) {
  const e = document.createElementNS(SVG_NS, tag);
  const keys = Object.keys(attrs || {});
  for (let i = 0; i < keys.length; i++) e.setAttribute(keys[i], String(attrs[keys[i]]));
  return e;
}

/** Inline SVG picture of a route (see catalog.routeShape). */
function routeSvg(shape, size) {
  const s = size || THUMB_SIZE;
  const svg = svgEl('svg', { viewBox: `0 0 ${shape.size} ${shape.size}`, width: s, height: s, class: 'gl-offense__thumb', 'aria-hidden': 'true', focusable: 'false' });
  for (let i = 0; i < shape.alts.length; i++) svg.appendChild(svgEl('path', { d: shape.alts[i], class: 'gl-offense__thumb-alt' }));
  svg.appendChild(svgEl('path', { d: shape.d, class: 'gl-offense__thumb-line' }));
  if (shape.arrow) svg.appendChild(svgEl('path', { d: shape.arrow, class: 'gl-offense__thumb-arrow' }));
  svg.appendChild(svgEl('circle', { cx: shape.start.x, cy: shape.start.y, r: 2.6, class: 'gl-offense__thumb-start' }));
  return svg;
}

function trim(v, digits) {
  const d = digits === undefined ? 2 : digits;
  return String(Math.round(v * 10 ** d) / 10 ** d);
}

const KEY_MODES = ['defender_key', 'high_low'];

export function mountOffensePanel(el, ctx) {
  const { h, w, fmt, actions, dispatch } = ctx;
  const root = h('div', { class: 'gl-offense', dataset: { gl: 'offense-panel' } });
  el.appendChild(root);

  // ---- plumbing --------------------------------------------------------------------------------------------
  let lastPlay = null;
  let lastSel = null;
  let lastPoint = -2;
  const openDetails = { library: false, checklist: false, motionRules: false, assignments: false, style: false, cuts: false, kinds: false };

  const playNow = () => ctx.getState().play;
  const selectedId = () => {
    const id = ctx.getState().selection.playerId;
    const p = id ? offPlayer(playNow(), id) : null;
    return p && isSkill(p) ? id : null;
  };

  /** Run a pure edit as ONE undoable play update, then repaint at once. Returns what the edit returned. */
  function act(fn, opts) {
    let res;
    dispatch(actions.updatePlay((d) => { res = fn(d); }, opts));
    sync();
    return res;
  }

  function note(text, cls) {
    return h('p', { class: `gl-note${cls ? ` ${cls}` : ''}`, text });
  }

  /** <details> that remembers whether it is open across rebuilds. */
  function details(key, summary, gl, ...children) {
    const d = h('details', { class: 'gl-offense__details', dataset: { gl } }, h('summary', { class: 'gl-offense__summary', text: summary }), ...children);
    d.open = !!openDetails[key];
    d.addEventListener('toggle', () => { openDetails[key] = d.open; });
    return d;
  }

  /**
   * minus / number field / plus. `get` reads the live value from the store at click time, so two quick taps count
   * twice. opts: { label, gl, min, max, step, get(), onChange(v), unit, digits, disabled }
   */
  function numStep(o) {
    const digits = o.digits === undefined ? (String(o.step).indexOf('.') >= 0 ? String(o.step).split('.')[1].length : 0) : o.digits;
    const clampV = (v) => Math.min(o.max, Math.max(o.min, v));
    const input = h('input', {
      class: 'gl-input gl-input--num gl-offense__num', type: 'number', dataset: { gl: o.gl },
      attrs: { min: o.min, max: o.max, step: o.step, inputmode: 'decimal', 'aria-label': o.ariaLabel || o.label },
    });
    input.value = trim(o.get(), digits);
    const commit = (v) => {
      if (!Number.isFinite(v)) return;
      o.onChange(clampV(Math.round(v / o.step) * o.step));
    };
    input.addEventListener('change', () => commit(Number(input.value)));
    const dec = w.button({ icon: 'minus', variant: 'ghost', title: `Less: ${o.label}`, dataset: { gl: `${o.gl}-dec` }, onClick: () => commit(o.get() - o.step) });
    const inc = w.button({ icon: 'plus', variant: 'ghost', title: `More: ${o.label}`, dataset: { gl: `${o.gl}-inc` }, onClick: () => commit(o.get() + o.step) });
    if (o.disabled) {
      input.disabled = true;
      dec.setDisabled(true);
      inc.setDisabled(true);
    }
    return h('div', { class: 'gl-offense__field' },
      o.hideLabel ? null : h('span', { class: 'gl-field__label', text: o.unit ? `${o.label} (${o.unit})` : o.label }),
      h('div', { class: 'gl-offense__stepper', attrs: { role: 'group', 'aria-label': o.label } }, dec.el, input, inc.el));
  }

  function selectOf(o) {
    return w.select({ label: o.label, title: o.title || o.label, options: o.options, value: o.value, dataset: { gl: o.gl }, onChange: o.onChange });
  }

  // ---- 0. player picker ----------------------------------------------------------------------------------------
  const pickRow = h('div', { class: 'gl-offense__chips', attrs: { role: 'group', 'aria-label': 'Player to edit' } });
  const pickWrap = h('div', { class: 'gl-offense__picker' }, h('span', { class: 'gl-sr', text: 'Player to edit' }), pickRow);

  function renderPicker(play, sel) {
    w.clear(pickRow);
    const list = skillPlayers(play);
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const chip = w.chip({
        label: p.id, pressed: p.id === sel, dataset: { gl: `offense-player-${p.id}` },
        title: `${p.name || p.id} - ${p.route ? fmt.titleCase(p.route.name) : 'pass protection'}`,
        onChange: () => { dispatch(actions.select(p.id === selectedId() ? null : p.id)); sync(); },
      });
      pickRow.appendChild(chip.el);
    }
  }

  // ---- 1. formation rules --------------------------------------------------------------------------------------
  const legalBody = h('div', { class: 'gl-offense__stack' });
  const sandbox = w.toggle({
    label: 'Sandbox: allow illegal formations', dataset: { gl: 'offense-sandbox' },
    title: 'When on, an illegal formation is still simulated and receivers who would be ineligible may catch the ball.',
    onChange: (v) => act((d) => setSandbox(d, v)),
  });
  const secLegal = w.section({ title: 'Formation rules' }, legalBody, sandbox.el);

  function renderLegality(play) {
    const rep = legalityReport(play);
    w.clear(legalBody);
    const tone = rep.errors ? (rep.sandbox ? 'warn' : 'bad') : rep.warnings ? 'warn' : 'good';
    legalBody.appendChild(h('div', { class: 'gl-offense__status', dataset: { gl: 'offense-legality', tone, legal: String(rep.legal), blocked: String(rep.blocked) }, attrs: { role: 'status' } },
      ctx.icon(rep.errors ? 'info' : 'check', 18),
      h('div', null, h('div', { class: 'gl-offense__status-head', text: rep.headline }), h('div', { class: 'gl-offense__status-detail', text: rep.detail }))));
    rep.items.forEach((it, i) => {
      const fix = it.fix
        ? w.button({ label: it.fix.label, size: 'sm', variant: 'primary', dataset: { gl: `offense-fix-${i}`, fix: it.fix.id }, onClick: () => {
          const ok = act((d) => applyLegalityFix(d, it.fix.id));
          if (!ok) ctx.toast('That fix no longer applies.', { kind: 'bad' });
        } })
        : null;
      legalBody.appendChild(h('div', { class: 'gl-offense__issue', dataset: { gl: `offense-issue-${i}`, severity: it.severity, code: it.code } },
        h('div', { class: 'gl-offense__issue-title' }, h('span', { class: 'gl-offense__tag', dataset: { tone: it.severity === 'error' ? 'bad' : 'warn' }, text: it.severity === 'error' ? 'Illegal' : 'Check' }), it.title),
        h('div', { class: 'gl-offense__issue-msg', text: it.message }),
        note(it.advice),
        fix ? fix.el : null));
    });
    legalBody.appendChild(details('checklist', 'Rule checklist', 'offense-checklist',
      h('ul', { class: 'gl-offense__checklist' }, rep.checklist.map((c) => h('li', { dataset: { ok: String(c.ok), warn: String(c.warn), rule: c.id } },
        h('span', { class: 'gl-offense__check-mark', text: c.ok ? (c.warn ? '!' : '\u2713') : '\u2715', attrs: { 'aria-hidden': 'true' } }),
        h('div', null, h('div', { class: 'gl-offense__check-label', text: `${c.label}${c.ok ? '' : ' - no'}` }), h('div', { class: 'gl-offense__check-detail', text: c.detail })))))));
    sandbox.set(rep.sandbox);
    secLegal.setBadge(rep.errors ? `${rep.errors} problem${rep.errors === 1 ? '' : 's'}${rep.sandbox ? ' (sandbox)' : ''}` : rep.warnings ? `Legal, ${rep.warnings} to check` : 'Legal');
  }

  // ---- 2. route editor -----------------------------------------------------------------------------------------
  const routeHead = h('div', { class: 'gl-offense__stack' });
  const routeBody = h('div', { class: 'gl-offense__stack' });
  const libButtons = {};
  const library = h('div', { class: 'gl-offense__library' });
  routeGroups().forEach((g) => {
    const grid = h('div', { class: 'gl-offense__lib-grid' });
    g.routes.forEach((r) => {
      const b = h('button', {
        class: 'gl-offense__lib-btn', type: 'button', dataset: { gl: `offense-route-${r.id}` }, title: describeRoute(r.id),
        on: { click: () => {
          const id = selectedId();
          if (!id) return;
          act((d) => applyPresetRoute(d, id, r.id));
        } },
      }, routeSvg(routeThumb(r.id), 40), h('span', { class: 'gl-offense__lib-name', text: r.name + (r.hasOption ? ' *' : '') }));
      libButtons[r.id] = b;
      grid.appendChild(b);
    });
    library.appendChild(h('div', { class: 'gl-offense__lib-group' }, h('div', { class: 'gl-offense__lib-title', text: g.label }), grid));
  });
  library.appendChild(note('* option route: the receiver chooses his break from what the defender does.'));
  const libraryDetails = details('library', 'Route library (36 routes)', 'offense-route-library', library);
  const secRoute = w.section({ title: 'Route' }, routeHead, libraryDetails, routeBody);

  function renderRoute(play, sel, pointIndex) {
    w.clear(routeHead);
    w.clear(routeBody);
    const p = sel ? offPlayer(play, sel) : null;
    const keys = Object.keys(libButtons);
    for (let i = 0; i < keys.length; i++) {
      const on = !!p && !!p.route && p.route.name === keys[i];
      libButtons[keys[i]].classList.toggle('is-active', on);
      libButtons[keys[i]].setAttribute('aria-pressed', on ? 'true' : 'false');
      libButtons[keys[i]].disabled = !p;
    }
    libraryDetails.hidden = !p;
    if (!p) {
      secRoute.setTitle('Route');
      secRoute.setBadge('');
      routeHead.appendChild(note('Pick a receiver above, or tap one on the field, to edit his route.', 'gl-offense__hint'));
      return;
    }
    const id = p.id;
    const live = () => offPlayer(playNow(), id);
    secRoute.setTitle(`Route: ${id}`);
    const r = p.route;
    if (!r) {
      secRoute.setBadge('Blocking');
      routeHead.appendChild(note(`${id} has no route: he stays in to pass-protect. Choose a route from the library below to send him out.`, 'gl-offense__hint'));
      return;
    }
    const tmpl = isTemplateRoute(r) ? getRouteTemplate(r.name) : null;
    secRoute.setBadge(fmt.titleCase(r.name));
    const spot = snapSpot(p);

    routeHead.appendChild(h('div', { class: 'gl-offense__route-head' },
      routeSvg(routeShape(r.points, r.option ? r.option.alternatives : null, 56), 56),
      h('div', null,
        h('div', { class: 'gl-offense__route-name', text: `${fmt.titleCase(r.name)}${tmpl ? '' : ' (hand-shaped)'}` }),
        note(describeRoute(r)),
        p.role === 'check_release' ? note('He pass-protects first, then releases (see Protection).') : null)));

    // library shape parameters
    if (tmpl) {
      const names = { depth: ['Depth', 'yd'], width: ['Width', 'yd'], breakAngle: ['Break angle', 'deg'] };
      const row = h('div', { class: 'gl-offense__grid' });
      tmpl.adjustable.forEach((k) => {
        const lim = PARAM_LIMITS[k];
        row.appendChild(numStep({
          label: names[k][0], unit: names[k][1], gl: `offense-route-param-${k}`, min: lim.min, max: lim.max, step: lim.step,
          get: () => { const q = live(); return q && q.route && q.route.params ? q.route.params[k] : lim.min; },
          onChange: (v) => act((d) => setRouteParams(d, id, { [k]: v }), { coalesce: `offense-param-${id}-${k}` }),
        }));
      });
      routeBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Shape' }), row,
        note('Changing the shape rebuilds the route from the library, so hand-edited waypoints below are replaced.')));
    }

    // waypoints
    const wps = h('div', { class: 'gl-offense__wps' });
    r.points.forEach((pt, i) => {
      const lp = () => { const q = live(); return q && q.route && q.route.points[i] ? q.route.points[i] : pt; };
      const card = h('div', { class: `gl-offense__wp${pointIndex === i ? ' is-active' : ''}`, dataset: { gl: `offense-wp-${i}` } },
        h('div', { class: 'gl-offense__wp-head' },
          h('button', { class: 'gl-offense__wp-pick', type: 'button', dataset: { gl: `offense-wp-${i}-select` }, title: 'Highlight this waypoint on the field', attrs: { 'aria-pressed': pointIndex === i ? 'true' : 'false' },
            on: { click: () => { dispatch(actions.select(id, pointIndex === i ? -1 : i)); sync(); } } },
          h('span', { class: 'gl-offense__wp-n', text: String(i + 1) }), h('span', { text: i === r.points.length - 1 ? 'End of route' : `Break ${i + 1}` })),
          r.points.length > 1 ? w.button({ icon: 'trash', variant: 'ghost', size: 'sm', title: `Delete waypoint ${i + 1}`, dataset: { gl: `offense-wp-${i}-remove` }, onClick: () => act((d) => removeRoutePoint(d, id, i)) }).el : null),
        h('div', { class: 'gl-offense__grid' },
          numStep({ label: 'Depth', unit: 'yd', gl: `offense-wp-${i}-depth`, min: -8, max: 60, step: 0.5, get: () => { const q = live(); return (q ? snapSpot(q).dx : spot.dx) + lp().dx; },
            onChange: (v) => act((d) => setRoutePoint(d, id, i, { depth: v }), { coalesce: `offense-wp-${id}-${i}-depth` }) }),
          numStep({ label: 'Lateral', unit: 'yd', gl: `offense-wp-${i}-lateral`, min: -53, max: 53, step: 0.5, get: () => lp().dy,
            onChange: (v) => act((d) => setRoutePoint(d, id, i, { lateral: v }), { coalesce: `offense-wp-${id}-${i}-lateral` }) }),
          selectOf({ label: 'Cut', gl: `offense-wp-${i}-cut`, options: CUT_OPTIONS, value: pt.cut || 'sharp', title: docOf(CUT_OPTIONS, pt.cut || 'sharp'), onChange: (v) => act((d) => setRoutePoint(d, id, i, { cut: v })) }).el,
          numStep({ label: 'Speed in', unit: '%', gl: `offense-wp-${i}-speed`, min: POINT_SPEED_MIN * 100, max: 100, step: 5, get: () => Math.round((lp().speed === undefined ? 1 : lp().speed) * 100),
            onChange: (v) => act((d) => setRoutePoint(d, id, i, { speed: v / 100 }), { coalesce: `offense-wp-${id}-${i}-speed` }) }),
          numStep({ label: 'Hold', unit: 's', gl: `offense-wp-${i}-pause`, min: 0, max: POINT_PAUSE_MAX, step: 0.1, get: () => lp().pause || 0,
            onChange: (v) => act((d) => setRoutePoint(d, id, i, { pause: v }), { coalesce: `offense-wp-${id}-${i}-pause` }) })));
      wps.appendChild(card);
    });
    const add = w.button({ label: 'Add waypoint', icon: 'plus', size: 'sm', dataset: { gl: 'offense-wp-add' }, onClick: () => {
      const at = act((d) => addRoutePoint(d, id));
      if (at === -1) ctx.toast(r.points.length >= ROUTE_MAX_POINTS ? `A route can have at most ${ROUTE_MAX_POINTS} points.` : 'No room to extend the route.', { kind: 'bad' });
    } });
    routeBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: `Waypoints (${r.points.length})` }),
      note('Depth is yards past the line of scrimmage. Lateral is yards from where he starts: + toward the offense\'s left, - toward its right. Speed in is how fast he runs the leg into the point; Hold is a pause at the point.'),
      wps, add.el,
      details('cuts', 'What the cut types mean', 'offense-cut-help', h('ul', { class: 'gl-offense__rules' }, CUT_OPTIONS.map((c) => h('li', { text: `${c.label}: ${c.doc}` }))))));

    // timing and behaviour
    const stem = w.segmented({ label: 'Stem', value: r.stem || 'straight', options: STEM_OPTIONS.map((s) => ({ value: s.value, label: s.label, title: s.doc, dataset: { gl: `offense-stem-${s.value}` } })), onChange: (v) => act((d) => setRouteStem(d, id, v)) });
    routeBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Release and finish' }),
      numStep({ label: p.role === 'check_release' ? 'Check time before he releases' : 'Release delay', unit: 's', gl: 'offense-release-delay', min: 0, max: RELEASE_DELAY_MAX, step: 0.1,
        get: () => { const q = live(); return q && q.route ? q.route.releaseDelay || 0 : 0; }, onChange: (v) => act((d) => setReleaseDelay(d, id, v), { coalesce: `offense-delay-${id}` }) }),
      h('div', { class: 'gl-offense__field' }, h('span', { class: 'gl-field__label', text: 'Stem' }), stem.el),
      note(docOf(STEM_OPTIONS, r.stem || 'straight')),
      selectOf({ label: 'After the last point', gl: 'offense-after-end', options: AFTER_END_OPTIONS, value: r.afterEnd || 'continue', onChange: (v) => act((d) => setRouteAfterEnd(d, id, v)) }).el,
      note(docOf(AFTER_END_OPTIONS, r.afterEnd || 'continue'))));

    // option route
    const modes = optionModes(r);
    const mode = optionModeOf(r);
    const optOptions = OPTION_MODE_OPTIONS.filter((o) => modes.indexOf(o.value) >= 0);
    if (mode === 'other') optOptions.push({ value: 'other', label: `Custom option (${r.option.alternatives.length} alternatives)`, doc: 'An option that was not built here. Switch it off, or keep it.' });
    const optBlock = h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Option route' }));
    if (optOptions.length > 1) {
      optBlock.appendChild(selectOf({ label: 'At the break he will', gl: 'offense-option', options: optOptions, value: mode, onChange: (v) => { if (v !== 'other') act((d) => setRouteOption(d, id, v)); } }).el);
      optBlock.appendChild(note(mode === 'other' ? optOptions[optOptions.length - 1].doc : docOf(OPTION_MODE_OPTIONS, mode)));
      if (r.option) optBlock.appendChild(note(`${OPTION_KIND_TEXT[r.option.kind] || 'He takes the alternative that ends farthest from the nearest defender.'} Dashed lines in the picture are the alternatives. A less aware receiver can read it wrong.`));
    } else {
      optBlock.appendChild(note('This route has no sideways break to choose between, so it is always run as drawn.'));
    }
    routeBody.appendChild(optBlock);

    // mirror / copy / clear
    const others = skillPlayers(play).filter((q) => q.id !== id);
    let copyTarget = others.length ? others[0].id : '';
    const copySel = selectOf({ label: 'Copy this route to', gl: 'offense-route-copy-to', options: others.map((q) => ({ value: q.id, label: `${q.id} (${q.route ? fmt.titleCase(q.route.name) : 'blocking'})` })), value: copyTarget, onChange: (v) => { copyTarget = v; } });
    const copyBtn = w.button({ label: 'Copy', size: 'sm', dataset: { gl: 'offense-route-copy' }, disabled: !others.length, onClick: () => {
      const to = copySel.input.value || copyTarget;
      const res = act((d) => copyRoute(d, id, to));
      if (res) ctx.toast(`${fmt.titleCase(r.name)} copied to ${to}${res.mirrored ? ', mirrored so it still breaks the same way relative to the ball' : ''}.`, { kind: 'good' });
    } });
    routeBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Mirror, copy, clear' }),
      h('div', { class: 'gl-offense__copy' }, copySel.el, copyBtn.el),
      h('div', { class: 'gl-offense__btns' },
        w.button({ label: 'Mirror route', icon: 'swap', size: 'sm', dataset: { gl: 'offense-route-mirror' }, title: 'Flip the route left / right: an in-breaking route becomes out-breaking.', onClick: () => act((d) => mirrorPlayerRoute(d, id)) }).el,
        w.button({ label: 'Clear route', icon: 'trash', size: 'sm', variant: 'danger', dataset: { gl: 'offense-route-clear' }, title: 'Remove the route: he stays in to block and leaves the read order.', onClick: () => act((d) => clearPlayerRoute(d, id)) }).el)));
  }

  // ---- 3. concept, flip, mirror ----------------------------------------------------------------------------------
  const conceptSel = selectOf({
    label: 'Concept', gl: 'offense-concept',
    options: [{ value: '', label: 'Custom (hand-built)', disabled: true }].concat(CONCEPTS.map((c) => ({ value: c.id, label: c.name }))),
    onChange: (v) => { if (v) act((d) => applyConceptHere(d, v)); },
  });
  const conceptBody = h('div', { class: 'gl-offense__stack' });
  const secConcept = w.section({ title: 'Concept and formation', open: false }, conceptSel.el, conceptBody,
    h('div', { class: 'gl-offense__btns' },
      w.button({ label: 'Flip formation', icon: 'swap', size: 'sm', dataset: { gl: 'offense-flip-formation' }, title: 'Everybody lines up on the other side; routes and motion flip with them. The protection call stays as it is.', onClick: () => act((d) => flipFormation(d)) }).el,
      w.button({ label: 'Mirror whole play', icon: 'swap', size: 'sm', dataset: { gl: 'offense-mirror-play' }, title: 'Flip the formation AND the protection call (slide left becomes slide right).', onClick: () => act((d) => mirrorPlay(d)) }).el),
    note('Flip formation keeps the protection call; Mirror whole play flips the slide direction too. The defense re-aligns to the new formation by its own rules.'));

  function renderConcept(play) {
    const cid = play.offense.conceptId || '';
    conceptSel.set(cid);
    w.clear(conceptBody);
    const c = cid ? getConcept(cid) : null;
    const n = conceptNotes(cid);
    secConcept.setBadge(c ? c.name : 'Custom');
    if (!c) {
      conceptBody.appendChild(note('Hand-built play. Choosing a concept installs its routes, protection, drop and read order on the players where they are lined up now.'));
      return;
    }
    const cov = getCoverage(play.defense.coverageId);
    const names = (ids) => ids.map((x) => getCoverage(x).label).join(', ');
    const kv = h('dl', { class: 'gl-offense__kv' },
      h('dt', { text: 'What it is' }), h('dd', { text: c.doc }));
    if (n) {
      kv.append(
        h('dt', { text: 'The read' }), h('dd', { text: n.read }),
        h('dt', { text: 'Built to attack' }), h('dd', { text: `${names(n.good)}. ${n.why}` }),
        h('dt', { text: 'Harder against' }), h('dd', { text: `${names(n.tough)}. ${n.watch}` }));
    }
    conceptBody.appendChild(kv);
    if (n) {
      const fit = conceptFit(cid, cov.id);
      const text = fit === 'good' ? `The defense is showing ${cov.label}: one of the looks this concept is built to attack.`
        : fit === 'tough' ? `The defense is showing ${cov.label}: a look that usually takes this concept away. ${n.watch}`
          : `The defense is showing ${cov.label}: neither a textbook match nor a known problem for this concept.`;
      conceptBody.appendChild(h('div', { class: 'gl-offense__fit', dataset: { gl: 'offense-concept-fit', fit } }, text));
      conceptBody.appendChild(note('Coaching rule of thumb, not a simulation result. Run the play to see what actually happens.'));
    }
    conceptBody.appendChild(note('Choosing a concept here keeps your alignment and motion. (The Play panel\'s concept menu rebuilds the whole formation instead.)'));
  }

  // ---- 4. motion ---------------------------------------------------------------------------------------------------
  const motionBody = h('div', { class: 'gl-offense__stack' });
  const secMotion = w.section({ title: 'Pre-snap motion', open: false }, motionBody);

  function renderMotion(play, sel) {
    w.clear(motionBody);
    const movers = play.offense.players.filter((q) => q.motion);
    secMotion.setBadge(movers.length ? movers.map((q) => `${q.id}: ${labelOf(MOTION_TYPES.map((m) => ({ value: m.id, label: m.label })), q.motion.type)}`).join(', ') : 'None');
    const p = sel ? offPlayer(play, sel) : null;
    if (!p) {
      secMotion.setTitle('Pre-snap motion');
      motionBody.appendChild(note('Pick a receiver or back above to put him in motion before the snap.', 'gl-offense__hint'));
    } else {
      const id = p.id;
      const live = () => offPlayer(playNow(), id);
      secMotion.setTitle(`Pre-snap motion: ${id}`);
      const cur = p.motion ? p.motion.type : 'none';
      const types = [{ id: 'none', label: 'None', doc: 'He lines up and stays set until the snap.' }].concat(MOTION_TYPES);
      const grid = h('div', { class: 'gl-offense__motion-types', attrs: { role: 'radiogroup', 'aria-label': 'Motion type' } });
      types.forEach((t) => {
        grid.appendChild(h('button', {
          class: `gl-seg__btn gl-offense__motion-btn${cur === t.id ? ' is-active' : ''}`, type: 'button', title: t.doc, dataset: { gl: `offense-motion-${t.id}` },
          attrs: { role: 'radio', 'aria-checked': cur === t.id ? 'true' : 'false' },
          on: { click: () => act((d) => setMotion(d, id, t.id)) },
        }, t.label));
      });
      motionBody.appendChild(grid);
      const def = types.find((t) => t.id === cur);
      motionBody.appendChild(note(def ? def.doc : ''));
      if (p.motion) {
        const end = snapSpot(p);
        const snapT = w.toggle({ label: 'Snap the ball while he is still moving', value: !!p.motion.snapOnMotion, dataset: { gl: 'offense-motion-snap' }, onChange: (v) => act((d) => setMotionSnap(d, id, v)) });
        motionBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Snap timing' }), snapT.el,
          note(p.motion.snapOnMotion ? 'The ball is snapped as he reaches the end of the path, at speed.' : 'He reaches the end of the path, comes set, and then the ball is snapped.'),
          note(`Path ${trim(motionLength(p), 1)} yards: the snap comes about ${trim(motionDuration(p), 1)} seconds after he starts. The defense sees the motion before the snap.`)));
        motionBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Where he is at the snap' }),
          h('div', { class: 'gl-offense__grid' },
            numStep({ label: 'Depth', unit: 'yd', gl: 'offense-motion-depth', min: 1, max: 12, step: 0.5, get: () => { const q = live(); return q && q.motion ? -snapSpot(q).dx : -end.dx; },
              onChange: (v) => act((d) => setMotionEnd(d, id, { depth: v }), { coalesce: `offense-motion-${id}-depth` }) }),
            numStep({ label: 'Lateral', unit: 'yd', gl: 'offense-motion-lateral', min: -26, max: 26, step: 0.5, get: () => { const q = live(); return q && q.motion ? snapSpot(q).dy : end.dy; },
              onChange: (v) => act((d) => setMotionEnd(d, id, { lateral: v }), { coalesce: `offense-motion-${id}-lateral` }) })),
          note('Depth is yards behind the line; lateral is yards from the ball, + to the offense\'s left and - to its right.'),
          note(p.route ? (isTemplateRoute(p.route) ? `His ${fmt.titleCase(p.route.name)} route is re-fitted to start from this spot.` : 'His hand-shaped route starts from this spot unchanged - check it on the field.') : 'He blocks from this spot.')));
      }
    }
    motionBody.appendChild(details('motionRules', 'Motion rules', 'offense-motion-rules', h('ul', { class: 'gl-offense__rules' }, MOTION_RULES.map((t) => h('li', { text: t })))));
  }

  // ---- 5. protection -------------------------------------------------------------------------------------------------
  const protSel = selectOf({ label: 'Protection call', gl: 'offense-protection', options: PROTECTION_OPTIONS, onChange: (v) => act((d) => setProtectionScheme(d, v)) });
  const protDoc = note('');
  const protBody = h('div', { class: 'gl-offense__stack' });
  const secProt = w.section({ title: 'Protection', open: false }, protSel.el, protDoc, protBody);

  function renderProtection(play) {
    const o = play.offense;
    protSel.set(o.protection.scheme);
    w.setText(protDoc, docOf(PROTECTION_OPTIONS, o.protection.scheme));
    secProt.setBadge(labelOf(PROTECTION_OPTIONS, o.protection.scheme));
    w.clear(protBody);
    const skills = skillPlayers(play);
    const stay = skills.filter((q) => q.role === 'block').map((q) => q.id);
    const check = skills.filter((q) => q.role === 'check_release').map((q) => q.id);
    const rushers = play.defense.players.filter((d) => isRusher(d.assignment)).length;
    const blockers = 5 + stay.length + check.length;
    protBody.appendChild(h('div', { class: 'gl-offense__count', dataset: { gl: 'offense-protection-count', blockers: String(blockers), rushers: String(rushers) } },
      `${blockers} can block: 5 linemen${stay.length ? ` + ${stay.join(', ')}` : ''}${check.length ? ` + ${check.join(', ')} (checking first)` : ''}. The defense is set to rush ${rushers}.`
      + (rushers > blockers ? ' More rushers than blockers: somebody comes free, so give the quarterback a hot receiver.' : '')));

    const roles = h('div', { class: 'gl-offense__roles' });
    skills.forEach((q) => {
      const seg = w.segmented({
        label: `${q.id} job`, value: q.role,
        options: ROLE_OPTIONS.map((r) => ({ value: r.value, label: r.value === 'check_release' ? 'Check' : r.label, title: `${r.label}: ${r.doc}`, dataset: { gl: `offense-role-${q.id}-${r.value}` } })),
        onChange: (v) => act((d) => setRole(d, q.id, v)),
      });
      roles.appendChild(h('div', { class: 'gl-offense__role', dataset: { gl: `offense-role-${q.id}` } },
        h('span', { class: 'gl-offense__role-id', text: q.id }), seg.el,
        h('span', { class: 'gl-offense__role-what', text: q.route ? fmt.titleCase(q.route.name) : 'Pass protect' })));
    });
    protBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Backs, tight ends and receivers' }), roles,
      note('Route = releases at the snap. Check = pass-protects first and leaks out late if nobody comes for him. Block = stays in for the whole play.')));

    const runners = skills.filter((q) => q.route && (q.role === 'route' || q.role === 'check_release'));
    const hot = hotReceiver(play) || '';
    protBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Hot route' }),
      selectOf({ label: 'Hot receiver', gl: 'offense-hot', value: hot, options: [{ value: '', label: 'None' }].concat(runners.map((q) => ({ value: q.id, label: `${q.id} (${fmt.titleCase(q.route.name)})` }))), onChange: (v) => act((d) => setHotReceiver(d, v || null)) }).el,
      note('When the quarterback sees a rusher coming free that he cannot outlast, he throws to the hot receiver at once instead of working through his reads. Pick a short, quick route.')));

    const defenders = play.defense.players.map((d) => ({ value: d.id, label: `${d.id} (${d.pos}${isRusher(d.assignment) ? ', rushing' : ''})` }));
    const rows = h('div', { class: 'gl-offense__assign' });
    o.players.filter(isProtector).forEach((q) => {
      const cur = q.block && q.block.rule === 'man' && q.block.targetId ? q.block.targetId : 'auto';
      rows.appendChild(selectOf({ label: `${q.id} blocks`, gl: `offense-block-${q.id}`, value: cur, options: [{ value: 'auto', label: 'By the protection call' }].concat(defenders), onChange: (v) => act((d) => setBlockTarget(d, q.id, v)) }).el);
    });
    const manual = o.players.filter((q) => q.block && q.block.rule === 'man' && q.block.targetId).length;
    protBody.appendChild(details('assignments', `Individual assignments${manual ? ` (${manual} set)` : ''}`, 'offense-assignments',
      note('Tell one blocker to take one specific defender. He takes that man and nobody else, whatever the call.'), rows));
  }

  // ---- 6. quarterback ----------------------------------------------------------------------------------------------------
  const dropSel = selectOf({ label: 'Drop', gl: 'offense-drop', options: DROP_OPTIONS.map((d) => ({ value: d.value, label: `${d.label} - sets up ${trim(d.depth, 1)} yd deep`, group: d.group })), onChange: (v) => act((d) => setQbPlan(d, { dropType: v })) });
  const dropDoc = note('');
  const modeSel = selectOf({ label: 'How he reads it', gl: 'offense-mode', options: PROGRESSION_MODE_OPTIONS, onChange: (v) => act((d) => setQbPlan(d, { progressionMode: v })) });
  const modeDoc = note('');
  const readsBody = h('div', { class: 'gl-offense__stack' });
  const sliders = {};
  const styleBox = h('div', { class: 'gl-offense__stack' });
  QB_STYLE_SLIDERS.forEach((s) => {
    const coalesce = `offense-qb-${s.key}`;
    const sl = w.slider({
      label: s.label, min: s.min, max: s.max, step: s.step, unit: s.unit, dataset: { gl: `offense-qb-${s.key}` },
      onInput: (v) => { dispatch(actions.updatePlay((d) => { setQbPlan(d, { [s.key]: v }); }, { coalesce })); },
      onChange: () => dispatch(actions.endGesture()),
    });
    sliders[s.key] = sl;
    styleBox.append(sl.el, note(s.doc));
  });
  const styleDetails = details('style', 'Decision style', 'offense-qb-style', styleBox);
  const secQb = w.section({ title: 'Quarterback reads', open: false }, dropSel.el, dropDoc, modeSel.el, modeDoc, readsBody, styleDetails);

  let drag = null; // { from, to, rows, pointerId }

  function dropIndex(rows, y) {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return rows.length;
  }

  function renderReads(play) {
    const qb = play.offense.qb;
    dropSel.set(qb.dropType);
    w.setText(dropDoc, docOf(DROP_OPTIONS, qb.dropType));
    modeSel.set(qb.progressionMode);
    w.setText(modeDoc, docOf(PROGRESSION_MODE_OPTIONS, qb.progressionMode));
    QB_STYLE_SLIDERS.forEach((s) => sliders[s.key].set(qb[s.key]));
    const prog = qb.progression || [];
    secQb.setBadge(prog.length ? prog.map((r) => r.targetId).join(' \u2192 ') : 'No reads');
    w.clear(readsBody);
    const keyed = KEY_MODES.indexOf(qb.progressionMode) >= 0;
    const defenders = play.defense.players.map((d) => ({ value: d.id, label: `${d.id} (${d.pos})` }));
    const list = h('ol', { class: 'gl-offense__reads', dataset: { gl: 'offense-reads' } });
    const rowEls = [];
    let primaryDone = false;
    prog.forEach((e, i) => {
      const p = offPlayer(play, e.targetId);
      const isPrimary = e.kind === 'read' && !primaryDone;
      if (isPrimary) primaryDone = true;
      const tag = isPrimary ? 'Primary' : labelOf(READ_KIND_OPTIONS, e.kind);
      const handle = h('button', {
        class: 'gl-offense__handle', type: 'button', dataset: { gl: `offense-read-${i}-handle` }, title: 'Drag to change the read order (or use the arrow keys)',
        attrs: { 'aria-label': `Move read ${i + 1}, ${e.targetId}. Use the up and down arrow keys.` },
      }, ctx.icon('more', 18));
      handle.addEventListener('keydown', (ev) => {
        const dlt = ev.key === 'ArrowUp' ? -1 : ev.key === 'ArrowDown' ? 1 : 0;
        if (!dlt) return;
        ev.preventDefault();
        const to = i + dlt;
        if (act((d) => moveRead(d, i, to))) {
          const next = root.querySelector(`[data-gl="offense-read-${Math.max(0, Math.min(prog.length - 1, to))}-handle"]`);
          if (next) next.focus();
        }
      });
      handle.addEventListener('pointerdown', (ev) => {
        if (ev.button !== undefined && ev.button > 0) return;
        ev.preventDefault();
        drag = { from: i, to: i, pointerId: ev.pointerId };
        try { handle.setPointerCapture(ev.pointerId); } catch (err) { /* synthetic pointers cannot be captured */ }
        row.classList.add('is-dragging');
        list.classList.add('is-sorting');
      });
      handle.addEventListener('pointermove', (ev) => {
        if (!drag || drag.pointerId !== ev.pointerId) return;
        const at = dropIndex(rowEls, ev.clientY);
        drag.to = at > drag.from ? at - 1 : at;
        for (let k = 0; k < rowEls.length; k++) {
          rowEls[k].classList.toggle('is-drop-before', at === k && at !== drag.from && at !== drag.from + 1);
          rowEls[k].classList.toggle('is-drop-after', at === rowEls.length && k === rowEls.length - 1 && drag.from !== k);
        }
      });
      const finish = (ev, commit) => {
        if (!drag || drag.pointerId !== ev.pointerId) return;
        const d0 = drag;
        drag = null;
        list.classList.remove('is-sorting');
        for (let k = 0; k < rowEls.length; k++) rowEls[k].classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
        if (commit && d0.to !== d0.from) act((d) => moveRead(d, d0.from, d0.to));
      };
      handle.addEventListener('pointerup', (ev) => finish(ev, true));
      handle.addEventListener('pointercancel', (ev) => finish(ev, false));

      const row = h('li', { class: 'gl-offense__read', dataset: { gl: `offense-read-${i}`, target: e.targetId, kind: e.kind } },
        h('div', { class: 'gl-offense__read-top' },
          handle,
          h('span', { class: 'gl-offense__read-n', text: String(i + 1) }),
          h('button', { class: 'gl-offense__read-who', type: 'button', dataset: { gl: `offense-read-${i}-select` }, title: 'Select this receiver', on: { click: () => { dispatch(actions.select(e.targetId)); sync(); } } },
            h('span', { class: 'gl-offense__read-id', text: e.targetId }),
            h('span', { class: 'gl-offense__read-route', text: p && p.route ? fmt.titleCase(p.route.name) : 'no route' })),
          h('span', { class: 'gl-offense__tag', dataset: { tone: isPrimary ? 'accent' : e.kind === 'hot' ? 'warn' : 'idle' }, text: tag }),
          w.button({ icon: 'chevronUp', variant: 'ghost', size: 'sm', title: `Move ${e.targetId} earlier`, dataset: { gl: `offense-read-${i}-up` }, disabled: i === 0, onClick: () => act((d) => moveRead(d, i, i - 1)) }).el,
          w.button({ icon: 'chevronDown', variant: 'ghost', size: 'sm', title: `Move ${e.targetId} later`, dataset: { gl: `offense-read-${i}-down` }, disabled: i === prog.length - 1, onClick: () => act((d) => moveRead(d, i, i + 1)) }).el,
          w.button({ icon: 'close', variant: 'ghost', size: 'sm', title: `Take ${e.targetId} out of the read order`, dataset: { gl: `offense-read-${i}-remove` }, onClick: () => act((d) => removeRead(d, i)) }).el),
        h('div', { class: 'gl-offense__grid' },
          selectOf({ label: 'Type', gl: `offense-read-${i}-kind`, options: READ_KIND_OPTIONS, value: e.kind, title: docOf(READ_KIND_OPTIONS, e.kind), onChange: (v) => act((d) => setReadKind(d, i, v)) }).el,
          numStep({ label: 'Not before', unit: 's', gl: `offense-read-${i}-min`, min: 0, max: READ_MIN_TIME_MAX, step: 0.1, get: () => { const x = playNow().offense.qb.progression[i]; return x && x.minTime ? x.minTime : 0; },
            onChange: (v) => act((d) => setReadMinTime(d, i, v), { coalesce: `offense-read-${i}-min` }) }),
          keyed ? selectOf({ label: 'Key defender', gl: `offense-read-${i}-key`, value: typeof e.keyDefender === 'string' ? e.keyDefender : 'none',
            options: [{ value: 'none', label: 'None' }, { value: 'auto', label: 'Auto (nearest to the route)' }].concat(defenders), onChange: (v) => act((d) => setReadKey(d, i, v)) }).el : null));
      rowEls.push(row);
      list.appendChild(row);
    });
    readsBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Read order' }),
      prog.length ? list : note('Nobody is in the read order: the quarterback has nowhere to go with the ball.', 'gl-offense__hint'),
      note(`Drag the handle (or use the arrows) to change the order. Primary is his first real read. "Not before" keeps him from giving up on a read until that long after the snap.${keyed ? '' : ' Key defenders appear when he reads High-low or Defender key.'}`),
      details('kinds', 'What the read types mean', 'offense-read-help', h('ul', { class: 'gl-offense__rules' }, READ_KIND_OPTIONS.map((k) => h('li', { text: `${k.label}: ${k.doc}` }))))));
    const unread = unreadReceivers(play);
    if (unread.length) {
      const addRow = h('div', { class: 'gl-offense__btns' });
      unread.forEach((id) => addRow.appendChild(w.button({ label: `Add ${id}`, icon: 'plus', size: 'sm', dataset: { gl: `offense-read-add-${id}` }, onClick: () => act((d) => addRead(d, id)) }).el));
      readsBody.appendChild(h('div', { class: 'gl-offense__block' }, h('div', { class: 'gl-offense__block-title', text: 'Running a route but not read' }), addRow));
    }
  }

  [['rules', secLegal], ['route', secRoute], ['concept', secConcept], ['motion', secMotion], ['protection', secProt], ['qb', secQb]].forEach((x) => {
    x[1].el.dataset.gl = `offense-section-${x[0]}`;
    const head = x[1].el.querySelector('.gl-section__head');
    if (head) head.dataset.gl = `offense-section-${x[0]}-toggle`;
  });
  root.append(pickWrap, secLegal.el, secRoute.el, secConcept.el, secMotion.el, secProt.el, secQb.el);

  // ---- repaint ----------------------------------------------------------------------------------------------------------
  function paint(state) {
    const play = state.play;
    const selRaw = state.selection.playerId;
    const selP = selRaw ? offPlayer(play, selRaw) : null;
    const sel = selP && isSkill(selP) ? selRaw : null;
    const point = sel ? state.selection.routePointIndex : -1;
    if (play === lastPlay && sel === lastSel && point === lastPoint) return;
    if (drag) return; // never rebuild under a finger that is dragging a read
    const playChanged = play !== lastPlay;
    const active = document.activeElement && root.contains(document.activeElement) ? document.activeElement.dataset.gl : null;
    lastPlay = play;
    lastSel = sel;
    lastPoint = point;
    renderPicker(play, sel);
    renderRoute(play, sel, point);
    renderMotion(play, sel);
    if (playChanged) {
      renderLegality(play);
      renderConcept(play);
      renderProtection(play);
      renderReads(play);
    }
    if (active && (!document.activeElement || !root.contains(document.activeElement))) {
      const again = root.querySelector(`[data-gl="${active}"]`);
      if (again && !again.disabled) again.focus({ preventScroll: true });
    }
  }

  function sync() {
    paint(ctx.getState());
  }

  sync();
  return { update: paint };
}
