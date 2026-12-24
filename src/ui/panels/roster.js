// GRIDIRON LAB - Roster panel: all 22 players with their job; tap a row to select the player on the field.

import { registerPanel } from './registry.js';
import { describeAssignment } from '../../defense/coverages.js';

function mount(el, ctx) {
  const { h, w, fmt, actions, dispatch } = ctx;
  let side = 'O';
  const seg = w.segmented({
    label: 'Team',
    options: [{ value: 'O', label: 'Offense' }, { value: 'D', label: 'Defense' }],
    value: side,
    onChange: (v) => {
      side = v;
      seg.set(v);
      lastKey = null;
      update(ctx.getState());
    },
  });
  const table = w.table({
    caption: 'Roster',
    dense: true,
    columns: [
      { key: 'label', label: 'Pos', width: '3.4em' },
      { key: 'num', label: '#', width: '2.6em', align: 'right' },
      { key: 'name', label: 'Player' },
      { key: 'job', label: 'Assignment' },
    ],
    rowKey: (r) => r.id,
    onRowClick: (r) => dispatch(actions.select(r.id)),
  });
  el.append(h('div', { class: 'gl-panel__bar' }, seg.el), table.el);
  let lastKey = null;
  let lastPlay = null;

  function update(state) {
    const play = state.play;
    // Following the selection: when a defender is picked on the field, show the defense.
    const sel = state.selection.playerId;
    if (sel && sel !== lastKey) {
      const isDef = play.defense.players.some((p) => p.id === sel);
      const want = isDef ? 'D' : 'O';
      if (want !== side) {
        side = want;
        seg.set(side);
        lastPlay = null;
      }
    }
    lastKey = sel;
    if (play !== lastPlay) {
      lastPlay = play;
      const list = side === 'O' ? play.offense.players : play.defense.players;
      table.setRows(list.map((p) => ({
        id: p.id,
        label: p.label || p.id,
        num: p.num,
        name: p.name,
        job: side === 'D' ? describeAssignment(p.assignment)
          : p.route ? fmt.titleCase(p.route.name) : p.pos === 'QB' ? fmt.titleCase(play.offense.qb.dropType) + ' drop' : 'Pass protect',
      })));
    }
    table.setActive(sel);
  }

  return { update };
}

export function registerRosterPanel() {
  registerPanel({ id: 'roster', title: 'Roster', icon: 'users', region: 'left', mobileTab: 'players', order: 20, mount });
}
