// GRIDIRON LAB - Player attributes panel: Edit (one player), Roster (all 22, sort, multi-edit) and Match-up (two
// players side by side). Every control either edits the PlayConfig through actions.updatePlay (so undo / redo work
// and the last simulation is marked stale) or is a view setting of this panel. All logic lives in edits.js.

import { ATTR_DEFS, BODY_LIMITS, getArchetype, makeAttrs, makeBody } from '../../../core/attributes.js';
import { storageGet, storageSet } from '../../storage.js';
import {
  BODY_KEYS, BODY_LABELS, BODY_STEPS, BODY_UNITS, GROUPS, PROFILE_STORAGE_KEY, ROSTER_COLUMNS, TIERS,
  allPlayers, applyArchetype, applyProfile, applyTier, archetypeOptions, attrDef, attrSections, defaultArchetypeOf,
  defaultOpponent, derivedFor, effects, familyOf, findInPlay, formulaHint, groupIds, isModified, makeProfile, matchup,
  matchupHeadline, metric, removeProfile, resetPlayer, resetPlayers, rosterRows, sanitizeProfiles, setAttr, setAttrMany,
  setBody, shiftAttr, sortRows, summaryStats, tierOf, upsertProfile,
} from './edits.js';

const VIEWS = [
  { value: 'edit', label: 'Edit', dataset: { gl: 'players-tab-edit' } },
  { value: 'roster', label: 'All ratings', dataset: { gl: 'players-tab-roster' } },
  { value: 'compare', label: 'Match-up', dataset: { gl: 'players-tab-compare' } },
];

function feetInches(inches) {
  const ft = Math.floor(inches / 12);
  const rest = Math.round((inches - ft * 12) * 10) / 10;
  return `${ft}'${rest}"`;
}

export function mountPlayersPanel(el, ctx) {
  const { h, w, actions, dispatch, getState } = ctx;
  const local = {
    view: 'edit',
    showAll: false,
    rosterSide: 'ALL',
    sortKey: 'order',
    sortDir: 'asc',
    checked: {},
    compareB: 'auto',
    multiAttr: 'spd',
    multiMode: 'set',
    multiValue: 85,
    profiles: sanitizeProfiles(storageGet(PROFILE_STORAGE_KEY, [])),
  };
  let version = 0; // bumped by every local (view) change so update() knows to repaint
  let drawn = { play: null, sel: undefined, version: -1 };

  const edit = (mutator, opts) => dispatch(actions.updatePlay(mutator, { applyDefense: false, ...(opts || {}) }));
  const touch = () => {
    version++;
    update(getState());
  };

  // ---------------------------------------------------------------------------------------------------------
  // Shell
  // ---------------------------------------------------------------------------------------------------------
  const viewSeg = w.segmented({
    label: 'Player tools', options: VIEWS, value: local.view,
    onChange: (v) => {
      local.view = v;
      touch();
    },
  });
  const editView = h('div', { class: 'gl-players__view', dataset: { gl: 'players-view-edit' } });
  const rosterView = h('div', { class: 'gl-players__view', dataset: { gl: 'players-view-roster' } });
  const compareView = h('div', { class: 'gl-players__view', dataset: { gl: 'players-view-compare' } });
  const root = h('div', { class: 'gl-players' }, h('div', { class: 'gl-panel__bar gl-players__bar' }, viewSeg.el), editView, rosterView, compareView);
  el.appendChild(root);

  function playerOptions(play, withAuto) {
    const list = allPlayers(play);
    const out = withAuto ? [{ value: 'auto', label: 'Auto: his direct opponent' }] : [];
    for (let i = 0; i < list.length; i++) {
      const p = list[i].player;
      out.push({ value: p.id, label: `${p.label || p.id} \u00b7 ${p.name || p.id}`, group: list[i].team === 'O' ? 'Offense' : 'Defense' });
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Edit view
  // ---------------------------------------------------------------------------------------------------------
  const pick = w.select({
    label: 'Player', options: [], dataset: { gl: 'players-pick' },
    onChange: (id) => dispatch(actions.select(id)),
  });
  const editEmpty = w.emptyState('No player selected', 'Pick a player above, tap one on the field, or tap a row in the All ratings view.');
  const editBody = h('div', { class: 'gl-players__body' });
  const nameEl = h('div', { class: 'gl-players__name' });
  const subEl = h('div', { class: 'gl-players__sub' });
  const chipEl = h('span', { class: 'gl-players__chip' });
  const modEl = h('span', { class: 'gl-players__flag', dataset: { gl: 'players-modified' } });
  const archSel = w.select({
    label: 'Archetype preset', options: [], dataset: { gl: 'players-archetype' },
    onChange: (id) => {
      const sel = getState().selection.playerId;
      if (sel) edit((d) => { applyArchetype(d, sel, id); });
    },
  });
  const archDoc = h('div', { class: 'gl-field__hint', dataset: { gl: 'players-archetype-doc' } });
  const tierBtns = TIERS.map((t) => w.button({
    label: t.label, size: 'sm', title: t.doc, dataset: { gl: `players-tier-${t.id}` }, pressed: false,
    onClick: () => {
      const sel = getState().selection.playerId;
      if (sel) edit((d) => { applyTier(d, [sel], t.id); });
    },
  }));
  const tierHint = h('div', { class: 'gl-field__hint', dataset: { gl: 'players-tier-hint' } });
  const resetBtn = w.button({
    label: 'Reset to default', icon: 'restart', size: 'sm', dataset: { gl: 'players-reset' },
    title: 'Restore the archetype, ratings and body this roster spot ships with',
    onClick: () => {
      const sel = getState().selection.playerId;
      if (sel) edit((d) => { resetPlayer(d, sel); });
    },
  });
  const compareBtn = w.button({
    label: 'Match-up card', icon: 'swap', size: 'sm', dataset: { gl: 'players-open-compare' },
    onClick: () => {
      local.view = 'compare';
      local.compareB = 'auto';
      touch();
    },
  });
  const derivedGrid = h('dl', { class: 'gl-players__derived', dataset: { gl: 'players-derived' } });
  const derivedNote = h('div', { class: 'gl-field__hint' });
  const slidersHost = h('div', { class: 'gl-players__sliders' });
  const showAll = w.toggle({
    label: 'Show off-position ratings', value: local.showAll, dataset: { gl: 'players-show-all' },
    title: 'Every rating is live in the engine; these are the ones his position rarely uses',
    onChange: (v) => {
      local.showAll = v;
      touch();
    },
  });
  const profileName = w.textInput({ label: 'Save current ratings as', placeholder: 'Profile name', dataset: { gl: 'players-profile-name' } });
  const profileSave = w.button({
    label: 'Save profile', size: 'sm', dataset: { gl: 'players-profile-save' },
    onClick: () => {
      const hit = findInPlay(getState().play, getState().selection.playerId);
      if (!hit) return;
      const profile = makeProfile(hit.player, profileName.input.value);
      local.profiles = upsertProfile(local.profiles, profile);
      const r = storageSet(PROFILE_STORAGE_KEY, local.profiles);
      ctx.toast(r.persisted ? `Saved profile "${profile.name}".` : `Saved "${profile.name}" for this session only (browser storage is unavailable).`, { kind: r.persisted ? 'good' : 'info' });
      profileName.input.value = '';
      touch();
    },
  });
  const profileList = h('div', { class: 'gl-players__profiles', dataset: { gl: 'players-profiles' } });
  const profileSec = w.section({ title: 'Saved profiles', open: false }, profileList, h('div', { class: 'gl-players__row' }, profileName.el, profileSave.el));
  editBody.append(
    h('div', { class: 'gl-players__head' }, chipEl, h('div', { class: 'gl-players__who' }, nameEl, subEl), modEl),
    h('div', { class: 'gl-players__block' },
      archSel.el, archDoc,
      h('div', { class: 'gl-players__tiers', attrs: { role: 'group', 'aria-label': 'Overall tier' } },
        h('span', { class: 'gl-field__label', text: 'Tier' }), tierBtns.map((b) => b.el)),
      tierHint,
      h('div', { class: 'gl-players__row' }, resetBtn.el, compareBtn.el)),
    w.section({ title: 'What the engine derives' }, derivedGrid, derivedNote).el,
    slidersHost,
    h('div', { class: 'gl-players__block' }, showAll.el),
    profileSec.el,
  );
  editView.append(h('div', { class: 'gl-players__block' }, pick.el), editEmpty, editBody);

  let sliderKey = '';
  let sliders = []; // { key, kind: 'attr' | 'body', ctl, fx, range }
  let sectionOpen = { athletic: true, technique: true, mental: true, body: false };

  function attrSlider(playerId, key) {
    const def = attrDef(key);
    const coalesce = `players:${playerId}:${key}`;
    const ctl = w.slider({
      label: def.label, min: 0, max: 99, step: 1, value: 50, dataset: { gl: `players-attr-${key}` },
      onInput: (v) => edit((d) => { setAttr(d, playerId, key, v); }, { coalesce }),
      onChange: (v) => {
        edit((d) => { setAttr(d, playerId, key, v); }, { coalesce });
        dispatch(actions.endGesture());
      },
    });
    const fx = h('div', { class: 'gl-players__fx', dataset: { gl: `players-effect-${key}` } });
    ctl.el.classList.add('gl-players__slider');
    ctl.el.title = formulaHint(key);
    ctl.el.appendChild(fx);
    return { key, kind: 'attr', ctl, fx, range: ctl.el.querySelector('input[type="range"]') };
  }

  function bodySlider(playerId, key) {
    const lim = BODY_LIMITS[key];
    const coalesce = `players:${playerId}:${key}`;
    const ctl = w.slider({
      label: BODY_LABELS[key], min: lim.min, max: lim.max, step: BODY_STEPS[key], value: lim.min, unit: BODY_UNITS[key],
      dataset: { gl: `players-body-${key}` },
      onInput: (v) => edit((d) => { setBody(d, playerId, key, v); }, { coalesce }),
      onChange: (v) => {
        edit((d) => { setBody(d, playerId, key, v); }, { coalesce });
        dispatch(actions.endGesture());
      },
    });
    const fx = h('div', { class: 'gl-players__fx', dataset: { gl: `players-effect-${key}` } });
    ctl.el.classList.add('gl-players__slider');
    ctl.el.appendChild(fx);
    return { key, kind: 'body', ctl, fx, range: ctl.el.querySelector('input[type="range"]') };
  }

  function buildSliders(player) {
    w.clear(slidersHost);
    sliders = [];
    const sections = attrSections(player.pos, local.showAll);
    for (let s = 0; s < sections.length; s++) {
      const sec = sections[s];
      const kids = [];
      let count = 0;
      for (let g = 0; g < sec.groups.length; g++) {
        const grp = sec.groups[g];
        if (sec.id === 'technique') kids.push(h('div', { class: 'gl-players__group', text: grp.group }));
        for (let k = 0; k < grp.keys.length; k++) {
          const sl = attrSlider(player.id, grp.keys[k]);
          sliders.push(sl);
          kids.push(sl.ctl.el);
          count++;
        }
      }
      if (!count) continue;
      const id = sec.id;
      slidersHost.appendChild(w.section({ title: sec.title, badge: `${count} ratings`, open: sectionOpen[id], onToggle: (o) => { sectionOpen[id] = o; } }, kids).el);
    }
    const bodyKids = BODY_KEYS.map((k) => {
      const sl = bodySlider(player.id, k);
      sliders.push(sl);
      return sl.ctl.el;
    });
    slidersHost.appendChild(w.section({ title: 'Body', badge: 'height, weight, arms', open: sectionOpen.body, onToggle: (o) => { sectionOpen.body = o; } }, bodyKids).el);
  }

  function fxNodes(list, defaultText) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (i > 0) out.push(h('span', { class: 'gl-players__sep', text: ' \u00b7 ' }));
      out.push(h('span', { class: 'gl-players__fxitem' }, `${e.label} `, h('b', { class: e.changed ? `is-${e.tone}` : '', text: e.text }), e.changed ? h('span', { class: 'gl-players__was', text: ` (default ${String(e.baseText).replace(/\s*\(([^)]*)\)/g, ', $1')})` }) : null));
    }
    if (defaultText) out.push(h('span', { class: 'gl-players__was', text: defaultText }));
    return out;
  }

  function paintEdit(state) {
    const play = state.play;
    pick.setOptions([{ value: '', label: 'Choose a player\u2026' }].concat(playerOptions(play, false)), state.selection.playerId || '');
    const hit = findInPlay(play, state.selection.playerId);
    editEmpty.hidden = !!hit;
    editBody.hidden = !hit;
    if (!hit) {
      sliderKey = '';
      return;
    }
    const p = hit.player;
    const defArch = defaultArchetypeOf(play, p.id);
    const base = { attrs: makeAttrs(defArch), body: makeBody(defArch) };
    const d = derivedFor(play, p);
    const dBase = derivedFor(play, base);
    const arch = getArchetype(p.archetype);
    const modified = isModified(play, p.id);
    w.setText(nameEl, p.name || p.id);
    w.setText(subEl, `${hit.team === 'O' ? 'Offense' : 'Defense'} \u00b7 ${p.pos} \u00b7 #${p.num} \u00b7 ${feetInches(p.body.heightIn)}, ${Math.round(p.body.weightLb)} lb`);
    w.setText(chipEl, p.label || p.id);
    chipEl.dataset.team = hit.team;
    w.setText(modEl, modified ? 'Edited' : 'Default');
    modEl.classList.toggle('is-on', modified);
    resetBtn.setDisabled(!modified);

    archSel.setOptions(archetypeOptions(p.pos).map((a) => ({ value: a.id, label: a.label })), p.archetype);
    const tier = tierOf(p);
    w.setText(archDoc, arch ? `${arch.doc}${tier ? '' : ' Ratings have been hand-tuned since the preset was applied.'}` : '');
    for (let i = 0; i < TIERS.length; i++) tierBtns[i].setPressed(tier === TIERS[i].id);
    w.setText(tierHint, 'A tier re-applies this archetype and moves every rating his position uses: Elite +5, Starter as shipped, Backup \u221210. Hand-tuned ratings are replaced; body is kept.');

    w.clear(derivedGrid);
    const stats = summaryStats(p.pos, d, dBase);
    for (let i = 0; i < stats.length; i++) {
      const s = stats[i];
      derivedGrid.append(
        h('dt', { text: s.label }),
        h('dd', { dataset: { gl: `players-derived-${s.key}` } }, h('b', { class: s.changed ? `is-${s.tone}` : '', text: s.text }), s.changed ? h('span', { class: 'gl-players__was', text: ` default ${s.baseText}` }) : null));
    }
    const fat = play.situation && play.situation.fatigue > 0 ? ` Includes the play's fatigue setting (${Math.round(play.situation.fatigue * 100)}%).` : '';
    w.setText(derivedNote, `Computed by the engine's derive() from the ratings below and this play's Coaching-Lab settings, before per-play variance.${fat} Green / red = better / worse than his roster default.`);

    const key = `${p.id}|${p.pos}|${local.showAll}`;
    if (key !== sliderKey) {
      sliderKey = key;
      buildSliders(p);
    }
    for (let i = 0; i < sliders.length; i++) {
      const sl = sliders[i];
      if (sl.kind === 'attr') {
        const v = p.attrs[sl.key];
        const dv = base.attrs[sl.key];
        sl.ctl.set(v);
        if (sl.range) sl.range.style.setProperty('--gl-fill', `${(v / 99) * 100}%`);
        sl.ctl.el.classList.toggle('is-changed', v !== dv);
        w.clear(sl.fx);
        sl.fx.append(...fxNodes(effects(sl.key, d, dBase), v !== dv && !effects(sl.key, d, dBase).some((e) => e.changed) ? ` (default rating ${dv})` : ''));
      } else {
        const lim = BODY_LIMITS[sl.key];
        const v = p.body[sl.key];
        sl.ctl.set(v);
        if (sl.range) sl.range.style.setProperty('--gl-fill', `${((v - lim.min) / (lim.max - lim.min)) * 100}%`);
        sl.ctl.el.classList.toggle('is-changed', v !== base.body[sl.key]);
        const keys = sl.key === 'weightLb' ? ['push', 'anchor', 'hitPower', 'breakTackle', 'bodyRadius'] : sl.key === 'heightIn' ? ['reach', 'jumpReach', 'catchRadius'] : ['reach', 'catchRadius', 'tackleRange'];
        const list = [];
        for (let k = 0; k < keys.length; k++) {
          const mt = metric(keys[k]);
          const now = mt.fmt(mt.get(d));
          const was = mt.fmt(mt.get(dBase));
          const dir = mt.get(d) > mt.get(dBase) ? 1 : -1;
          list.push({ label: mt.label, text: now, baseText: was, changed: now !== was, tone: mt.better === 0 ? 'neutral' : dir * mt.better > 0 ? 'good' : 'bad' });
        }
        w.clear(sl.fx);
        sl.fx.append(...fxNodes(list, ''));
      }
    }

    // saved profiles of this position family
    w.clear(profileList);
    const fam = familyOf(p.pos);
    const mine = local.profiles.filter((pr) => pr.family === fam);
    profileSec.setBadge(mine.length ? String(mine.length) : '');
    if (!mine.length) profileList.appendChild(h('div', { class: 'gl-field__hint', text: `No saved ${fam} profiles yet. Tune the ratings, name the result and save it; it can then be applied to any ${fam}.` }));
    for (let i = 0; i < mine.length; i++) {
      const pr = mine[i];
      profileList.appendChild(h('div', { class: 'gl-players__profile' },
        h('span', { class: 'gl-players__profile-name', text: pr.name }),
        w.button({ label: 'Apply', size: 'sm', dataset: { gl: `players-profile-apply-${i}` }, onClick: () => edit((dr) => { applyProfile(dr, p.id, pr); }) }).el,
        w.button({
          icon: 'close', size: 'sm', variant: 'ghost', title: `Delete profile ${pr.name}`, dataset: { gl: `players-profile-delete-${i}` },
          onClick: () => {
            local.profiles = removeProfile(local.profiles, pr.id);
            storageSet(PROFILE_STORAGE_KEY, local.profiles);
            touch();
          },
        }).el));
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Roster view
  // ---------------------------------------------------------------------------------------------------------
  const sideSeg = w.segmented({
    label: 'Show', value: local.rosterSide,
    options: [
      { value: 'ALL', label: 'All 22', dataset: { gl: 'players-roster-side-all' } },
      { value: 'O', label: 'Offense', dataset: { gl: 'players-roster-side-o' } },
      { value: 'D', label: 'Defense', dataset: { gl: 'players-roster-side-d' } },
    ],
    onChange: (v) => {
      local.rosterSide = v;
      touch();
    },
  });
  const thead = h('tr');
  const tbody = h('tbody');
  const sortBtns = {};
  thead.appendChild(h('th', { class: 'gl-players__th-check', attrs: { scope: 'col' } }, h('span', { class: 'gl-sr', text: 'Include in group edit' })));
  for (let i = 0; i < ROSTER_COLUMNS.length; i++) {
    const c = ROSTER_COLUMNS[i];
    const btn = h('button', {
      class: 'gl-players__sort', type: 'button', title: `${c.title}. Tap to sort.`, dataset: { gl: `players-sort-${c.key}` },
      on: {
        click: () => {
          if (local.sortKey !== c.key) {
            local.sortKey = c.key;
            local.sortDir = c.type === 'num' ? 'desc' : 'asc';
          } else if (local.sortDir === (c.type === 'num' ? 'desc' : 'asc')) {
            local.sortDir = c.type === 'num' ? 'asc' : 'desc';
          } else {
            local.sortKey = 'order';
            local.sortDir = 'asc';
          }
          touch();
        },
      },
    }, h('span', { text: c.label }), h('span', { class: 'gl-players__arrow', attrs: { 'aria-hidden': 'true' } }));
    const th = h('th', { class: c.type === 'num' ? 'is-right' : '', attrs: { scope: 'col', 'aria-sort': 'none' } }, btn);
    sortBtns[c.key] = { th, btn, arrow: btn.lastChild };
    thead.appendChild(th);
  }
  const table = h('div', { class: 'gl-table-wrap gl-players__tablewrap' },
    h('table', { class: 'gl-table gl-table--dense gl-players__table', dataset: { gl: 'players-roster' } },
      h('caption', { class: 'gl-sr', text: 'All players with key ratings' }), h('thead', null, thead), tbody));
  const sortNote = h('div', { class: 'gl-field__hint', dataset: { gl: 'players-sort-note' } });

  const groupChips = GROUPS.map((g) => w.chip({
    label: g.label, pressed: false, dataset: { gl: `players-group-${g.id}` },
    onChange: () => {
      const ids = groupIds(getState().play, g.id);
      const all = ids.length > 0 && ids.every((id) => local.checked[id]);
      for (let i = 0; i < ids.length; i++) {
        if (all) delete local.checked[ids[i]];
        else local.checked[ids[i]] = true;
      }
      touch();
    },
  }));
  const clearBtn = w.button({
    label: 'Clear', size: 'sm', variant: 'ghost', dataset: { gl: 'players-multi-clear' },
    onClick: () => {
      local.checked = {};
      touch();
    },
  });
  const countEl = h('div', { class: 'gl-players__count', dataset: { gl: 'players-multi-count' } });
  const checkedIds = (play) => allPlayers(play).map((it) => it.player.id).filter((id) => local.checked[id]);
  const multiTier = TIERS.map((t) => w.button({
    label: t.label, size: 'sm', title: t.doc, dataset: { gl: `players-multi-tier-${t.id}` },
    onClick: () => {
      const ids = checkedIds(getState().play);
      if (ids.length) edit((d) => { applyTier(d, ids, t.id); });
    },
  }));
  const multiAttr = w.select({
    label: 'Rating', dataset: { gl: 'players-multi-attr' }, value: local.multiAttr,
    options: ATTR_DEFS.map((a) => ({ value: a.key, label: a.label, group: a.group })),
    onChange: (v) => {
      local.multiAttr = v;
    },
  });
  const multiMode = w.segmented({
    label: 'How', value: local.multiMode,
    options: [
      { value: 'set', label: 'Set to', dataset: { gl: 'players-multi-mode-set' } },
      { value: 'shift', label: 'Change by', dataset: { gl: 'players-multi-mode-shift' } },
    ],
    onChange: (v) => {
      local.multiMode = v;
      local.multiValue = v === 'set' ? 85 : 5;
      multiMode.set(v);
      multiValue.input.value = String(local.multiValue);
      multiValue.input.min = v === 'set' ? '0' : '-99';
    },
  });
  const multiValue = w.numberInput({
    label: 'Value', value: local.multiValue, min: -99, max: 99, step: 1, dataset: { gl: 'players-multi-value' },
    onChange: (v) => {
      local.multiValue = v;
    },
  });
  const multiApply = w.button({
    label: 'Apply to selected', variant: 'primary', size: 'sm', dataset: { gl: 'players-multi-apply' },
    onClick: () => {
      const ids = checkedIds(getState().play);
      const raw = Number(multiValue.input.value);
      if (!ids.length || !Number.isFinite(raw)) return;
      const key = local.multiAttr;
      if (local.multiMode === 'set') edit((d) => { setAttrMany(d, ids, key, raw); });
      else edit((d) => { shiftAttr(d, ids, key, raw); });
    },
  });
  const multiReset = w.button({
    label: 'Reset selected', icon: 'restart', size: 'sm', dataset: { gl: 'players-multi-reset' },
    onClick: () => {
      const ids = checkedIds(getState().play);
      if (ids.length) edit((d) => { resetPlayers(d, ids); });
    },
  });
  const resetAll = w.button({
    label: 'Reset all 22', size: 'sm', variant: 'danger', dataset: { gl: 'players-reset-all' },
    onClick: () => {
      w.confirm('Restore every player\u2019s default archetype, ratings and body? You can undo this.', { title: 'Reset all 22 players', okLabel: 'Reset all', danger: true })
        .then((ok) => {
          if (ok) edit((d) => { resetPlayers(d, groupIds(d, 'ALL')); });
        });
    },
  });
  const multiSec = w.section({ title: 'Edit a group' },
    h('div', { class: 'gl-field__hint', text: 'Tick players in the table, or tap a group to tick all of it. Changes apply to every ticked player as one undo step.' }),
    h('div', { class: 'gl-players__chips', attrs: { role: 'group', 'aria-label': 'Tick a group' } }, groupChips.map((c) => c.el), clearBtn.el),
    countEl,
    h('div', { class: 'gl-players__tiers', attrs: { role: 'group', 'aria-label': 'Set tier for the ticked players' } }, h('span', { class: 'gl-field__label', text: 'Tier' }), multiTier.map((b) => b.el)),
    h('div', { class: 'gl-players__multi' }, multiAttr.el, h('div', { class: 'gl-players__row' }, multiMode.el, multiValue.el)),
    h('div', { class: 'gl-players__row' }, multiApply.el, multiReset.el, resetAll.el));
  rosterView.append(h('div', { class: 'gl-players__block' }, sideSeg.el, sortNote), table, multiSec.el);

  function paintRoster(state) {
    const play = state.play;
    sideSeg.set(local.rosterSide);
    let rows = rosterRows(play);
    if (local.rosterSide !== 'ALL') rows = rows.filter((r) => r.team === local.rosterSide);
    rows = sortRows(rows, local.sortKey, local.sortDir);
    for (let i = 0; i < ROSTER_COLUMNS.length; i++) {
      const c = ROSTER_COLUMNS[i];
      const on = local.sortKey === c.key;
      sortBtns[c.key].th.setAttribute('aria-sort', on ? (local.sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
      sortBtns[c.key].btn.classList.toggle('is-active', on);
      w.setText(sortBtns[c.key].arrow, on ? (local.sortDir === 'asc' ? '\u25b2' : '\u25bc') : '');
    }
    const col = ROSTER_COLUMNS.find((c) => c.key === local.sortKey);
    w.setText(sortNote, col ? `Sorted by ${col.title.toLowerCase()}, ${local.sortDir === 'asc' ? 'lowest first' : 'highest first'}. Tap a row to select that player.` : 'Roster order. Tap a column heading to sort, a row to select that player.');
    w.clear(tbody);
    const sel = state.selection.playerId;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const box = h('input', {
        type: 'checkbox', checked: !!local.checked[r.id], dataset: { gl: `players-check-${r.id}` },
        attrs: { 'aria-label': `Include ${r.name} in group edit` },
        on: {
          click: (ev) => ev.stopPropagation(),
          change: () => {
            if (box.checked) local.checked[r.id] = true;
            else delete local.checked[r.id];
            touch();
          },
        },
      });
      const tr = h('tr', {
        class: `is-clickable${r.id === sel ? ' is-active' : ''}`, tabIndex: 0, dataset: { gl: `players-row-${r.id}`, team: r.team },
        on: {
          click: () => dispatch(actions.select(r.id)),
          keydown: (ev) => {
            if (ev.target === tr && (ev.key === 'Enter' || ev.key === ' ')) {
              ev.preventDefault();
              dispatch(actions.select(r.id));
            }
          },
        },
      },
      h('td', { class: 'gl-players__td-check' }, h('label', { class: 'gl-players__check', on: { click: (ev) => ev.stopPropagation() } }, box)),
      h('td', null, h('span', { class: 'gl-players__pos', dataset: { team: r.team }, text: r.label })),
      h('td', { class: 'gl-players__td-name' }, r.name, r.modified ? h('span', { class: 'gl-players__dot', title: 'Edited from the roster default', text: ' edited' }) : null),
      h('td', { class: 'is-right', text: r.ovr.toFixed(1) }),
      h('td', { class: 'is-right', text: String(r.spd) }),
      h('td', { class: 'is-right', text: String(r.acc) }),
      h('td', { class: 'is-right', text: String(r.agi) }),
      h('td', { class: 'is-right', text: String(r.str) }),
      h('td', { class: 'is-right', text: String(r.awr) }),
      h('td', { class: 'is-right', text: String(r.rea) }),
      h('td', { class: 'is-right', text: r.mph.toFixed(1) }));
      tbody.appendChild(tr);
    }
    const ids = checkedIds(play);
    for (let i = 0; i < GROUPS.length; i++) {
      const g = groupIds(play, GROUPS[i].id);
      groupChips[i].set(g.length > 0 && g.every((id) => local.checked[id]));
      groupChips[i].el.disabled = g.length === 0;
    }
    w.setText(countEl, ids.length ? `${ids.length} ticked: ${ids.join(', ')}` : 'No players ticked.');
    const none = ids.length === 0;
    for (let i = 0; i < multiTier.length; i++) multiTier[i].setDisabled(none);
    multiApply.setDisabled(none);
    multiReset.setDisabled(none);
    clearBtn.setDisabled(none);
  }

  // ---------------------------------------------------------------------------------------------------------
  // Match-up view
  // ---------------------------------------------------------------------------------------------------------
  const selA = w.select({ label: 'Player A', options: [], dataset: { gl: 'players-compare-a' }, onChange: (id) => dispatch(actions.select(id)) });
  const selB = w.select({
    label: 'Player B', options: [], dataset: { gl: 'players-compare-b' },
    onChange: (id) => {
      local.compareB = id;
      touch();
    },
  });
  const swapBtn = w.button({
    label: 'Swap', icon: 'swap', size: 'sm', dataset: { gl: 'players-compare-swap' },
    onClick: () => {
      const state = getState();
      const b = resolveB(state);
      const a = state.selection.playerId;
      if (!a || !b) return;
      local.compareB = a;
      dispatch(actions.select(b));
      touch();
    },
  });
  const editA = w.button({
    label: 'Edit A', icon: 'edit', size: 'sm', dataset: { gl: 'players-compare-edit-a' },
    onClick: () => {
      local.view = 'edit';
      touch();
    },
  });
  const editB = w.button({
    label: 'Edit B', icon: 'edit', size: 'sm', dataset: { gl: 'players-compare-edit-b' },
    onClick: () => {
      const b = resolveB(getState());
      if (!b) return;
      local.view = 'edit';
      dispatch(actions.select(b));
      touch();
    },
  });
  const cmpEmpty = w.emptyState('Pick two players', 'Choose player A (or tap a player on the field). Player B defaults to the opponent he is matched with before the snap.');
  const cmpHead = h('div', { class: 'gl-players__headline', dataset: { gl: 'players-compare-headline' } });
  const cmpWhy = h('div', { class: 'gl-field__hint', dataset: { gl: 'players-compare-why' } });
  const cmpBody = h('div', { class: 'gl-players__cmp', dataset: { gl: 'players-compare-table' }, attrs: { role: 'list', 'aria-label': 'Match-up: derived numbers of both players' } });
  const cmpThA = h('div', { class: 'gl-players__cmpwho', dataset: { gl: 'players-compare-name-a' } });
  const cmpThB = h('div', { class: 'gl-players__cmpwho', dataset: { gl: 'players-compare-name-b' } });
  const cmpTable = h('div', { class: 'gl-players__cmpcard' }, h('div', { class: 'gl-players__cmphead' }, cmpThA, cmpThB), cmpBody);
  compareView.append(
    h('div', { class: 'gl-players__block' }, h('div', { class: 'gl-players__pair' }, selA.el, selB.el), h('div', { class: 'gl-players__row' }, swapBtn.el, editA.el, editB.el)),
    cmpEmpty,
    h('div', { class: 'gl-players__block gl-players__cmpwrap' }, cmpHead, cmpWhy, cmpTable));
  const cmpWrap = compareView.lastChild;

  function resolveB(state) {
    const a = state.selection.playerId;
    if (!a || !findInPlay(state.play, a)) return null;
    if (local.compareB !== 'auto' && local.compareB !== a && findInPlay(state.play, local.compareB)) return local.compareB;
    const opp = defaultOpponent(state.play, a);
    return opp ? opp.id : null;
  }

  function paintCompare(state) {
    const play = state.play;
    const a = state.selection.playerId && findInPlay(play, state.selection.playerId) ? state.selection.playerId : null;
    if (local.compareB !== 'auto' && (local.compareB === a || !findInPlay(play, local.compareB))) local.compareB = 'auto';
    selA.setOptions([{ value: '', label: 'Choose a player\u2026' }].concat(playerOptions(play, false)), a || '');
    selB.setOptions(playerOptions(play, true).filter((o) => o.value !== a), local.compareB);
    const b = resolveB(state);
    const card = a && b ? matchup(play, a, b) : null;
    cmpEmpty.hidden = !!card;
    cmpWrap.hidden = !card;
    swapBtn.setDisabled(!card);
    editA.setDisabled(!a);
    editB.setDisabled(!b);
    if (!card) return;
    const opp = local.compareB === 'auto' ? defaultOpponent(play, a) : null;
    w.setText(cmpThA, `A: ${card.a.label} \u00b7 ${card.a.name}`);
    w.setText(cmpThB, `B: ${card.b.label} \u00b7 ${card.b.name}`);
    cmpThA.dataset.team = card.a.team;
    cmpThB.dataset.team = card.b.team;
    w.setText(cmpHead, matchupHeadline(card));
    w.setText(cmpWhy, `${card.a.name} (${card.a.pos}) against ${card.b.name} (${card.b.pos})${opp ? `, chosen automatically: ${opp.reason}` : ''}. Numbers come from each player's ratings through derive(); the better number in a row is marked with an arrow.`);
    w.clear(cmpBody);
    for (let i = 0; i < card.rows.length; i++) {
      const r = card.rows[i];
      const edgeText = r.edge === 'a' ? `A better \u00b7 ${r.deltaText}` : r.edge === 'b' ? `B better \u00b7 ${r.deltaText}` : r.edge === 'even' ? 'even' : r.deltaText || '';
      cmpBody.appendChild(h('div', { class: 'gl-players__cmprow', dataset: { gl: `players-compare-row-${i}`, edge: r.edge || 'none' }, attrs: { role: 'listitem' } },
        h('div', { class: 'gl-players__cmptop' }, h('span', { class: 'gl-players__cmplabel', text: r.label }), h('span', { class: 'gl-players__edge', text: edgeText })),
        h('div', { class: 'gl-players__cmpvals' },
          h('span', { class: `gl-players__cmpval${r.edge === 'a' ? ' is-edge' : ''}` }, h('span', { class: 'gl-sr', text: 'A: ' }), r.aText),
          h('span', { class: `gl-players__cmpval${r.edge === 'b' ? ' is-edge' : ''}` }, h('span', { class: 'gl-sr', text: 'B: ' }), r.bText)),
        r.note ? h('div', { class: 'gl-players__cmpnote', text: r.note }) : null));
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Update
  // ---------------------------------------------------------------------------------------------------------
  function update(state) {
    const sel = state.selection.playerId;
    if (drawn.play === state.play && drawn.sel === sel && drawn.version === version) return;
    drawn = { play: state.play, sel, version };
    viewSeg.set(local.view);
    editView.hidden = local.view !== 'edit';
    rosterView.hidden = local.view !== 'roster';
    compareView.hidden = local.view !== 'compare';
    showAll.set(local.showAll);
    if (local.view === 'edit') paintEdit(state);
    else if (local.view === 'roster') paintRoster(state);
    else paintCompare(state);
  }

  update(getState());
  return { update };
}
