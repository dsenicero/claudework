// Protection schemes, blitz pickup and the check-release protocol (SPEC section 6, integrity rule 7).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultPlay, buildPlay, playWith, offPlayer, defPlayer, setAttrs, rushers, labWorld, labStep, runLab, labStats, DT,
} from './helpers.js';
import {
  init, protectionAssignments, hasBlockingDuty, isBlocker, isBlocking, isActiveRusher, pocketInfo,
} from '../../src/sim/linePlay.js';
import { isRusher } from '../../src/defense/coverages.js';
import * as engine from '../../src/sim/engine.js';

const withScheme = (scheme, base) => playWith(base || defaultPlay(), (p) => {
  p.offense.protection.scheme = scheme;
});

function assignmentsOf(play, seed = 1) {
  const w = labWorld(play, { seed });
  const map = {};
  for (const a of protectionAssignments(w)) map[a.blockerId] = a;
  return { w, map };
}

const sec = (w) => (w.tick - w.snapTick) * DT;

test('man protection is big on big: every lineman declares a defender, down linemen first, the back a linebacker', () => {
  const play = withScheme('man');
  const { w, map } = assignmentsOf(play);
  const down = new Set(rushers(play).map((r) => r.id));
  assert.equal(down.size, 4);
  const taken = new Set();
  for (const id of ['LT', 'LG', 'C', 'RG', 'RT']) {
    assert.equal(map[id].kind, 'man');
    assert.ok(map[id].manId, `${id} has a man`);
    assert.ok(!taken.has(map[id].manId), 'nobody is declared twice');
    taken.add(map[id].manId);
  }
  // the four down linemen are all accounted for by linemen, each by a blocker within a gap of him
  for (const id of down) {
    const blocker = Object.values(map).find((a) => a.manId === id);
    assert.ok(blocker, `${id} is blocked`);
    const b = w.players[blocker.blockerIdx];
    const d = w.players[w.byId[id]];
    assert.equal(b.pos, 'OL');
    assert.ok(Math.abs(b.y - d.y) < 2.2, `${blocker.blockerId} is over ${id}`);
  }
  // tackles have the ends
  assert.equal(map.LT.manId, 'RE');
  assert.equal(map.RT.manId, 'LE');
  // the uncovered lineman and the back split the two box linebackers
  const lbs = [map.RB.manId, ...['LG', 'C', 'RG'].map((id) => map[id].manId).filter((m) => !down.has(m))].sort();
  assert.deepEqual(lbs, ['MIKE', 'WILL']);
  assert.equal(map.RB.kind, 'back');
});

test('full slide: every lineman owns the gap to the slide side and steps that way; the back has the edge away', () => {
  for (const [scheme, dir, farEnd] of [['slide_l', 1, 'LE'], ['slide_r', -1, 'RE']]) {
    const play = withScheme(scheme);
    const { w, map } = assignmentsOf(play);
    const ol = w.players.filter((p) => p.pos === 'OL');
    for (const p of ol) {
      assert.equal(map[p.id].kind, 'zone', `${scheme}: ${p.id} zones`);
      assert.ok((map[p.id].gapY - p.homeY) * dir > 0.3, `${scheme}: ${p.id}'s gap is to the slide side`);
    }
    assert.equal(map.RB.manId, farEnd, `${scheme}: the back takes the end away from the slide`);
    const y0 = ol.map((p) => p.y);
    for (let k = 0; k < 24; k++) labStep(w);
    let moved = 0;
    ol.forEach((p, i) => {
      moved += (p.y - y0[i]) * dir;
    });
    assert.ok(moved / ol.length > 0.08, `${scheme}: the line moved ${(moved / ol.length).toFixed(2)} yd toward the slide`);
    // the end away from the slide is left for the back, not for the tackle
    for (let k = 0; k < 90 && w.phase !== 'dead'; k++) labStep(w);
    const rb = w.players[w.byId.RB];
    assert.ok(rb.engagedWith === w.byId[farEnd] || rb.brain.lp.tgt === w.byId[farEnd] || w.events.some((e) => e.type === 'rush_win' && e.target === 'RB'),
      `${scheme}: the back dealt with ${farEnd}`);
  }
});

test('slide left and slide right are mirror images in how the line moves', () => {
  const disp = (scheme) => {
    const w = labWorld(withScheme(scheme), { seed: 2 });
    const ol = w.players.filter((p) => p.pos === 'OL');
    const y0 = ol.map((p) => p.y);
    for (let k = 0; k < 20; k++) labStep(w);
    return ol.reduce((s, p, i) => s + (p.y - y0[i]), 0) / ol.length;
  };
  const l = disp('slide_l');
  const r = disp('slide_r');
  assert.ok(l > 0.08 && r < -0.08, `left ${l.toFixed(2)}, right ${r.toFixed(2)}`);
});

test('half slide: the slide side zones, the other side is man to man, the back checks the man side', () => {
  for (const [scheme, dir] of [['half_slide_l', 1], ['half_slide_r', -1]]) {
    const { w, map } = assignmentsOf(withScheme(scheme));
    const cY = w.line.centerY;
    for (const p of w.players.filter((x) => x.pos === 'OL')) {
      const slideSide = (p.homeY - cY) * dir >= -0.01;
      assert.equal(map[p.id].kind, slideSide ? 'zone' : 'man', `${scheme}: ${p.id}`);
      if (!slideSide) assert.ok(map[p.id].manId, `${scheme}: man-side ${p.id} has a man`);
    }
    if (map.RB.manId) {
      const lb = w.players[w.byId[map.RB.manId]];
      assert.ok((lb.y - cY) * dir <= 0.6, `${scheme}: the back's man (${lb.id}) is on the man side`);
    }
  }
});

test('an individual block { rule: man, targetId } is strict and overrides the scheme', () => {
  const play = playWith(withScheme('slide_l'), (p) => {
    offPlayer(p, 'RT').block = { rule: 'man', targetId: 'DT2' };
  });
  const { w, map } = assignmentsOf(play);
  assert.equal(map.RT.manId, 'DT2');
  assert.equal(map.RT.strict, true);
  assert.equal(map.RT.kind, 'man');
  for (let k = 0; k < 150 && w.phase !== 'dead'; k++) {
    labStep(w);
    const rt = w.players[w.byId.RT];
    assert.ok(rt.engagedWith < 0 || rt.engagedWith === w.byId.DT2, 'a strict blocker never takes anybody else');
    assert.ok(rt.brain.lp.tgt < 0 || rt.brain.lp.tgt === w.byId.DT2);
    assert.equal(rt.brain.lp.help, -1, 'and never helps on a double team');
  }
});

test('protectionAssignments describes all blockers in plain JSON for the overlay', () => {
  const w = labWorld(defaultPlay(), { seed: 4 });
  for (let k = 0; k < 80; k++) labStep(w);
  const list = protectionAssignments(w);
  assert.equal(list.length, 6); // five linemen and the check-release back
  for (const a of list) {
    assert.equal(w.players[a.blockerIdx].id, a.blockerId);
    assert.ok(['man', 'zone', 'back'].includes(a.kind));
    assert.equal(typeof a.inProtection, 'boolean');
    if (a.engagedId) assert.equal(a.targetId, a.engagedId);
  }
  assert.ok(list.some((a) => a.engagedId), 'somebody is locked up by 1.2 s');
  assert.deepEqual(JSON.parse(JSON.stringify(list)), list);
});

test('an uncovered lineman doubles the nearest inside rusher, and a double team holds longer', () => {
  const w = labWorld(withScheme('man'), { seed: 3 });
  let helped = null;
  for (let k = 0; k < 120 && w.phase !== 'dead'; k++) {
    labStep(w);
    const h = protectionAssignments(w).find((a) => a.helpId);
    if (h && !helped) helped = h;
  }
  assert.ok(helped, 'a free lineman helps');
  assert.equal(w.players[helped.blockerIdx].pos, 'OL');
  assert.ok(['DT1', 'DT2'].includes(helped.helpId), `help goes inside (${helped.helpId})`);
  assert.ok(isBlocking(w.players[helped.blockerIdx]) || w.players[helped.blockerIdx].brain.lp.help < 0);
});

test('Cover 0 blitz: six rushers against five blockers leaves a free rusher on every seed', () => {
  const play = playWith(buildPlay({ defense: { coverageId: 'cover0_blitz' } }), (p) => {
    p.offense.protection.scheme = 'man';
    offPlayer(p, 'RB').role = 'route';
  });
  assert.equal(rushers(play).length, 6);
  for (let seed = 1; seed <= 40; seed++) {
    const w = labWorld(play, { seed });
    assert.equal(protectionAssignments(w).filter((a) => a.inProtection).length, 5);
    let freeAt = null;
    for (let k = 0; k < 300 && w.phase !== 'dead'; k++) {
      labStep(w);
      const pk = pocketInfo(w);
      assert.equal(pk.rushers, 6);
      assert.equal(pk.blockers, 5);
      if (freeAt === null && pk.freeCount > 0 && pk.minTimeToQb >= 0 && pk.minTimeToQb < 0.6) freeAt = sec(w);
    }
    assert.ok(freeAt !== null && freeAt < 3.0, `seed ${seed}: a rusher is loose and closing by ${freeAt}`);
  }
});

test('max protection picks the extra rusher up: the back stays in and the pocket lasts clearly longer', () => {
  const base = buildPlay({ defense: { coverageId: 'cover0_blitz' } });
  const light = playWith(base, (p) => {
    p.offense.protection.scheme = 'man';
    offPlayer(p, 'RB').role = 'route';
  });
  const max = withScheme('max', base);
  const a = labStats(light, 40);
  const b = labStats(max, 40);
  assert.ok(b.mean > a.mean + 0.7, `time to pressure ${a.mean.toFixed(2)} -> ${b.mean.toFixed(2)}`);
  assert.ok(b.meanSack > a.meanSack + 0.7, `time to sack ${a.meanSack.toFixed(2)} -> ${b.meanSack.toFixed(2)}`);
  let engaged = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const w = labWorld(max, { seed });
    let e = false;
    for (let k = 0; k < 240 && w.phase !== 'dead'; k++) {
      labStep(w);
      const rb = w.players[w.byId.RB];
      assert.equal(hasBlockingDuty(w, rb.idx), true, 'max protect: the back never gets a release');
      assert.equal(isBlocker(rb), true);
      if (rb.engagedWith >= 0) {
        e = true;
        assert.ok(isActiveRusher(w, w.players[rb.engagedWith]));
      }
    }
    if (e) engaged++;
  }
  assert.ok(engaged >= 17, `the back blocked a blitzer on ${engaged}/20 seeds`);
});

test('the back in protection blocks a blitzing second-level defender instead of releasing', () => {
  const play = withScheme('man', buildPlay({ defense: { coverageId: 'zone_blitz' } }));
  const blitzers = new Set(['MIKE', 'NB']);
  for (const id of blitzers) assert.equal(defPlayer(play, id).assignment.type, 'blitz');
  let picked = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const w = labWorld(play, { seed });
    let got = false;
    for (let k = 0; k < 240 && w.phase !== 'dead'; k++) {
      labStep(w);
      const rb = w.players[w.byId.RB];
      if (rb.brain.lp.tgt >= 0 || rb.engagedWith >= 0) {
        assert.equal(hasBlockingDuty(w, rb.idx), true, 'a back with a rusher to block may not release');
        assert.equal(rb.brain.lp.duty, true);
      }
      if (rb.engagedWith >= 0 && blitzers.has(w.players[rb.engagedWith].id)) got = true;
    }
    if (got) picked++;
  }
  assert.ok(picked >= 26, `the back picked a blitzer up on ${picked}/30 seeds`);
});

test('full engine: the check-release back stays in against the blitz and releases against a four-man rush', () => {
  const stays = (play, n) => {
    let blocked = 0;
    let released = 0;
    for (let seed = 1; seed <= n; seed++) {
      const w = engine.createWorld(play, { seed, record: false });
      let b = false;
      let r = false;
      for (let g = 0; g < 1200 && w.phase !== 'dead'; g++) {
        engine.step(w);
        const rb = w.players[w.byId.RB];
        if (rb.engagedWith >= 0) b = true;
        if (rb.brain.rr && rb.brain.rr.released) r = true;
      }
      if (b) blocked++;
      if (r) released++;
    }
    return { blocked: blocked / n, released: released / n };
  };
  const blitz = stays(withScheme('man', buildPlay({ defense: { coverageId: 'zone_blitz' } })), 24);
  const base = stays(defaultPlay(), 24);
  // (the quarterback now gets a hot throw out at ~1.8 s against this blitz, often before the back's block is
  // engaged at ~1.7-2.1 s: staying in is measured by not releasing, contact by a lower share than before)
  assert.ok(blitz.blocked >= 0.15 && blitz.blocked > base.blocked + 0.1, `blocks the blitz on ${blitz.blocked} of plays (base ${base.blocked})`);
  assert.ok(blitz.released <= 0.3, `rarely gets out against the blitz (${blitz.released})`);
  assert.ok(base.released >= 0.8, `releases against four (${base.released})`);
  assert.ok(base.blocked <= 0.2);
});

test('check-release protocol: duty during the check time, then free to go unless a rusher threatens', () => {
  const w = labWorld(withScheme('man'), { seed: 1 }); // four-man rush: nobody for the back
  const rb = w.players[w.byId.RB];
  const check = rb.brain.lp.checkTicks;
  assert.ok(check > 0);
  let lastDuty = null;
  for (let k = 0; k < 150 && w.phase !== 'dead'; k++) {
    labStep(w);
    const t = w.tick - 1 - w.snapTick;
    if (t >= 0 && t < check - 1) assert.equal(hasBlockingDuty(w, rb.idx), true, 'still scanning');
    lastDuty = hasBlockingDuty(w, rb.idx);
  }
  assert.equal(lastDuty, false, 'nobody came: he may release');
  // a role 'block' player never releases; a lineman always has duty
  const stay = labWorld(playWith(withScheme('man'), (p) => {
    offPlayer(p, 'RB').role = 'block';
  }), { seed: 1 });
  for (let k = 0; k < 200 && stay.phase !== 'dead'; k++) {
    labStep(stay);
    assert.equal(hasBlockingDuty(stay, stay.byId.RB), true);
    assert.equal(hasBlockingDuty(stay, stay.byId.C), true);
  }
  assert.equal(hasBlockingDuty(stay, stay.qb.idx), false);
  assert.equal(isBlocker(stay.players[stay.byId.X]), false);
});

test('more protectors = fewer immediate receivers (integrity rule 7)', () => {
  // routes available at 1.5 s: everybody who is not held in by protection
  const immediate = (play) => {
    const w = labWorld(play, { seed: 1 });
    for (let k = 0; k < 90; k++) labStep(w);
    return w.players.filter((p) => p.team === 'O' && p.pos !== 'QB' && p.pos !== 'OL' && !hasBlockingDuty(w, p.idx)).length;
  };
  const base = immediate(withScheme('man'));
  const max = immediate(withScheme('max'));
  const seven = immediate(playWith(withScheme('max'), (p) => {
    offPlayer(p, 'Y').role = 'block';
  }));
  assert.equal(base, 5);
  assert.equal(max, 4);
  assert.equal(seven, 3);
});

test('only rush / non-sim blitz assignments rush; a delayed blitz waits for its delay', () => {
  const play = playWith(buildPlay({ defense: { coverageId: 'zone_blitz' } }), (p) => {
    defPlayer(p, 'MIKE').assignment = { ...defPlayer(p, 'MIKE').assignment, delay: 0.6 };
  });
  const w = labWorld(play, { seed: 1 });
  const mike = w.players[w.byId.MIKE];
  const re = w.players[w.byId.RE]; // the end who drops out in the zone blitz
  assert.equal(isRusher(re.assignment), false);
  const x0 = mike.x;
  for (let k = 0; k < 120 && w.phase !== 'dead'; k++) {
    labStep(w);
    const t = (w.tick - 1 - w.snapTick) * DT;
    assert.equal(isActiveRusher(w, re), false);
    assert.equal(w.metrics.rusherDist[re.idx], -1);
    assert.ok(re.engagedWith < 0, 'a dropping lineman is never locked up by the protection');
    if (t >= 0 && t < 0.55) {
      assert.equal(w.metrics.rusherDist[mike.idx], -1, 'not rushing yet');
      assert.ok(Math.abs(mike.x - x0) < 0.05, 'line play leaves him alone before the delay');
    }
    if (t > 0.7) assert.ok(w.metrics.rusherDist[mike.idx] > 0);
  }
  assert.ok(mike.x < x0 - 1.5, 'then he comes');
});

test('recognition: blocking awareness sets how fast a blocker takes a rusher who is not his man', () => {
  const recog = (bwr) => {
    const w = labWorld(playWith(defaultPlay(), (p) => setAttrs([offPlayer(p, 'RB'), offPlayer(p, 'C')], { bwr })), { seed: 1 });
    return [w.players[w.byId.RB].brain.lp.recog, w.players[w.byId.C].brain.lp.recog];
  };
  const lo = recog(50);
  const hi = recog(95);
  assert.ok(lo[0] > hi[0] + 5 && lo[1] > hi[1] + 5, `recognition ticks ${lo} -> ${hi}`);
  // against pressure looks the protection has to find rushers it did not count before the snap ...
  const looks = [
    withScheme('man', buildPlay({ defense: { coverageId: 'zone_blitz' } })),
    withScheme('max', buildPlay({ defense: { coverageId: 'cover0_blitz' } })),
    // (phase 5: against Cover 0 man protection now counts the walked-up Mike before the snap - depth-aware
    // declaration, pinned in tests/regression/phase5-rush.test.js - so that look no longer has an uncounted rusher;
    // a slide does: its zone blockers declare nobody and have to recognise the fifth man)
    withScheme('slide_r', buildPlay({ defense: { coverageId: 'cover0' } })),
  ];
  const withBwr = (base, bwr) => playWith(base, (p) => setAttrs(p.offense.players.filter((x) => x.pos === 'OL' || x.id === 'RB'), { bwr }));
  let total = 0;
  for (const look of looks) {
    const a = labStats(withBwr(look, 50), 60);
    const b = labStats(withBwr(look, 95), 60);
    assert.ok(b.mean > a.mean + 0.08, `${look.defense.coverageId}: time to pressure bwr 50 ${a.mean.toFixed(2)} s, bwr 95 ${b.mean.toFixed(2)} s`);
    total += b.mean - a.mean;
  }
  assert.ok(total > 0.5, `aware protection buys ${total.toFixed(2)} s over three pressure looks`);
  // ... while a four-man rush that was counted before the snap needs no recognition at all
  const base4 = labStats(withBwr(defaultPlay(), 50), 20);
  const base4hi = labStats(withBwr(defaultPlay(), 95), 20);
  assert.equal(base4.mean, base4hi.mean);
});

test('a blocker caught before he is set gives ground at first (late recognition costs)', () => {
  const play = withScheme('man', buildPlay({ defense: { coverageId: 'zone_blitz' } }));
  const unset = (bwr) => {
    let sum = 0;
    let n = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const w = labWorld(playWith(play, (p) => setAttrs([offPlayer(p, 'RB')], { bwr })), { seed });
      for (let k = 0; k < 240 && w.phase !== 'dead'; k++) {
        labStep(w);
        const rb = w.players[w.byId.RB];
        if (rb.engagedWith >= 0) {
          sum += w.players[rb.engagedWith].brain.lp.unset;
          n++;
          break;
        }
      }
    }
    return n ? sum / n : 1;
  };
  const lo = unset(40);
  const hi = unset(95);
  assert.ok(lo >= hi, `how unset the back is at contact: bwr 40 ${lo.toFixed(2)}, bwr 95 ${hi.toFixed(2)}`);
});

test('init is idempotent in effect and tolerates an unknown scheme (falls back to man rules)', () => {
  const play = withScheme('no_such_scheme');
  const w = labWorld(play, { seed: 1 });
  const first = JSON.stringify(protectionAssignments(w));
  init(w);
  assert.equal(JSON.stringify(protectionAssignments(w)), first);
  assert.ok(protectionAssignments(w).filter((a) => w.players[a.blockerIdx].pos === 'OL').every((a) => a.kind === 'man'));
  const r = runLab(play, { seed: 1, seconds: 3 });
  for (const p of r.world.players) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});
