// Preset passing concepts. A concept is a list of JOBS (route + parameters) each with an ordered list of the receiver
// ROLES that may fill it. Roles come from receiverNumbering(): S1/S2/S3 = strong side #1/#2/#3 counted outside-in,
// W1/W2/W3 = weak side, RB = primary back, B2 = second back. Jobs are filled in order; each job takes the first of its
// roles that exists in the formation and is still free, so a concept degrades gracefully on any formation (a job with
// no available role is simply dropped, and receivers left without a job get a sensible filler).

import { FIELD } from '../core/constants.js';
import { resolveRoute } from './routes.js';
import { receiverNumbering } from './formations.js';
import { eligibleReceivers } from './legality.js';

// job(tag, route, roles, opts?, extra?)   extra: { side:'strong'|'weak' (release side for backs), byRole:{ROLE:{route,opts}} }
function job(tag, route, roles, opts, extra) {
  return { tag, route, roles, opts: opts || {}, ...(extra || {}) };
}
// read(tag, kind, extra?) -> progression entry template
function read(tag, kind, extra) {
  return { tag, kind: kind || 'read', ...(extra || {}) };
}

const CHECK = job('check', 'check_release', ['RB', 'B2']);

const DEFS = [
  {
    id: 'dagger', name: 'Dagger',
    doc: 'Inside receiver clears out the deep middle with a seam; the outside receiver breaks a 15-yard dig into the vacated window; a shallow cross holds the underneath defenders; the backside receiver wins an isolation route; the back checks down.',
    drop: 'deep', progressionMode: 'pure', protection: 'half_slide_weak',
    jobs: [
      job('clear', 'seam', ['S3', 'S2']),
      job('dig', 'dig', ['S1', 'S2'], { depth: 15, width: 16 }),
      job('shallow', 'shallow_cross', ['S2', 'W2', 'W3', 'B2'], { depth: 5 }),
      job('iso', 'comeback', ['W1'], { depth: 15 }),
      CHECK,
    ],
    progression: [read('clear', 'alert'), read('dig', 'read', { keyDefender: 'auto' }), read('shallow'), read('iso'), read('check', 'checkdown')],
  },
  {
    id: 'mesh', name: 'Mesh',
    doc: 'Two shallow crossers from opposite sides mesh over the ball to rub man coverage, a corner route stretches the deep outside, a sit settles behind the mesh and the back swings.',
    drop: 'medium', progressionMode: 'pure', protection: 'man',
    jobs: [
      job('over', 'shallow_cross', ['S2', 'S3', 'S1'], { depth: 6 }),
      job('under', 'drag', ['W2', 'W1', 'W3'], { depth: 4.5 }), // passes 1.5 yd under the over at the mesh point
      job('corner', 'corner', ['S1', 'S3', 'W1'], { depth: 12 }),
      job('sit', 'sit', ['S3'], { depth: 8, width: 3 }),
      job('backside', 'post', ['W1'], { depth: 12 }),
      job('swing', 'swing', ['RB', 'B2'], null, { side: 'strong' }),
    ],
    progression: [read('corner', 'alert'), read('over', 'read', { rubWith: 'under' }), read('under', 'read', { rubWith: 'over' }), read('sit'), read('swing', 'checkdown')],
  },
  {
    id: 'flood', name: 'Flood',
    doc: 'Three receivers flood one side at three depths: a go clears the top, a deep out attacks the intermediate sideline and a flat route stretches the bottom; a backside crosser trails into the flood.',
    drop: 'deep', progressionMode: 'high_low', protection: 'half_slide_weak',
    jobs: [
      job('clear', 'go', ['S1']),
      job('deep_out', 'out', ['S2', 'S3'], { depth: 12 }),
      job('flat', 'flat', ['S3', 'RB', 'B2'], null, { side: 'strong' }),
      job('cross', 'deep_cross', ['W1', 'W2'], { depth: 14, width: 6 }),
      job('drag', 'drag', ['W2']),
      CHECK,
    ],
    progression: [read('clear', 'alert'), read('deep_out', 'read', { keyDefender: 'auto' }), read('flat'), read('cross'), read('check', 'checkdown')],
  },
  {
    id: 'smash', name: 'Smash',
    doc: 'High-low on the corner: the outside receiver hitches at 6 while the inside receiver runs a corner route over the top. Mirrored to both sides when the formation allows.',
    drop: 'medium', progressionMode: 'high_low', protection: 'half_slide_weak',
    jobs: [
      job('hitch', 'hitch', ['S1'], { depth: 6 }),
      job('corner', 'corner', ['S2', 'S3'], { depth: 12 }),
      job('hitch_w', 'hitch', ['W1'], { depth: 6 }),
      job('corner_w', 'corner', ['W2'], { depth: 12 }),
      job('middle', 'seam', ['S3', 'W3']),
      CHECK,
    ],
    progression: [read('corner', 'read', { keyDefender: 'auto' }), read('hitch'), read('corner_w'), read('hitch_w'), read('middle', 'alert'), read('check', 'checkdown')],
  },
  {
    id: 'four_verticals', name: 'Four Verticals',
    doc: 'Four receivers stretch every deep zone: outside receivers run go routes down the numbers, inside receivers run the seams (the #3 bends across the safety). The quarterback reads the safeties; the back checks down.',
    drop: 'deep', progressionMode: 'coverage', protection: 'half_slide_weak',
    jobs: [
      job('go', 'go', ['S1']),
      job('seam', 'seam', ['S2']),
      job('go_w', 'go', ['W1']),
      job('seam_w', 'seam', ['W2']),
      job('bender', 'skinny_post', ['S3', 'W3'], { depth: 10, width: 7 }),
      CHECK,
    ],
    // the outside go routes are pre-snap alerts (a shot only against a tight corner with no help); the real reads
    // are the seams off the safeties, thrown on time at the top of the drop, then the back
    progression: [read('go', 'alert'), read('go_w', 'alert'), read('seam', 'read', { keyDefender: 'auto', minTime: 1.5 }), read('seam_w'), read('bender'), read('check', 'checkdown')],
  },
  {
    id: 'stick', name: 'Stick',
    doc: 'Quick-game triangle: the inside receiver sticks at 6 and works away from the nearest defender, a flat route widens the flat defender and the outside receiver clears with a fade. Backside slants are the alert.',
    drop: 'quick', progressionMode: 'defender_key', protection: 'half_slide_weak',
    jobs: [
      job('stick', 'option', ['S3', 'S2'], { depth: 6, width: 4 }),
      job('flat', 'flat', ['S2', 'RB', 'B2'], { depth: 2 }, { side: 'strong', byRole: { S2: { route: 'speed_out', opts: { depth: 3 } } } }),
      job('clear', 'fade', ['S1']),
      job('slant', 'slant', ['W1']),
      job('slant_in', 'slant', ['W2'], { depth: 2 }),
      CHECK,
    ],
    progression: [read('slant', 'alert'), read('stick', 'read', { keyDefender: 'auto' }), read('flat'), read('clear', 'alert'), read('check', 'checkdown')],
  },
  {
    id: 'drive', name: 'Drive',
    doc: 'A shallow drag from the outside receiver with a 12-yard dig right behind it from the next receiver inside: a high-low on the hook defender. Backside post is the alert, the back swings.',
    drop: 'medium', progressionMode: 'high_low', protection: 'half_slide_weak',
    jobs: [
      job('shallow', 'drag', ['S1', 'S2'], { depth: 3 }),
      job('dig', 'dig', ['S2', 'S3', 'W2'], { depth: 12 }),
      job('corner', 'corner', ['S3'], { depth: 12 }),
      job('post', 'post', ['W1'], { depth: 14 }),
      job('out_w', 'out', ['W2'], { depth: 8 }),
      job('swing', 'swing', ['RB', 'B2'], null, { side: 'strong' }),
    ],
    progression: [read('post', 'alert'), read('shallow', 'read', { keyDefender: 'auto' }), read('dig'), read('corner'), read('swing', 'checkdown')],
  },
  {
    id: 'levels', name: 'Levels',
    doc: 'Two in-breaking routes from the same side at different depths - a 5-yard in by the outside receiver under a 13-yard dig by the slot - with a seam clearing the middle.',
    drop: 'medium', progressionMode: 'high_low', protection: 'half_slide_weak',
    jobs: [
      job('low', 'dig', ['S1'], { depth: 5, width: 12 }),
      job('high', 'dig', ['S2', 'S3'], { depth: 13 }),
      job('clear', 'seam', ['S3', 'W2']),
      job('post', 'post', ['W1'], { depth: 12 }),
      job('hitch_w', 'hitch', ['W2']),
      CHECK,
    ],
    progression: [read('high', 'read', { keyDefender: 'auto' }), read('low'), read('clear', 'alert'), read('post'), read('check', 'checkdown')],
  },
  {
    id: 'mills', name: 'Mills',
    doc: 'Post over dig: the slot\'s dig pulls the safety down and the outside receiver\'s post breaks behind him. Backside curl and the check-down keep the underneath honest.',
    drop: 'deep', progressionMode: 'defender_key', protection: 'half_slide_weak',
    jobs: [
      job('post', 'post', ['S1'], { depth: 14 }),
      job('dig', 'dig', ['S2', 'S3'], { depth: 11 }),
      job('flat', 'flat', ['S3']),
      job('curl', 'curl', ['W1'], { depth: 12 }),
      job('drag', 'drag', ['W2']),
      CHECK,
    ],
    progression: [read('post', 'read', { keyDefender: 'auto' }), read('dig'), read('curl'), read('drag'), read('check', 'checkdown')],
  },
  {
    id: 'y_cross', name: 'Y-Cross',
    doc: 'The inside receiver (Y) runs a deep crosser to the opposite side behind the linebackers; the receiver on that side clears with a go, a dig comes in behind the cross and the back swings to the cross side.',
    drop: 'deep', progressionMode: 'pure', protection: 'half_slide_strong',
    jobs: [
      job('cross', 'deep_cross', ['S3', 'S2', 'S1'], { depth: 17 }),
      job('clear', 'go', ['W1']),
      job('dig', 'dig', ['S1', 'S2'], { depth: 13 }),
      job('sit', 'sit', ['W2', 'S2'], { depth: 6 }),
      job('swing', 'swing', ['RB', 'B2'], null, { side: 'weak' }),
    ],
    progression: [read('clear', 'alert'), read('cross', 'read', { keyDefender: 'auto' }), read('dig'), read('sit'), read('swing', 'checkdown')],
  },
  {
    id: 'sail', name: 'Sail',
    doc: 'Three-level outside stretch: go by #1, a 12-yard sail route by #2 angling to the sideline, and a flat underneath. The quarterback reads the flat defender high to low.',
    drop: 'deep', progressionMode: 'high_low', protection: 'half_slide_weak',
    jobs: [
      job('go', 'go', ['S1']),
      job('sail', 'sail', ['S2', 'S3'], { depth: 12 }),
      job('flat', 'flat', ['S3', 'RB', 'B2'], null, { side: 'strong', byRole: { S3: { route: 'speed_out', opts: { depth: 4 } } } }),
      job('glance', 'glance', ['W1']),
      job('sit_w', 'sit', ['W2']),
      CHECK,
    ],
    progression: [read('go', 'alert'), read('sail', 'read', { keyDefender: 'auto' }), read('flat'), read('glance'), read('check', 'checkdown')],
  },
  {
    id: 'scissors', name: 'Scissors',
    doc: 'Post by the outside receiver and corner by the slot cross paths ("scissors") to defeat banjo and quarters checks; a flat route holds the underneath defender.',
    drop: 'deep', progressionMode: 'defender_key', protection: 'half_slide_weak',
    jobs: [
      job('post', 'post', ['S1'], { depth: 12 }),
      job('corner', 'corner', ['S2', 'S3'], { depth: 10 }),
      job('flat', 'flat', ['S3', 'RB', 'B2'], null, { side: 'strong' }),
      job('curl', 'curl', ['W1'], { depth: 12 }),
      job('sit_w', 'sit', ['W2']),
      CHECK,
    ],
    progression: [read('corner', 'read', { keyDefender: 'auto' }), read('post'), read('flat'), read('curl'), read('check', 'checkdown')],
  },
  {
    id: 'shallow_cross', name: 'Shallow Cross',
    doc: 'A shallow crosser runs under the linebackers while a 12-yard dig from the opposite side replaces him behind them; outside receivers clear with go routes and the back releases to the flat.',
    drop: 'medium', progressionMode: 'high_low', protection: 'man',
    jobs: [
      job('shallow', 'shallow_cross', ['S2', 'S3', 'S1'], { depth: 4 }),
      job('dig', 'dig', ['W2', 'W1', 'S3'], { depth: 12 }),
      job('go', 'go', ['S1']),
      job('go_w', 'go', ['W1']),
      job('sit', 'sit', ['S3'], { depth: 7 }),
      job('flat', 'flat', ['RB', 'B2'], null, { side: 'strong' }),
    ],
    progression: [read('go', 'alert'), read('shallow', 'read', { keyDefender: 'auto' }), read('dig'), read('sit'), read('flat', 'checkdown')],
  },
  {
    id: 'hank', name: 'Hank',
    doc: 'Curl-flat to both sides with a sit route over the ball: five receivers spaced across the underneath zones so someone is always in a void against zone coverage.',
    drop: 'medium', progressionMode: 'coverage', protection: 'man',
    jobs: [
      job('sit', 'sit', ['S3', 'S2'], { depth: 6, width: 3 }),
      job('curl', 'curl', ['S1'], { depth: 12 }),
      job('flat', 'flat', ['S2', 'RB', 'B2'], null, { side: 'strong' }),
      job('curl_w', 'curl', ['W1'], { depth: 12 }),
      job('flat_w', 'flat', ['W2', 'RB', 'B2'], null, { side: 'weak' }),
    ],
    progression: [read('sit', 'read', { keyDefender: 'auto' }), read('curl'), read('flat'), read('curl_w'), read('flat_w', 'checkdown')],
  },
  {
    id: 'spacing', name: 'Spacing',
    doc: 'Five quick stops spread 5 yards deep across the field: snag by #1, hitch by #2, flat by #3 or the back, with a hitch and a sit on the weak side. Horizontal stretch for a fast, rhythm throw.',
    drop: 'quick', progressionMode: 'coverage', protection: 'half_slide_weak',
    jobs: [
      job('snag', 'sit', ['S1'], { depth: 5, width: 5 }),
      job('mid', 'hitch', ['S2'], { depth: 5 }),
      job('flat', 'flat', ['S3', 'RB', 'B2'], null, { side: 'strong', byRole: { S3: { route: 'speed_out', opts: { depth: 3 } } } }),
      job('hitch_w', 'hitch', ['W1'], { depth: 5 }),
      job('sit_w', 'sit', ['W2'], { depth: 5 }),
      CHECK,
    ],
    progression: [read('flat', 'hot'), read('snag', 'read', { keyDefender: 'auto' }), read('mid'), read('sit_w'), read('hitch_w'), read('check', 'checkdown')],
  },
  {
    id: 'hoss_y_juke', name: 'Hoss Y-Juke',
    doc: 'HOSS (hitch by #1, seam by #2) to both sides with the inside receiver on a juke: an option route at 5 yards that breaks away from the linebacker\'s leverage. From a one-back set the back runs the juke as an angle route.',
    drop: 'quick', progressionMode: 'coverage', protection: 'man',
    jobs: [
      job('juke', 'option', ['S3', 'RB', 'B2'], { depth: 5, width: 5 }, { byRole: { RB: { route: 'angle', opts: {} }, B2: { route: 'angle', opts: {} } } }),
      job('hitch', 'hitch', ['S1'], { depth: 6 }),
      job('seam', 'seam', ['S2']),
      job('hitch_w', 'hitch', ['W1'], { depth: 6 }),
      job('seam_w', 'seam', ['W2']),
      CHECK,
    ],
    progression: [read('seam', 'alert'), read('juke', 'read', { keyDefender: 'auto' }), read('hitch'), read('hitch_w'), read('seam_w'), read('check', 'checkdown')],
  },
];

const DEF_BY_ID = {};
for (let i = 0; i < DEFS.length; i++) DEF_BY_ID[DEFS[i].id] = DEFS[i];

function publicConcept(c) {
  return Object.freeze({
    id: c.id,
    name: c.name,
    doc: c.doc,
    drop: c.drop,
    progressionMode: c.progressionMode,
    protection: c.protection,
    jobs: Object.freeze(c.jobs.map((j) => Object.freeze({ tag: j.tag, route: j.route, roles: Object.freeze(j.roles.slice()), opts: Object.freeze({ ...j.opts }), side: j.side || null }))),
    progression: Object.freeze(c.progression.map((r) => Object.freeze({ ...r }))),
  });
}

/** CONCEPTS: [{ id, name, doc, drop:'quick'|'medium'|'deep', progressionMode, protection, jobs:[{tag,route,roles,opts,side}], progression:[{tag,kind}] }] */
export const CONCEPTS = Object.freeze(DEFS.map(publicConcept));
export const CONCEPT_IDS = Object.freeze(DEFS.map((c) => c.id));

function normId(id) {
  return String(id).trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function getConcept(id) {
  const k = normId(id);
  for (let i = 0; i < CONCEPTS.length; i++) if (CONCEPTS[i].id === k) return CONCEPTS[i];
  return null;
}

export function listConcepts() {
  return CONCEPTS.slice();
}

/** Recommended contract dropType for a concept drop class given how deep the quarterback aligns. */
export function dropTypeFor(dropClass, qbDx) {
  const depth = typeof qbDx === 'number' ? -qbDx : 5;
  if (depth >= 4.5) return dropClass === 'quick' ? 'gun_quick' : dropClass === 'deep' ? 'gun_5' : 'gun_3';
  if (depth >= 2.5) return 'pistol';
  return dropClass === 'quick' ? 'uc_3' : dropClass === 'deep' ? 'uc_7' : 'uc_5';
}

/** Resolve a side-relative protection ('half_slide_weak', 'slide_strong', 'man', 'max') to a contract scheme id. */
export function resolveProtection(scheme, strong) {
  const s = strong === 'L' ? 'l' : 'r';
  const w = strong === 'L' ? 'r' : 'l';
  if (scheme === 'slide_strong') return `slide_${s}`;
  if (scheme === 'slide_weak') return `slide_${w}`;
  if (scheme === 'half_slide_strong') return `half_slide_${s}`;
  if (scheme === 'half_slide_weak') return `half_slide_${w}`;
  return scheme === 'max' ? 'max' : 'man';
}

/** Human label for a contract protection scheme id, e.g. 'half_slide_l' -> 'half slide left'. */
export function protectionLabel(scheme) {
  return String(scheme).replace(/_l$/, ' left').replace(/_r$/, ' right').replace(/_/g, ' ');
}

function clonePlayer(p) {
  return { ...p, align: { dx: p.align.dx, dy: p.align.dy } };
}

/**
 * Apply a concept to an aligned offense (any formation).
 * ctx: { ballY (field y of the ball; default centre), losX (optional), strength ('L'|'R' to force the strong side),
 *        tieStrength ('L'|'R': the formation's declared strength, the last tie-break for balanced sets) }
 * Returns { players (new objects: role/route/block set for all 11), qb (contract qb settings), protection { scheme, notes },
 *           conceptId, strength, assignments: { tag -> playerId }, dropped: [tags with no available receiver] }.
 * Never mutates the input. Throws only for an unknown concept id.
 */
export function applyConcept(offensePlayers, conceptId, ctx) {
  const c = DEF_BY_ID[normId(conceptId)];
  if (!c) throw new Error(`Unknown concept "${conceptId}"`);
  const o = ctx || {};
  const ballY = typeof o.ballY === 'number' ? o.ballY : FIELD.CENTER_Y;
  const players = offensePlayers.map(clonePlayer);
  const byId = {};
  for (let i = 0; i < players.length; i++) byId[players[i].id] = players[i];
  const eligible = eligibleReceivers(players);
  const numbering = receiverNumbering(players, { ballY, only: eligible, strength: o.strength, tieStrength: o.tieStrength });
  const strong = numbering.strong;
  const weak = numbering.weak;

  // baseline: QB, linemen and anyone ineligible
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    p.route = null;
    if (p.pos === 'QB') {
      p.role = 'qb';
      p.block = null;
    } else {
      p.role = 'block';
      p.block = { rule: 'auto' };
    }
  }

  const routeOpts = (p, role, extra, side) => {
    const ro = { ...extra, ballY };
    if (typeof o.losX === 'number') ro.losX = o.losX;
    const info = numbering.byId[p.id];
    if (info && info.group === 'back') {
      if (side === 'strong') ro.side = strong;
      else if (side === 'weak') ro.side = weak;
      else if (info.side === null) ro.side = weak;
    }
    return ro;
  };
  const giveRoute = (p, routeId, ro) => {
    p.route = resolveRoute(routeId, p, ro);
    p.role = routeId === 'check_release' ? 'check_release' : 'route';
    p.block = p.role === 'check_release' ? { rule: 'auto' } : null;
  };

  const taken = {};
  const assignments = {};
  const dropped = [];
  for (let j = 0; j < c.jobs.length; j++) {
    const jb = c.jobs[j];
    let done = false;
    for (let r = 0; r < jb.roles.length && !done; r++) {
      const role = jb.roles[r];
      const id = numbering.roles[role];
      if (!id || taken[id]) continue;
      const over = jb.byRole && jb.byRole[role];
      giveRoute(byId[id], over ? over.route : jb.route, routeOpts(byId[id], role, over ? over.opts : jb.opts, jb.side));
      taken[id] = true;
      assignments[jb.tag] = id;
      done = true;
    }
    if (!done) dropped.push(jb.tag);
  }

  // fillers: detached/attached receivers without a job still run something useful; spare backs stay in to protect
  for (let i = 0; i < eligible.length; i++) {
    const p = byId[eligible[i]];
    if (taken[p.id]) continue;
    const info = numbering.byId[p.id];
    if (!info || info.group === 'back') continue;
    const fill = info.number === 1 ? 'hitch' : p.pos === 'TE' ? 'flat' : 'sit';
    giveRoute(p, fill, routeOpts(p, info.role, {}, undefined));
    assignments[`fill_${p.id}`] = p.id;
  }

  const progression = [];
  for (let i = 0; i < c.progression.length; i++) {
    const r = c.progression[i];
    const id = assignments[r.tag];
    if (!id) continue;
    const e = { targetId: id, kind: r.kind, tag: r.tag };
    if (r.keyDefender) e.keyDefender = r.keyDefender;
    if (typeof r.minTime === 'number') e.minTime = r.minTime;
    if (r.rubWith && assignments[r.rubWith]) e.rubWith = assignments[r.rubWith]; // the receiver he crosses (a rub: thrown off the mesh)
    progression.push(e);
  }
  // receivers with a route but outside the scripted progression are appended as late reads so every route is throwable
  for (const tag of Object.keys(assignments)) {
    const id = assignments[tag];
    if (!progression.some((e) => e.targetId === id)) progression.push({ targetId: id, kind: byId[id].role === 'check_release' ? 'checkdown' : 'read', tag });
  }

  const qbPlayer = players.find((p) => p.pos === 'QB');
  const scheme = resolveProtection(c.protection, strong);
  const blockers = players.filter((p) => p.role === 'block' || p.role === 'check_release').map((p) => p.id);
  return {
    players,
    qb: {
      dropType: dropTypeFor(c.drop, qbPlayer ? qbPlayer.align.dx : -5),
      progressionMode: c.progressionMode,
      progression,
      aggressiveness: 0.5,
      riskTolerance: 0.5,
      minSeparation: 1.5,
      anticipation: 0.5,
    },
    protection: { scheme, notes: `${c.name}: ${protectionLabel(scheme)} protection; blockers ${blockers.join(', ')}.` },
    conceptId: c.id,
    strength: strong,
    assignments,
    dropped,
  };
}
