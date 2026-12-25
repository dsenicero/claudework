// GRIDIRON LAB - the starter playbook (feature "playbook"). Pure, no DOM.
//
// Seventeen ready-made plays: the demo (11 personnel Shotgun Trips Right, Dagger vs Nickel Cover 3) and one play for
// each of the 16 preset concepts. Nothing is drawn by hand: every play is `buildPlay(spec)` - the same formation,
// concept and coverage libraries the editor uses - so a starter play is exactly what you would get by picking the
// same three things in the toolbar. They are built on demand and never stored (a stored play is about 17,000
// characters; keeping them out of localStorage leaves the room for the user's own plays).

import { buildPlay, defaultPlay } from '../../../offense/playbuilder.js';
import { getConcept } from '../../../offense/concepts.js';
import { autoPlayName } from '../../store.js';

/** One starter play per concept: [conceptId, formationId, defense personnel, coverageId]. All 11 personnel. */
const CONCEPT_SPECS = Object.freeze([
  ['dagger', 'gun_2x2', 'nickel', 'quarters_match'],
  ['mesh', 'gun_2x2', 'nickel', 'cover1'],
  ['flood', 'gun_trips_r', 'nickel', 'cover3_sky'],
  ['smash', 'gun_2x2', 'nickel', 'cover2'],
  ['four_verticals', 'gun_spread', 'dime', 'cover3'],
  ['stick', 'gun_trips_r', 'nickel', 'cover2'],
  ['drive', 'gun_bunch_r', 'nickel', 'cover1_robber'],
  ['levels', 'gun_trips_l', 'nickel', 'tampa2'],
  ['mills', 'gun_2x2', 'nickel', 'quarters_match'],
  ['y_cross', 'gun_y_off', 'nickel', 'cover3_buzz'],
  ['sail', 'singleback', '43', 'cover3'],
  ['scissors', 'gun_bunch_r', 'nickel', 'cover4_drop'],
  ['shallow_cross', 'gun_tight', 'nickel', 'cover2_man'],
  ['hank', 'gun_2x2', 'nickel', 'cover6'],
  ['spacing', 'gun_empty', 'nickel', 'cover3'],
  ['hoss_y_juke', 'gun_empty', 'dime', 'cover0_blitz'],
]);

export const STARTER_DEMO_ID = 'starter-demo';

function specFor(row) {
  return { formationId: row[1], personnel: '11', conceptId: row[0], defense: { personnel: row[2], coverageId: row[3] } };
}

/** [{ id, conceptId, demo, spec }] - 17 items, the demo first. */
export const STARTER_PLAYS = Object.freeze([
  Object.freeze({ id: STARTER_DEMO_ID, conceptId: 'dagger', demo: true, spec: null }),
].concat(CONCEPT_SPECS.map((row) => Object.freeze({ id: `starter-${row[0]}`, conceptId: row[0], demo: false, spec: Object.freeze(specFor(row)) }))));

const cache = {};

/** The PlayConfig of a starter play (built once per session, a fresh object the caller may hand to setPlay). */
export function buildStarterPlay(id) {
  const item = STARTER_PLAYS.find((s) => s.id === id);
  if (!item) return null;
  if (!cache[id]) {
    let play;
    if (item.demo) play = defaultPlay();
    else {
      play = buildPlay({ ...item.spec, defense: { ...item.spec.defense } });
      play.name = autoPlayName(play);
    }
    cache[id] = play;
  }
  return cache[id];
}

/** What the concept is for, in the concept library's own words ('' when it has no description). */
export function starterBlurb(id) {
  const item = STARTER_PLAYS.find((s) => s.id === id);
  if (!item) return '';
  const c = getConcept(item.conceptId);
  const doc = c && typeof c.doc === 'string' ? c.doc : '';
  return item.demo ? `The demo play. ${doc}`.trim() : doc;
}
