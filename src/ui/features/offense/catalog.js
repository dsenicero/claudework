// GRIDIRON LAB - offense designer: the words and pictures. Pure data and pure functions (no DOM): option lists with
// plain-English explanations for every engine field the designer edits, the coaching notes for each concept, and
// the geometry of the tiny route thumbnails. Ids here are exactly the ids the engine consumes (tests/ui-offense/
// check them against the engine's own tables).

import { ROUTE_CATEGORIES, ROUTE_TEMPLATES, resolveRoute, getRouteTemplate } from '../../../offense/routes.js';
import { FIELD } from '../../../core/constants.js';

export const CUT_OPTIONS = Object.freeze([
  { value: 'sharp', label: 'Sharp', doc: 'Plants a foot and redirects: the quickest change of direction, but he loses the most speed.' },
  { value: 'round', label: 'Rounded', doc: 'Arcs through the break: keeps speed, takes more ground, easier for a defender to follow.' },
  { value: 'speed', label: 'Speed cut', doc: 'Rolls through the break without planting: fastest out of the cut, the least sharp.' },
]);

export const STEM_OPTIONS = Object.freeze([
  { value: 'straight', label: 'Straight', doc: 'Runs the stem straight up the field.' },
  { value: 'inside', label: 'Lean in', doc: 'Leans the vertical stem toward the ball to widen the defender before breaking.' },
  { value: 'outside', label: 'Lean out', doc: 'Leans the vertical stem toward the sideline to widen the defender before breaking.' },
]);

export const AFTER_END_OPTIONS = Object.freeze([
  { value: 'continue', label: 'Keep running', doc: 'Runs on along the last leg of the route.' },
  { value: 'settle', label: 'Settle in space', doc: 'Throttles down and drifts to open grass away from the defenders he can see.' },
  { value: 'stop', label: 'Stop', doc: 'Stops at the last point and turns to the quarterback.' },
  { value: 'block', label: 'Turn and block', doc: 'Finishes the route and blocks the nearest defender (for a catch underneath).' },
]);

export const OPTION_MODE_OPTIONS = Object.freeze([
  { value: 'off', label: 'Run it as drawn', doc: 'No decision: he runs exactly the route that is drawn.' },
  { value: 'template', label: 'Read the coverage', doc: 'The library option: at the break he reads the nearest defender and takes one of the dashed alternatives.' },
  { value: 'either_way', label: 'Break either way', doc: 'At the last break he reads the nearest defender\'s leverage and breaks as drawn, or the mirror image, whichever takes him away from that defender.' },
]);

/** What each engine option kind means (route.option.kind). */
export const OPTION_KIND_TEXT = Object.freeze({
  in_or_out: 'In or out: he breaks away from the side the nearest defender is playing.',
  choice: 'Choice: out, sit down or skinny post depending on the corner\'s cushion and leverage.',
  sit_vs_zone: 'Sit or go: sits down in the hole against zone, keeps running against a man defender.',
});

export const ROLE_OPTIONS = Object.freeze([
  { value: 'route', label: 'Route', doc: 'Releases into his route at the snap.' },
  { value: 'check_release', label: 'Check, then release', doc: 'Pass-protects first. If no rusher comes for him he leaks out late as an outlet.' },
  { value: 'block', label: 'Block', doc: 'Stays in to pass-protect for the whole play.' },
]);

export const PROTECTION_OPTIONS = Object.freeze([
  { value: 'man', label: 'Man (big on big)', doc: 'Each lineman takes the defensive lineman over or nearest him, inside first. An uncovered lineman takes the nearest linebacker in the box; backs and tight ends take what is left, inside-out.' },
  { value: 'slide_l', label: 'Full slide left', doc: 'Every lineman steps left and owns the gap to his left, blocking whoever shows up there. The back takes the widest rusher on the right.' },
  { value: 'slide_r', label: 'Full slide right', doc: 'Every lineman steps right and owns the gap to his right, blocking whoever shows up there. The back takes the widest rusher on the left.' },
  { value: 'half_slide_l', label: 'Half slide left', doc: 'The centre and the left side slide left and zone their gaps; the right side blocks man-on-man; the back checks the right (man) side.' },
  { value: 'half_slide_r', label: 'Half slide right', doc: 'The centre and the right side slide right and zone their gaps; the left side blocks man-on-man; the back checks the left (man) side.' },
  { value: 'max', label: 'Max protect', doc: 'Big on big, and every check-release player stays in for the whole play: more blockers, fewer receivers.' },
]);

/** Depth (yards behind the line) the quarterback sets up at for each drop. tests/ui-offense check it against qbBrain's DROP_DEPTH. */
export const DROP_OPTIONS = Object.freeze([
  { value: 'gun_quick', label: 'Shotgun, quick', depth: 6, group: 'Shotgun', doc: 'Catch and throw from the gun: the ball is out on rhythm (stick, spacing, slants).' },
  { value: 'gun_3', label: 'Shotgun, 3-step', depth: 7, group: 'Shotgun', doc: 'Three steps from the gun: the timing of intermediate routes (curls, digs, outs).' },
  { value: 'gun_5', label: 'Shotgun, 5-step', depth: 8.5, group: 'Shotgun', doc: 'Five steps from the gun: time for deep-developing routes, but the rush has longer to get home.' },
  { value: 'pistol', label: 'Pistol', depth: 7, group: 'Shotgun', doc: 'A short set from the pistol.' },
  { value: 'uc_3', label: 'Under centre, 3-step', depth: 4.5, group: 'Under centre', doc: 'Three quick steps from under centre: the fastest throw, the shallowest pocket.' },
  { value: 'uc_5', label: 'Under centre, 5-step', depth: 7, group: 'Under centre', doc: 'Five steps from under centre: the classic intermediate drop.' },
  { value: 'uc_7', label: 'Under centre, 7-step', depth: 9, group: 'Under centre', doc: 'Seven steps from under centre: the deepest set, for deep shots behind good protection.' },
]);

export const PROGRESSION_MODE_OPTIONS = Object.freeze([
  { value: 'pure', label: 'Pure progression', doc: 'Reads 1, 2, 3 ... then the checkdown, exactly in the listed order, whatever the coverage.' },
  { value: 'half_field', label: 'Half-field', doc: 'Picks the better side from the pre-snap picture and works the reads on that side first.' },
  { value: 'high_low', label: 'High-low', doc: 'The first read with a key defender and the read after it are a high-low on that defender: if he sinks the quarterback throws underneath, if he squats he throws over him.' },
  { value: 'defender_key', label: 'Defender key', doc: 'A read with a key defender is thrown off that defender\'s movement: eyes on him, and if he drives on the route the read is dead at once.' },
  { value: 'coverage', label: 'Coverage read', doc: 'Re-orders the reads by how well their routes fit the coverage shell the quarterback believes he is seeing.' },
]);

export const READ_KIND_OPTIONS = Object.freeze([
  { value: 'read', label: 'Read', doc: 'A normal read, taken in order.' },
  { value: 'alert', label: 'Alert', doc: 'A shot play: peeked at first, and only thrown when the pre-snap look is right and the window is clean.' },
  { value: 'hot', label: 'Hot', doc: 'Thrown at once, without the usual look, when the quarterback sees a free rusher he cannot outlast.' },
  { value: 'checkdown', label: 'Checkdown', doc: 'The outlet: looked at last, after the real reads are covered.' },
]);

export const QB_STYLE_SLIDERS = Object.freeze([
  { key: 'aggressiveness', label: 'Aggressiveness', min: 0, max: 1, step: 0.05, doc: 'How tight a window he will throw into, and how long he holds the ball for a deeper read.' },
  { key: 'riskTolerance', label: 'Risk tolerance', min: 0, max: 1, step: 0.05, doc: 'How much interception risk he accepts on a throw.' },
  { key: 'minSeparation', label: 'Separation he wants', min: 0, max: 5, step: 0.25, unit: 'yd', doc: 'The gap between receiver and nearest defender he wants before he calls a receiver open.' },
  { key: 'anticipation', label: 'Anticipation', min: 0, max: 1, step: 0.05, doc: 'How early he lets the ball go before the receiver\'s break.' },
]);

const C = (read, good, tough, why, watch) => Object.freeze({ read, good: Object.freeze(good), tough: Object.freeze(tough), why, watch });

/**
 * Coaching notes per concept id: how the quarterback reads it, the coverages (engine coverage ids) it is designed to
 * attack and the ones that usually take it away. These are rules of thumb for the designer - not simulation results.
 */
export const CONCEPT_NOTES = Object.freeze({
  dagger: C('Peek at the seam first: if the deep middle opens it is a shot. Otherwise throw the dig into the window the seam just cleared, then the shallow cross underneath, the backside receiver, the back.',
    ['cover3', 'cover3_sky', 'cover1', 'cover4_drop'], ['tampa2', 'cover1_robber', 'cover3_buzz'],
    'The seam carries the deep-middle defender away, so the dig breaks into empty grass behind the linebackers.',
    'A defender sitting in the middle hole (a robber, a buzz safety or Tampa 2\'s middle runner) is standing where the dig arrives.'),
  mesh: C('Find the crosser who comes out of the mesh with a step on his man, then the sit behind the mesh; the corner route is the shot when the corner squats.',
    ['cover1', 'cover0', 'cover2_man', 'cover0_blitz'], ['cover3_buzz', 'tampa2', 'zone_blitz'],
    'Two shallow crossers rub each other\'s defenders: man coverage has to fight through traffic.',
    'Zone defenders who simply pass the crossers along and rally to the catch; then the sit route in the hole is the answer.'),
  flood: C('Read the flat defender high to low: go, deep out, flat. Throw the deepest route that is open.',
    ['cover3', 'cover3_sky', 'cover3_buzz', 'cover1'], ['cover2', 'cover6', 'cover3_cloud'],
    'Three receivers at three depths against the two defenders (deep third and flat) a three-deep zone has on that side.',
    'A corner who sinks under the deep out with a safety over the top (Cover 2, a cloud call) closes two of the three levels.'),
  smash: C('High-low the corner: if he sits on the hitch throw the corner route over him; if he sinks throw the hitch.',
    ['cover2', 'tampa2', 'cover6'], ['cover3', 'cover3_sky', 'cover4_drop', 'quarters_match'],
    'The Cover 2 corner cannot cover the hitch in front of him and the corner route behind him.',
    'A deep-third or quarters defender already playing over the top of the corner route: take the hitch and move on.'),
  four_verticals: C('Read the safeties. One deep safety: throw the seam he does not take. Two deep: the bender across the middle or the checkdown.',
    ['cover3', 'cover3_sky', 'cover3_buzz', 'cover1'], ['cover4_drop', 'quarters_match', 'tampa2'],
    'Four deep routes against three deep defenders: one seam has to come open.',
    'Four deep defenders match all four verticals, and the routes need time: against pressure, take the checkdown.'),
  stick: C('Eyes on the flat defender. If he widens with the flat route throw the stick; if he sits on the stick throw the flat. The backside slant is the alert.',
    ['cover3', 'cover3_sky', 'cover4_drop', 'quarters_match', 'zone_blitz'], ['cover2', 'cover2_man', 'cover0'],
    'A quick triangle on one underneath defender: he cannot cover both the stick and the flat, and the ball is out before the rush arrives.',
    'A hard corner in the flat and a hook defender on the stick (Cover 2), or tight man coverage sitting on both short routes.'),
  drive: C('High-low the hook defender: drag underneath, dig behind him. The backside post is the alert, the back is the outlet.',
    ['cover3', 'cover2', 'cover1', 'cover2_man'], ['cover1_robber', 'cover3_buzz', 'tampa2'],
    'The drag pulls the hook defender up or across and the dig replaces him; against man the drag simply outruns its defender.',
    'A robber or buzz defender dropping into the dig window from depth.'),
  levels: C('High-low the hook defender: the 5-yard in underneath, the dig behind him, with the seam holding the safety.',
    ['cover2', 'tampa2', 'cover3'], ['quarters_match', 'cover1_robber'],
    'Two in-breakers at different depths from the same side put one linebacker in a bind while the seam occupies the deep help.',
    'A quarters safety who is free to drive down on the dig, or a robber in the middle.'),
  mills: C('Watch the safety over the dig. If he drives on the dig throw the post behind him; if he stays deep throw the dig.',
    ['quarters_match', 'cover4_drop', 'cover6', 'cover2'], ['cover3', 'cover3_sky', 'cover1'],
    'A quarters safety reads the slot: the dig pulls him down and the post breaks into the space he left.',
    'A deep-middle safety (Cover 1 / Cover 3) is already standing where the post is going: throw the dig or the curl.'),
  y_cross: C('Go route for the shot if the corner is beaten, then the deep crosser as he clears the linebackers, the dig behind it, the back in the flat.',
    ['cover3', 'cover1', 'cover4_drop', 'cover2_man'], ['tampa2', 'cover1_robber', 'cover3_buzz'],
    'The crosser runs away from man leverage and through the seams between zones at 15-20 yards.',
    'A deep hook or robber defender sitting under the crosser\'s path; it also needs a full drop of protection.'),
  sail: C('Read the flat defender and the corner high to low: go, sail, flat.',
    ['cover3', 'cover3_sky', 'cover3_buzz', 'cover1'], ['cover2', 'cover3_cloud', 'cover6'],
    'A three-level stretch on the sideline: the deep-third corner must take the go, which leaves the sail route in front of him.',
    'A cloud corner sinking under the sail with a safety over the top.'),
  scissors: C('Watch the safety on the two-receiver side: he cannot take both the post and the corner as they cross. The flat is the outlet.',
    ['quarters_match', 'cover2', 'cover6', 'cover1', 'cover2_man'], ['cover3', 'cover3_sky'],
    'Post and corner cross paths: quarters and banjo checks have to switch on the run, man defenders collide.',
    'Three-deep zones keep a defender over each route without having to exchange them.'),
  shallow_cross: C('High-low the linebackers: shallow under them, dig behind them. The go routes are shots; the back is the outlet.',
    ['cover1', 'cover2_man', 'cover3', 'cover2'], ['cover1_robber', 'zone_blitz', 'cover3_buzz'],
    'Against man the shallow outruns its defender across the field; against zone it pulls the hook defenders up for the dig.',
    'A low-hole defender (robber, or a dropping lineman in a zone blitz) sitting in the shallow\'s path.'),
  hank: C('Start on the sit over the ball; if the hook defenders close on it work the curl-flat to the side with the softer flat defender.',
    ['cover3', 'cover3_sky', 'cover4_drop', 'quarters_match'], ['cover2', 'cover2_man', 'cover1'],
    'Five receivers spaced across four or fewer underneath zones: somebody is always in a hole.',
    'Five underneath defenders (Cover 2) can sit on every route, and press man takes away the timing of the curls.'),
  spacing: C('The flat is hot. Otherwise find the hole between underneath defenders, from the snag inward.',
    ['cover3', 'cover3_sky', 'cover4_drop', 'cover1', 'zone_blitz'], ['cover2', 'cover2_man', 'tampa2'],
    'A horizontal stretch at five yards: more short routes than a three-deep zone has underneath defenders, and the ball is out fast.',
    'Five-under coverage or tight man: nothing here beats a defender deep.'),
  hoss_y_juke: C('Take the seam if the safeties leave it. Otherwise the juke on the linebacker, then the hitches under soft corners.',
    ['cover1', 'cover3', 'cover4_drop', 'cover0_blitz', 'cover0'], ['tampa2', 'cover2', 'cover1_robber'],
    'The juke is an option route on a linebacker, the seams attack single-high safeties and the hitches punish off corners.',
    'Hard corners sitting on the hitches with a middle runner on the seams, or a robber waiting on the juke.'),
});

/** Coaching notes for a concept, or null for an unknown / custom play. */
export function conceptNotes(conceptId) {
  return conceptId && Object.prototype.hasOwnProperty.call(CONCEPT_NOTES, conceptId) ? CONCEPT_NOTES[conceptId] : null;
}

/** 'good' | 'tough' | 'neutral': how the concept's rule of thumb rates the given coverage id. */
export function conceptFit(conceptId, coverageId) {
  const n = conceptNotes(conceptId);
  if (!n) return 'neutral';
  if (n.good.indexOf(coverageId) >= 0) return 'good';
  if (n.tough.indexOf(coverageId) >= 0) return 'tough';
  return 'neutral';
}

// ---------------------------------------------------------------------------------------------------------------
// Route thumbnails
// ---------------------------------------------------------------------------------------------------------------

export const THUMB_SIZE = 44;
const THUMB_PAD = 6;

function n1(v) {
  return String(Math.round(v * 10) / 10);
}

/**
 * Geometry of a route drawn in a square box, seen from behind the offense (downfield is up, the offense's left is
 * left). points / alternatives are Route points relative to the start spot.
 * -> { size, start: { x, y }, d (SVG path of the route), alts: [d...], end: { x, y }, arrow (SVG path of the arrowhead) }
 */
export function routeShape(points, alternatives, size) {
  const S = size > 0 ? size : THUMB_SIZE;
  const pts = Array.isArray(points) ? points : [];
  const alts = Array.isArray(alternatives) ? alternatives.filter((a) => Array.isArray(a) && a.length) : [];
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  const grow = (list) => {
    for (let i = 0; i < list.length; i++) {
      const lx = -list[i].dy; // screen-right = the offense's right = -dy
      const ly = list[i].dx;
      if (lx < minX) minX = lx;
      if (lx > maxX) maxX = lx;
      if (ly < minY) minY = ly;
      if (ly > maxY) maxY = ly;
    }
  };
  grow(pts);
  for (let i = 0; i < alts.length; i++) grow(alts[i]);
  const w = Math.max(maxX - minX, 1);
  const hgt = Math.max(maxY - minY, 1);
  const k = (S - 2 * THUMB_PAD) / Math.max(w, hgt);
  const ox = (S - w * k) / 2 - minX * k;
  const oy = S - (S - hgt * k) / 2 + minY * k;
  const X = (q) => ox + -q.dy * k;
  const Y = (q) => oy - q.dx * k;
  const start = { x: ox, y: oy };
  const path = (list) => {
    let d = `M${n1(start.x)} ${n1(start.y)}`;
    for (let i = 0; i < list.length; i++) d += `L${n1(X(list[i]))} ${n1(Y(list[i]))}`;
    return d;
  };
  let end = start;
  let arrow = '';
  if (pts.length) {
    const last = pts[pts.length - 1];
    const prev = pts.length > 1 ? pts[pts.length - 2] : { dx: 0, dy: 0 };
    end = { x: X(last), y: Y(last) };
    const px = pts.length > 1 ? X(prev) : start.x;
    const py = pts.length > 1 ? Y(prev) : start.y;
    let ux = end.x - px;
    let uy = end.y - py;
    const l = Math.hypot(ux, uy);
    if (l > 0.5) {
      ux /= l;
      uy /= l;
      const a = 4.2;
      const b = 2.6;
      arrow = `M${n1(end.x)} ${n1(end.y)}L${n1(end.x - ux * a - uy * b)} ${n1(end.y - uy * a + ux * b)}L${n1(end.x - ux * a + uy * b)} ${n1(end.y - uy * a - ux * b)}Z`;
    }
  }
  return { size: S, start: { x: Math.round(start.x * 10) / 10, y: Math.round(start.y * 10) / 10 }, d: path(pts), alts: alts.slice(1).map(path), end, arrow };
}

// The nominal receivers the library thumbnails are drawn for: a receiver split to the RIGHT of the ball (so "inside"
// is to the left of the picture) and a back offset behind the quarterback.
const THUMB_RECEIVER = Object.freeze({ align: Object.freeze({ dx: -0.5, dy: -10 }), onLine: true });
const THUMB_BACK = Object.freeze({ align: Object.freeze({ dx: -5, dy: -1.6 }), onLine: false });

/** Thumbnail geometry of a library route (see routeShape), or null for an unknown id. */
export function routeThumb(templateId, size) {
  const t = getRouteTemplate(templateId);
  if (!t) return null;
  const who = t.category === 'backfield' ? THUMB_BACK : THUMB_RECEIVER;
  const r = resolveRoute(t.id, who, { ballY: FIELD.CENTER_Y, side: 'R' });
  return routeShape(r.points, r.option ? r.option.alternatives : null, size);
}

/** The route library grouped for the picker: [{ id, label, routes: [{ id, name, hasOption }] }] (all 36 templates). */
export function routeGroups() {
  return ROUTE_CATEGORIES.map((c) => ({
    id: c.id,
    label: c.label,
    routes: ROUTE_TEMPLATES.filter((t) => t.category === c.id).map((t) => ({ id: t.id, name: t.name, hasOption: t.hasOption })),
  })).filter((g) => g.routes.length > 0);
}

/** Plain-English label for an option list value. */
export function labelOf(options, value) {
  for (let i = 0; i < options.length; i++) if (options[i].value === value) return options[i].label;
  return String(value);
}

/** The doc sentence for an option list value ('' when unknown). */
export function docOf(options, value) {
  for (let i = 0; i < options.length; i++) if (options[i].value === value) return options[i].doc || '';
  return '';
}
