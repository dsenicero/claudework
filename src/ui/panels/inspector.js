// GRIDIRON LAB - Player inspector: who the selected player is, where he lines up, what his job is and, during a
// replay, his exact recorded state at the cursor (read from the recording frame, never recomputed).

import { registerPanel } from './registry.js';
import { findPlayer } from '../store.js';
import { describeAssignment } from '../../defense/coverages.js';
import { replayFrame, framePlayer, createFrame, createAssignmentTracker } from '../renderer/frame.js';

const YDS_TO_MPH = 2.0455;

function mount(el, ctx) {
  const { h, w, fmt, actions, dispatch } = ctx;
  const title = h('div', { class: 'gl-inspect__name' });
  const subtitle = h('div', { class: 'gl-inspect__sub' });
  const chipEl = h('span', { class: 'gl-inspect__chip' });
  const kv = h('dl', { class: 'gl-kv' });
  const live = h('dl', { class: 'gl-kv' });
  const liveSec = w.section({ title: 'Recorded state at cursor' }, live);
  const jobSec = w.section({ title: 'Alignment & assignment' }, kv);
  const follow = w.button({ label: 'Follow with camera', icon: 'target', size: 'sm', onClick: () => dispatch(actions.setUi({ follow: ctx.getState().ui.follow === 'player' ? 'ball' : 'player' })) });
  const body = h('div', { class: 'gl-inspect' }, h('div', { class: 'gl-inspect__head' }, chipEl, h('div', null, title, subtitle)), jobSec.el, liveSec.el, h('div', { class: 'gl-panel__bar' }, follow.el));
  const empty = w.emptyState('No player selected', 'Tap a player on the field or a row in the roster.');
  el.append(body, empty);
  const frame = createFrame();
  const tracker = createAssignmentTracker();
  let lastKey = '';
  let lastPlay = null;

  function fill(dl, rows) {
    w.clear(dl);
    for (let i = 0; i < rows.length; i++) dl.append(h('dt', { text: rows[i][0] }), h('dd', { text: rows[i][1] }));
  }

  function update(state) {
    const replay = state.mode === 'replay' && state.sim.recording;
    const play = replay && state.sim.play ? state.sim.play : state.play;
    const hit = state.selection.playerId ? findPlayer(play, state.selection.playerId) : null;
    empty.hidden = !!hit;
    body.hidden = !hit;
    if (!hit) {
      lastKey = '';
      return;
    }
    const p = hit.player;
    const key = `${p.id}|${state.mode}|${state.ui.follow}|${replay ? Math.floor(state.replay.tick) : ''}`;
    if (key === lastKey && play === lastPlay) return;
    lastKey = key;
    lastPlay = play;
    w.setText(title, `${p.name || p.id}`);
    w.setText(subtitle, `${hit.team === 'O' ? 'Offense' : 'Defense'} \u00b7 ${p.pos} \u00b7 #${p.num} \u00b7 ${fmt.titleCase(p.archetype || '')}`);
    w.setText(chipEl, p.label || p.id);
    chipEl.dataset.team = hit.team;
    const rows = [
      ['Depth', fmt.depth(p.align.dx)],
      ['Lateral', `${fmt.lateral(p.align.dy)} of the ball`],
    ];
    if (hit.team === 'O') {
      rows.push(['On the line', p.onLine ? 'Yes' : 'No']);
      rows.push(['Job', p.route ? `${fmt.titleCase(p.route.name)} route${p.role === 'check_release' ? ' after check-release' : ''}` : p.pos === 'QB' ? 'Quarterback' : 'Pass protect']);
      if (p.route) rows.push(['Route points', p.route.points.map((q) => `${(p.align.dx + q.dx).toFixed(0)}/${q.dy >= 0 ? 'L' : 'R'}${Math.abs(q.dy).toFixed(0)} ${q.cut}`).join(', ')]);
    } else {
      rows.push(['Assignment', describeAssignment(replay ? tracker.at(state.sim.recording, state.replay.tick)[p.id] || p.assignment : p.assignment)]);
    }
    rows.push(['Height / weight', `${Math.floor(p.body.heightIn / 12)}'${Math.round(p.body.heightIn % 12)}" \u00b7 ${Math.round(p.body.weightLb)} lb`]);
    rows.push(['Speed / accel / agility', `${p.attrs.spd} / ${p.attrs.acc} / ${p.attrs.agi}`]);
    fill(kv, rows);
    liveSec.el.hidden = !replay;
    follow.el.hidden = !replay;
    follow.setPressed(state.ui.follow === 'player');
    if (replay) {
      const f = replayFrame(state.sim.recording, state.replay.tick, frame);
      const fp = f ? framePlayer(f, p.id) : null;
      if (fp) {
        fill(live, [
          ['Time', fmt.time(f.t)],
          ['State', fmt.titleCase(fp.state)],
          ['Position', `x ${fp.x.toFixed(1)} \u00b7 y ${fp.y.toFixed(1)}`],
          ['Speed', `${fp.speed.toFixed(1)} yd/s (${(fp.speed * YDS_TO_MPH).toFixed(1)} mph)`],
          ['Engaged with', fp.engagedWith >= 0 ? state.sim.recording.meta.playerIds[fp.engagedWith] : '-'],
        ]);
      }
    }
  }

  return { update };
}

export function registerInspectorPanel() {
  registerPanel({ id: 'inspector', title: 'Player', icon: 'player', region: 'right', mobileTab: 'players', order: 10, mount });
}
