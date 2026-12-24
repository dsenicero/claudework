// GRIDIRON LAB - Play panel: formation / personnel / concept, the game situation and the route list.
// (The same three selects sit in the desktop ribbon; on phones this panel is where they live.)

import { registerPanel } from './registry.js';
import { formationOptions, conceptOptions } from '../toolbar.js';
import { PERSONNEL_IDS, getPersonnel } from '../../offense/personnel.js';
import { getConcept } from '../../offense/concepts.js';
import { FIELD, yardLineLabel } from '../../core/constants.js';

function hashOf(ballY) {
  if (Math.abs(ballY - FIELD.HASH_L) < 0.5) return 'L';
  if (Math.abs(ballY - FIELD.HASH_R) < 0.5) return 'R';
  return 'M';
}

function mount(el, ctx) {
  const { h, w, fmt, actions, dispatch } = ctx;
  const formation = w.select({ label: 'Formation', options: [], dataset: { gl: 'panel-formation' }, onChange: (v) => dispatch(actions.setOffense({ formationId: v })) });
  const personnel = w.select({
    label: 'Personnel', dataset: { gl: 'panel-personnel' },
    options: PERSONNEL_IDS.map((p) => ({ value: p, label: getPersonnel(p).label })),
    onChange: (v) => dispatch(actions.setOffense({ personnel: v })),
  });
  const concept = w.select({ label: 'Concept', options: conceptOptions(), dataset: { gl: 'panel-concept' }, onChange: (v) => dispatch(actions.setOffense({ conceptId: v })) });
  const conceptDoc = h('p', { class: 'gl-note' });

  const down = w.stepper({ label: 'Down', min: 1, max: 4, onChange: (v) => dispatch(actions.setSituation({ down: v })) });
  const dist = w.stepper({ label: 'Distance', min: 1, max: 40, format: (v) => `${Math.round(v)} yd`, onChange: (v) => dispatch(actions.setSituation({ distance: v })) });
  const los = w.stepper({ label: 'Ball on', min: 11, max: 109, format: (v) => yardLineLabel(v), onChange: (v) => dispatch(actions.setSituation({ losX: v })) });
  const hash = w.segmented({
    label: 'Hash',
    options: [{ value: 'L', label: 'Left hash' }, { value: 'M', label: 'Middle' }, { value: 'R', label: 'Right hash' }],
    onChange: (v) => dispatch(actions.setSituation({ ballY: v })),
  });

  const routes = w.table({
    caption: 'Routes and read order',
    dense: true,
    columns: [
      { key: 'read', label: 'Read', width: '3.2em', align: 'center' },
      { key: 'id', label: 'Player', width: '4em' },
      { key: 'route', label: 'Assignment' },
      { key: 'depth', label: 'Depth', align: 'right', width: '4.2em' },
    ],
    rowKey: (r) => r.id,
    onRowClick: (r) => dispatch(actions.select(r.id)),
  });

  const secOff = w.section({ title: 'Offense' }, formation.el, personnel.el, concept.el, conceptDoc);
  const secSit = w.section({ title: 'Situation' }, down.el, dist.el, los.el, w.field('Hash', hash.el));
  const secRoutes = w.section({ title: 'Routes & progression' }, routes.el);
  el.append(secOff.el, secSit.el, secRoutes.el);

  let lastPlay = null;
  let lastPersonnel = null;

  function update(state) {
    routes.setActive(state.selection.playerId);
    const play = state.play;
    if (play === lastPlay) return;
    lastPlay = play;
    const o = play.offense;
    if (o.personnel !== lastPersonnel) {
      lastPersonnel = o.personnel;
      formation.setOptions(formationOptions(o.personnel), o.formationId);
    }
    formation.set(o.formationId);
    personnel.set(o.personnel);
    concept.set(o.conceptId || '');
    const c = o.conceptId ? getConcept(o.conceptId) : null;
    w.setText(conceptDoc, c ? c.doc : 'Custom play: routes drawn by hand.');
    secSit.setBadge(fmt.downDistance(play.situation));
    down.set(play.situation.down);
    dist.set(Math.round(play.situation.distance));
    los.set(Math.round(play.situation.losX));
    hash.set(hashOf(play.situation.ballY));
    const order = {};
    o.qb.progression.forEach((r, i) => { order[r.targetId] = { n: i + 1, kind: r.kind }; });
    const rows = [];
    for (let i = 0; i < o.players.length; i++) {
      const p = o.players[i];
      if (p.pos === 'OL' || p.pos === 'QB') continue;
      let deep = 0;
      if (p.route) for (let k = 0; k < p.route.points.length; k++) deep = Math.max(deep, p.align.dx + p.route.points[k].dx);
      const rd = order[p.id];
      rows.push({
        id: p.id,
        read: rd ? (rd.kind === 'checkdown' ? `${rd.n} cd` : rd.kind === 'alert' ? `${rd.n} !` : String(rd.n)) : '-',
        route: p.route ? fmt.titleCase(p.route.name) + (p.role === 'check_release' ? ' (check-release)' : '') : 'Pass protect',
        depth: p.route ? `${deep.toFixed(0)} yd` : '',
        sort: rd ? rd.n : 99,
      });
    }
    rows.sort((a, b) => a.sort - b.sort);
    routes.setRows(rows);
    routes.setActive(state.selection.playerId);
    secRoutes.setBadge(`${rows.filter((r) => r.depth).length} routes`);
  }

  return { update };
}

export function registerPlaySetupPanel() {
  registerPanel({ id: 'play-setup', title: 'Play', icon: 'route', region: 'left', mobileTab: 'design', order: 10, mount });
}
