// GRIDIRON LAB - film study: plain-English diagnostics. Each line is a button: it jumps the replay to its moment,
// selects the first player involved and rings all of them on the field.

import { DIAGNOSTIC_CATEGORIES, filterDiagnostics, diagnosticLabel } from '../../../analysis/diagnostics.js';
import { jumpTo, clearFocus } from './jump.js';
import { currentIndex, focusOf } from './model.js';

export function createDiagnosticsView(ctx) {
  const { h, w, fmt } = ctx;
  let side = 'all';
  let category = 'all';
  let builtFor = null;
  let builtKey = null;
  let shown = [];
  let rows = [];
  let current = -2;
  let model = null;

  const el = h('div', { class: 'gl-film__view gl-film__diag' });
  const headline = h('p', { class: 'gl-film__headline' });
  const offSum = h('p', { class: 'gl-film__sum', dataset: { side: 'offense' } });
  const defSum = h('p', { class: 'gl-film__sum', dataset: { side: 'defense' } });
  const sideSeg = w.segmented({
    label: 'Whose play to explain',
    options: [
      { value: 'all', label: 'Both sides', dataset: { gl: 'film-diag-side-all' } },
      { value: 'offense', label: 'Offense', dataset: { gl: 'film-diag-side-offense' } },
      { value: 'defense', label: 'Defense', dataset: { gl: 'film-diag-side-defense' } },
    ],
    value: side,
    onChange: (v) => {
      side = v;
      sideSeg.set(v);
      render();
    },
  });
  const catSel = w.select({
    title: 'Topic', compact: true, dataset: { gl: 'film-diag-category' },
    options: [{ value: 'all', label: 'All topics' }].concat(DIAGNOSTIC_CATEGORIES.map((c) => ({ value: c.id, label: c.label }))),
    value: category,
    onChange: (v) => {
      category = v;
      render();
    },
  });
  const clearBtn = w.button({
    label: 'Clear highlight', size: 'sm', variant: 'ghost', dataset: { gl: 'film-focus-clear' }, title: 'Remove the rings around the highlighted players',
    onClick: () => clearFocus(ctx),
  });
  const count = h('span', { class: 'gl-film__count' });
  const list = h('ol', { class: 'gl-film__items', dataset: { gl: 'film-diag-list' }, attrs: { 'aria-label': 'Diagnostics in time order' } });
  const none = h('p', { class: 'gl-film__note', text: 'Nothing matches this filter.' });
  el.appendChild(headline);
  el.appendChild(offSum);
  el.appendChild(defSum);
  el.appendChild(h('div', { class: 'gl-film__bar gl-film__bar--sticky' }, sideSeg.el, catSel.el, clearBtn.el, count));
  el.appendChild(list);
  el.appendChild(none);

  function build() {
    const d = model.diagnostics;
    w.setText(headline, d.headline);
    w.setText(offSum, d.offenseSummary);
    w.setText(defSum, d.defenseSummary);
    shown = filterDiagnostics(d.items, { side, category });
    w.clear(list);
    rows = shown.map((it) => {
      const btn = h('button', { class: 'gl-film__item', type: 'button', dataset: { gl: `film-diag-${it.id}`, tick: it.tick, side: it.side, tone: it.tone, category: it.category } },
        h('span', { class: 'gl-film__item-head' },
          h('span', { class: 'gl-film__t is-static', text: fmt.time(it.t) }),
          h('span', { class: 'gl-film__tag', dataset: { tone: it.tone === 'neutral' ? '' : it.side === 'offense' ? (it.tone === 'good' ? 'good' : 'bad') : (it.tone === 'good' ? 'def' : 'warn') }, text: diagnosticLabel(it) }),
          h('b', { class: 'gl-film__item-title', text: it.title })),
        h('span', { class: 'gl-film__item-text', text: it.text }),
        it.players.length ? h('span', { class: 'gl-film__dim', text: `Players: ${it.players.join(', ')}` }) : null);
      btn.title = `Jump the replay to ${fmt.time(it.t)} and highlight ${it.players.join(', ') || 'the moment'}`;
      btn.addEventListener('click', () => jumpTo(ctx, it.tick, { players: it.players, label: it.title }));
      list.appendChild(h('li', null, btn));
      return btn;
    });
    none.hidden = shown.length > 0;
    w.setText(count, `${shown.length} of ${d.items.length} finding${d.items.length === 1 ? '' : 's'}`);
    current = -2;
  }

  function render() {
    if (!model || !model.diagnostics) return;
    const key = `${side}|${category}`;
    if (builtFor !== model.diagnostics || builtKey !== key) {
      builtFor = model.diagnostics;
      builtKey = key;
      build();
    }
  }

  return {
    el,
    update(nextModel, cursor, selectedId, state) {
      model = nextModel;
      render();
      clearBtn.setDisabled(!focusOf(state));
      const idx = state.mode === 'replay' ? currentIndex(shown, state.replay.tick) : -1;
      if (idx === current) return;
      if (current >= 0 && rows[current]) rows[current].classList.remove('is-current');
      current = idx;
      if (idx >= 0 && rows[idx]) rows[idx].classList.add('is-current');
    },
    destroy() {},
  };
}
