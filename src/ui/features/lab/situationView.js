// GRIDIRON LAB - Coaching Lab, "Situation" view: the game state handed to the engine before the snap.
// Every control writes a play.situation field the engine reads (src/analysis/labSituation.js lists who reads what;
// tests/ui-lab/situation.test.js proves it). Fields the engine only stores are shown as text, without a control.

import { mutateSituation } from '../../store.js';
import {
  SITUATION_FIELDS, SITUATION_PRESETS, DEFENSE_SITUATION_NOTE, WIND_MAX_MPH, YARD_MIN, YARD_MAX,
  situationField, yardsFromOwnGoal, losXFromYards, yardLineText, yardsToGoalFrom, maxDistanceAt, hashOf, hashY,
  ydsToMph, clockText, scoreText, windText, downText, lateGameEffects, presetActive, windPatch, rainPatch,
} from '../../../analysis/labSituation.js';

const HASH_NAMES = { L: 'left hash', M: 'middle of the field', R: 'right hash', custom: 'between the hashes' };
const QUARTERS = [{ value: 1, label: '1st' }, { value: 2, label: '2nd' }, { value: 3, label: '3rd' }, { value: 4, label: '4th' }, { value: 5, label: 'OT' }];

function usedBy(key) {
  const f = situationField(key);
  return f ? f.usedBy : '';
}

/** createSituationView(ctx, editor) -> { el, update(state, force) } */
export function createSituationView(ctx, editor) {
  const { h, w } = ctx;
  const sitOf = () => ctx.getState().play.situation;
  const patchNow = (key, patch) => editor.once(`sit:${key}`, (d) => { mutateSituation(d, patch); });
  const patchDrag = (key, patch) => editor.change(`sit:${key}`, (d) => { mutateSituation(d, patch); });
  const hint = (key) => h('p', { class: 'gl-lab__plain', text: usedBy(key) });
  const tag = (control, gl) => {
    control.el.dataset.gl = gl;
    return control;
  };

  const headline = h('p', { class: 'gl-lab__headline', dataset: { gl: 'lab-sit-summary' } });

  // ---- presets
  const presets = SITUATION_PRESETS.map((p) => ({
    def: p,
    chip: w.chip({ label: p.label, title: p.hint, dataset: { gl: `lab-preset-${p.id}` }, onChange: () => patchNow(`preset:${p.id}`, { ...p.patch }) }),
  }));

  // ---- down and distance
  const down = tag(w.segmented({
    label: 'Down',
    options: [1, 2, 3, 4].map((n) => ({ value: n, label: ['1st', '2nd', '3rd', '4th'][n - 1], dataset: { gl: `lab-sit-down-${n}` } })),
    onChange: (v) => patchNow('down', { down: v }),
  }), 'lab-sit-down');
  const distance = tag(w.stepper({
    label: 'Yards to go', min: 1, max: 99, step: 1,
    format: (v) => (v >= maxDistanceAt(sitOf().losX) ? `${v} (goal)` : String(v)),
    onChange: (v) => patchNow('distance', { distance: Math.min(v, maxDistanceAt(sitOf().losX)) }),
  }), 'lab-sit-distance');

  // ---- field position
  const yard = w.slider({
    label: 'Ball on (yards from own goal line)', min: YARD_MIN, max: YARD_MAX, step: 1, unit: 'yd', dataset: { gl: 'lab-sit-yard' },
    onInput: (v) => patchDrag('losX', { losX: losXFromYards(v) }),
    onChange: () => editor.commit(),
  });
  const yardRead = h('p', { class: 'gl-lab__readout', dataset: { gl: 'lab-sit-yard-text' } });
  const hash = tag(w.segmented({
    label: 'Hash',
    options: [{ value: 'L', label: 'Left hash', dataset: { gl: 'lab-sit-hash-L' } }, { value: 'M', label: 'Middle', dataset: { gl: 'lab-sit-hash-M' } }, { value: 'R', label: 'Right hash', dataset: { gl: 'lab-sit-hash-R' } }],
    onChange: (v) => patchNow('ballY', { ballY: hashY(v) }),
  }), 'lab-sit-hash');

  // ---- game state
  const quarter = tag(w.segmented({
    label: 'Quarter',
    options: QUARTERS.map((q) => ({ value: q.value, label: q.label, dataset: { gl: `lab-sit-quarter-${q.value}` } })),
    onChange: (v) => patchNow('quarter', { quarter: v }),
  }), 'lab-sit-quarter');
  const clock = w.slider({
    label: 'Time left in the quarter (seconds)', min: 0, max: 900, step: 5, unit: 's', dataset: { gl: 'lab-sit-clock' },
    onInput: (v) => patchDrag('clockSec', { clockSec: v }),
    onChange: () => editor.commit(),
  });
  const clockRead = h('p', { class: 'gl-lab__readout', dataset: { gl: 'lab-sit-clock-text' } });
  const score = tag(w.stepper({
    label: 'Score (offense minus defense)', min: -35, max: 35, step: 1,
    format: (v) => (v > 0 ? `+${v}` : String(v)),
    onChange: (v) => patchNow('scoreDiff', { scoreDiff: v }),
  }), 'lab-sit-score');
  const scoreRead = h('p', { class: 'gl-lab__readout', dataset: { gl: 'lab-sit-score-text' } });
  const aggr = w.slider({
    label: 'Offensive aggressiveness', min: 0, max: 100, step: 5, unit: '%', dataset: { gl: 'lab-sit-off-aggr' },
    onInput: (v) => patchDrag('offAggression', { offAggression: v / 100 }),
    onChange: () => editor.commit(),
  });
  const fatigue = w.slider({
    label: 'Starting fatigue (all players)', min: 0, max: 100, step: 5, unit: '%', dataset: { gl: 'lab-sit-fatigue' },
    onInput: (v) => patchDrag('fatigue', { fatigue: v / 100 }),
    onChange: () => editor.commit(),
  });
  const effects = h('ul', { class: 'gl-lab__effects', dataset: { gl: 'lab-sit-effects' } });

  // ---- weather
  const windX = w.slider({
    label: 'Wind along the field (+ tailwind, - headwind)', min: -WIND_MAX_MPH, max: WIND_MAX_MPH, step: 1, unit: 'mph', dataset: { gl: 'lab-sit-wind-x' },
    onInput: (v) => patchDrag('windX', windPatch(sitOf(), v, null)),
    onChange: () => editor.commit(),
  });
  const windY = w.slider({
    label: 'Crosswind (+ toward the offense\'s left, - right)', min: -WIND_MAX_MPH, max: WIND_MAX_MPH, step: 1, unit: 'mph', dataset: { gl: 'lab-sit-wind-y' },
    onInput: (v) => patchDrag('windY', windPatch(sitOf(), null, v)),
    onChange: () => editor.commit(),
  });
  const rain = w.slider({
    label: 'Rain', min: 0, max: 100, step: 5, unit: '%', dataset: { gl: 'lab-sit-rain' },
    onInput: (v) => patchDrag('rain', rainPatch(sitOf(), v / 100)),
    onChange: () => editor.commit(),
  });
  const windRead = h('p', { class: 'gl-lab__readout', dataset: { gl: 'lab-sit-wind-text' } });
  const calm = w.button({
    label: 'Calm and dry', size: 'sm', variant: 'ghost', dataset: { gl: 'lab-sit-weather-reset' }, title: 'No wind, no rain',
    onClick: () => patchNow('weather-reset', { weather: { windX: 0, windY: 0, rain: 0 } }),
  });

  // ---- what reacts
  const simulated = SITUATION_FIELDS.filter((f) => f.simulated);
  const stored = SITUATION_FIELDS.filter((f) => !f.simulated);
  const storedValues = {};
  const reacts = h('dl', { class: 'gl-kv gl-lab__reacts' }, simulated.map((f) => [h('dt', { text: f.label }), h('dd', { text: f.usedBy })]));
  const notSim = h('dl', { class: 'gl-kv gl-lab__reacts', dataset: { gl: 'lab-sit-informational' } }, stored.map((f) => {
    storedValues[f.key] = h('b', { class: 'gl-lab__stored' });
    return [h('dt', null, f.label, ' ', storedValues[f.key]), h('dd', { text: f.usedBy })];
  }));

  const el = h('div', { class: 'gl-lab__situation' },
    headline,
    w.section({ title: 'Quick situations' },
      h('p', { class: 'gl-note', text: 'One tap sets the fields listed in each button\'s tooltip; everything else stays as it is.' }),
      h('div', { class: 'gl-lab__presets', attrs: { role: 'group', 'aria-label': 'Situation presets' } }, presets.map((p) => p.chip.el))).el,
    w.section({ title: 'Down and distance' },
      w.field('Down', down.el), hint('down'),
      distance.el, hint('distance')).el,
    w.section({ title: 'Field position' },
      yard.el, yardRead, hint('losX'),
      w.field('Hash', hash.el), hint('ballY')).el,
    w.section({ title: 'Clock, score and tempo' },
      w.field('Quarter', quarter.el),
      clock.el, clockRead,
      score.el, scoreRead,
      h('p', { class: 'gl-lab__plain', text: `${usedBy('quarter')} ${usedBy('clockSec')}` }),
      aggr.el, hint('offAggression'),
      fatigue.el, hint('fatigue'),
      h('p', { class: 'gl-field__label', text: 'In effect right now' }), effects).el,
    w.section({ title: 'Weather' },
      windX.el, windY.el, windRead, hint('windX'),
      rain.el, hint('rain'),
      h('div', { class: 'gl-panel__bar' }, calm.el)).el,
    w.section({ title: 'What the simulation reacts to', open: false },
      h('p', { class: 'gl-note', text: DEFENSE_SITUATION_NOTE }),
      reacts,
      h('p', { class: 'gl-field__label', text: 'Stored with the play, not simulated (no control offered)' }),
      notSim).el);

  let last;
  function update(state, force) {
    const s = state.play.situation;
    if (!force && s === last) return;
    last = s;
    const yards = yardsFromOwnGoal(s.losX);
    const hk = hashOf(s.ballY);
    w.setText(headline, `${downText(s)} at ${yardLineText(yards)}, ${HASH_NAMES[hk]} \u00b7 ${QUARTERS[Math.min(4, Math.max(0, s.quarter - 1))].label} ${clockText(s.clockSec)}, ${scoreText(s.scoreDiff).toLowerCase()} \u00b7 ${windText(s.weather).toLowerCase()}`);
    for (let i = 0; i < presets.length; i++) presets[i].chip.set(presetActive(s, presets[i].def));
    down.set(s.down);
    distance.set(Math.max(1, Math.round(s.distance)));
    yard.set(yards);
    w.setText(yardRead, `${yardLineText(yards)} \u00b7 ${Math.round(yardsToGoalFrom(s.losX))} yd to the goal line${yardsToGoalFrom(s.losX) <= 20 ? ' (red zone)' : ''}`);
    hash.set(hk);
    quarter.set(s.quarter);
    clock.set(s.clockSec);
    w.setText(clockRead, `${clockText(s.clockSec)} left`);
    score.set(Math.round(s.scoreDiff));
    w.setText(scoreRead, scoreText(s.scoreDiff));
    aggr.set(Math.round(s.offAggression * 100));
    fatigue.set(Math.round(s.fatigue * 100));
    windX.set(Math.round(ydsToMph(s.weather.windX)));
    windY.set(Math.round(ydsToMph(s.weather.windY)));
    rain.set(Math.round(s.weather.rain * 100));
    w.setText(windRead, `${windText(s.weather)}${s.weather.rain > 0 ? `, rain ${Math.round(s.weather.rain * 100)}%` : ''}`);
    const fx = lateGameEffects(s);
    w.clear(effects);
    if (fx.length === 0) effects.appendChild(h('li', { class: 'is-none', text: 'No special rule: a normal down with no clock or score pressure.' }));
    for (let i = 0; i < fx.length; i++) effects.appendChild(h('li', { text: fx[i] }));
    if (storedValues.defAggression) w.setText(storedValues.defAggression, `(${Math.round(s.defAggression * 100)}%)`);
    if (storedValues.timeoutsOff) w.setText(storedValues.timeoutsOff, `(${s.timeoutsOff})`);
    if (storedValues.timeoutsDef) w.setText(storedValues.timeoutsDef, `(${s.timeoutsDef})`);
  }

  return { el, update };
}
