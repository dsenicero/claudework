// GRIDIRON LAB - Coaching Lab, "Engine sliders" view: every parameter of src/core/params.js as a slider.
// A slider writes play.params[key] (src/analysis/labParams.js setParam); the engine resolves play.params into
// world.P when it builds the world. tests/ui-lab/params.test.js proves every one of them changes recordings.

import { labParamGroups, paramValue, changedParamKeys, setParam, resetParams, paramFraction, paramActivity, formatParamValue } from '../../../analysis/labParams.js';
import { windText } from '../../../analysis/labSituation.js';

function unitSuffix(unit) {
  if (!unit || unit === 'exp' || unit === '0-1') return '';
  return unit === '\u00d7' || unit === '\u00b0' ? unit : ` ${unit}`;
}

function sliderUnit(unit) {
  return unit === 'exp' || unit === '0-1' ? '' : unit;
}

function createParamRow(ctx, editor, p) {
  const { h, w } = ctx;
  const slider = w.slider({
    label: p.label, min: p.min, max: p.max, step: p.step, value: p.default, unit: sliderUnit(p.unit),
    dataset: { gl: `lab-param-${p.key}` },
    onInput: (v) => editor.change(`param:${p.key}`, (d) => { setParam(d, p.key, v); }, { applyDefense: false }),
    onChange: () => editor.commit(),
  });
  const range = slider.el.querySelector('input[type="range"]');
  const label = slider.el.querySelector('.gl-field__label');
  if (label) label.title = `Engine note: ${p.doc}`;
  // Default marker: a tick on the track at the engine default.
  const track = h('span', { class: 'gl-lab__track' });
  const mark = h('span', { class: 'gl-lab__default', title: `Default ${formatParamValue(p.key, p.default)}${unitSuffix(p.unit)}`, attrs: { 'aria-hidden': 'true' } });
  mark.style.setProperty('--gl-lab-at', String(paramFraction(p.key, p.default)));
  range.parentNode.insertBefore(track, range);
  track.append(range, mark);
  const reset = w.button({
    label: 'Reset', size: 'sm', variant: 'ghost', dataset: { gl: `lab-param-reset-${p.key}` },
    title: `Put ${p.label} back to its default (${formatParamValue(p.key, p.default)})`,
    onClick: () => editor.once(`param-reset:${p.key}`, (d) => { resetParams(d, [p.key]); }, { applyDefense: false }),
  });
  const now = h('span', { class: 'gl-lab__now' });
  const head = h('div', { class: 'gl-lab__phead' }, label, now, reset.el);
  slider.el.insertBefore(head, slider.el.firstChild);
  const plain = h('p', { class: 'gl-lab__plain', text: p.plain });
  const range2 = h('p', { class: 'gl-lab__range', text: `Default ${formatParamValue(p.key, p.default)}${unitSuffix(p.unit)} \u00b7 range ${formatParamValue(p.key, p.min)} to ${formatParamValue(p.key, p.max)}` });
  const inactive = h('p', { class: 'gl-lab__inactive', hidden: true, dataset: { gl: `lab-param-inactive-${p.key}` } });
  const el = h('div', { class: 'gl-lab__param', dataset: { gl: `lab-param-row-${p.key}`, key: p.key } }, slider.el, plain, range2, inactive);
  let shown;
  let shownActive = null;
  return {
    el,
    key: p.key,
    text: `${p.label} ${p.plain} ${p.key}`.toLowerCase(),
    changed: false,
    update(play) {
      const v = paramValue(play, p.key);
      if (v !== shown) {
        shown = v;
        slider.set(v);
        range.style.setProperty('--gl-fill', `${(paramFraction(p.key, v) * 100).toFixed(2)}%`);
        this.changed = v !== p.default;
        el.classList.toggle('is-changed', this.changed);
        reset.setDisabled(!this.changed);
        w.setText(now, this.changed ? `${formatParamValue(p.key, v)}${unitSuffix(p.unit)} (default ${formatParamValue(p.key, p.default)})` : 'default');
      }
      if (p.needs) {
        const a = paramActivity(play, p.key);
        const k = a.active ? '' : a.reason;
        if (k !== shownActive) {
          shownActive = k;
          inactive.hidden = a.active;
          w.setText(inactive, a.reason);
        }
      }
    },
  };
}

/** createParamsView(ctx, editor, { openSituation() }) -> { el, update(state, force) } */
export function createParamsView(ctx, editor, nav) {
  const { h, w } = ctx;
  const groups = labParamGroups();
  let query = '';
  let changedOnly = false;
  let lastParams;
  let lastWeather;
  let lastFilter = null;

  const search = w.textInput({
    label: 'Find a slider', placeholder: 'e.g. reaction, wind, catch', compact: true,
    onChange: (text) => {
      query = String(text || '').trim().toLowerCase();
      applyFilter(true);
    },
  });
  search.input.dataset.gl = 'lab-param-search';
  search.input.addEventListener('input', () => {
    query = search.input.value.trim().toLowerCase();
    applyFilter(true);
  });
  const onlyChanged = w.chip({
    label: 'Changed only', pressed: false, dataset: { gl: 'lab-param-changed-only' },
    onChange: (v) => {
      changedOnly = v;
      onlyChanged.set(v);
      applyFilter(true);
    },
  });
  const resetAll = w.button({
    label: 'Reset all', size: 'sm', variant: 'danger', dataset: { gl: 'lab-param-reset-all' },
    title: 'Put every engine slider back to its default',
    onClick: () => editor.once('param-reset-all', (d) => { resetParams(d); }, { applyDefense: false }),
  });
  const summary = h('p', { class: 'gl-note', dataset: { gl: 'lab-param-summary' } });
  const none = w.emptyState('No slider matches', 'Clear the search box or switch off "Changed only".');
  none.hidden = true;
  const el = h('div', { class: 'gl-lab__params' },
    h('div', { class: 'gl-lab__tools' }, search.el, h('div', { class: 'gl-lab__toolrow' }, onlyChanged.el, resetAll.el)),
    summary);

  const built = groups.map((g) => {
    const rows = g.params.map((p) => createParamRow(ctx, editor, p));
    const groupReset = w.button({
      label: 'Reset group', size: 'sm', variant: 'ghost', dataset: { gl: `lab-group-reset-${g.id}` },
      title: `Put every ${g.title} slider back to its default`,
      onClick: () => editor.once(`param-reset-group:${g.id}`, (d) => { resetParams(d, g.params.map((p) => p.key)); }, { applyDefense: false }),
    });
    const extra = g.id === 'environment'
      ? h('div', { class: 'gl-lab__envrow' },
        h('span', { class: 'gl-note', dataset: { gl: 'lab-env-wind' } }),
        w.button({ label: 'Set wind and fatigue', size: 'sm', dataset: { gl: 'lab-open-situation' }, title: 'Open the Situation view', onClick: () => nav.openSituation() }).el)
      : null;
    const section = w.section({ title: g.title, open: true },
      h('div', { class: 'gl-lab__ghead' }, h('p', { class: 'gl-note', text: g.blurb }), groupReset.el),
      extra,
      rows.map((r) => r.el));
    section.el.dataset.gl = `lab-group-${g.id}`;
    el.appendChild(section.el);
    return { id: g.id, section, rows, groupReset, windNote: extra ? extra.firstChild : null };
  });
  el.appendChild(none);

  function applyFilter(force) {
    const key = `${query}|${changedOnly}`;
    if (!force && key === lastFilter) return;
    lastFilter = key;
    let any = false;
    for (let g = 0; g < built.length; g++) {
      let shown = 0;
      for (let r = 0; r < built[g].rows.length; r++) {
        const row = built[g].rows[r];
        const ok = (!query || row.text.indexOf(query) >= 0) && (!changedOnly || row.changed);
        row.el.hidden = !ok;
        if (ok) shown++;
      }
      built[g].section.el.hidden = shown === 0;
      if (shown > 0) any = true;
    }
    none.hidden = any;
  }

  function update(state, force) {
    const play = state.play;
    const weather = play.situation.weather;
    if (!force && play.params === lastParams && weather === lastWeather) return;
    lastParams = play.params;
    lastWeather = weather;
    let total = 0;
    for (let g = 0; g < built.length; g++) {
      let n = 0;
      for (let r = 0; r < built[g].rows.length; r++) {
        built[g].rows[r].update(play);
        if (built[g].rows[r].changed) n++;
      }
      total += n;
      built[g].section.setBadge(n > 0 ? `${n} changed` : '');
      built[g].groupReset.setDisabled(n === 0);
      if (built[g].windNote) w.setText(built[g].windNote, `Wind now: ${windText(weather)}. Starting fatigue: ${Math.round((play.situation.fatigue || 0) * 100)}%.`);
    }
    const changed = changedParamKeys(play).length;
    resetAll.setDisabled(changed === 0);
    w.setText(summary, total === 0
      ? 'All engine sliders are at their defaults. Each one changes how the simulation itself behaves for every player - they are saved with the play.'
      : `${total} slider${total === 1 ? '' : 's'} changed from the engine defaults. They are saved with the play and apply to every seed and batch.`);
    applyFilter(changedOnly);
  }

  return { el, update };
}
