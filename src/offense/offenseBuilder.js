// Assembles a complete, contract-shaped `play.offense` from a formation, a personnel grouping and a concept.

import { ballSpotY } from '../core/constants.js';
import { buildAlignment, formationSupports, listFormations, getFormation, receiverNumbering as numberReceivers } from './formations.js';
import { applyConcept } from './concepts.js';
import { checkFormation } from './legality.js';
import { applyMotion } from './motion.js';

export const DEFAULT_OFFENSE = Object.freeze({ formationId: 'gun_trips_r', personnel: '11', conceptId: 'dagger' });

/**
 * Receiver numbering per side, counted outside-in (see formations.receiverNumbering for the full result shape):
 * { L:[ids], R:[ids], backs:[ids], strong, weak, shape, counts, roles:{S1..,W1..,RB,B2}, byId }.
 * opts: { ballY, only, strength }.
 */
export function receiverNumbering(players, opts) {
  return numberReceivers(players, opts);
}

// A balanced set (2x2 with level tight ends) has no passing strength of its own: the formation's declared strength
// breaks the tie, so `gun_y_off_l` is the exact mirror image of `gun_y_off`, concept included.
function declaredStrength(formationId) {
  const f = formationId ? getFormation(formationId) : null;
  return f && (f.strength === 'L' || f.strength === 'R') ? f.strength : undefined;
}

/**
 * buildOffense({ formationId, personnel, conceptId, ballY, losX?, sandbox?, roster?, motion? }) -> play.offense:
 *   { personnel, formationId, conceptId, sandbox, players: OffPlayer[11], protection: { scheme, notes }, qb: {...} }
 * ballY: field y, or 'L' | 'M' | 'R' (hash / middle). conceptId null -> alignment only (everyone but the QB blocks,
 * empty progression). motion: { playerId, type, snapOnMotion? } applied after the concept.
 * If the formation does not support the grouping, the first formation that does is used instead (never throws for that).
 */
export function buildOffense(spec) {
  const s = spec || {};
  const personnel = s.personnel === undefined || s.personnel === null ? DEFAULT_OFFENSE.personnel : String(s.personnel);
  let formationId = s.formationId || DEFAULT_OFFENSE.formationId;
  if (!formationSupports(formationId, personnel)) {
    const options = listFormations(personnel);
    if (options.length === 0) throw new Error(`No formation supports ${personnel} personnel`);
    formationId = options[0].id;
  }
  const ballY = ballSpotY(s.ballY === undefined || s.ballY === null ? 'M' : s.ballY);
  const aligned = buildAlignment(formationId, personnel, { ballY, roster: s.roster });
  const conceptId = s.conceptId === undefined ? DEFAULT_OFFENSE.conceptId : s.conceptId;
  let players = aligned;
  let qb = { dropType: 'gun_3', progressionMode: 'pure', progression: [], aggressiveness: 0.5, riskTolerance: 0.5, minSeparation: 1.5, anticipation: 0.5 };
  let protection = { scheme: 'man', notes: '' };
  let appliedId = null;
  if (conceptId) {
    const r = applyConcept(aligned, conceptId, { ballY, losX: s.losX, tieStrength: declaredStrength(formationId) });
    players = r.players;
    qb = r.qb;
    protection = r.protection;
    appliedId = r.conceptId;
  } else {
    players = aligned.map((p) => (p.pos === 'QB' || p.pos === 'OL' ? p : { ...p, role: 'block', block: { rule: 'auto' } }));
  }
  if (s.motion && s.motion.playerId && s.motion.type) {
    players = applyMotion(players, s.motion.playerId, s.motion.type, { ballY, snapOnMotion: s.motion.snapOnMotion, to: s.motion.to });
  }
  return { personnel, formationId, conceptId: appliedId, sandbox: !!s.sandbox, players, protection, qb };
}

/** The demonstration offense: 11 personnel, Shotgun Trips Right, Dagger. */
export function defaultOffense(opts) {
  return buildOffense({ ...DEFAULT_OFFENSE, ...(opts || {}) });
}

/** Re-apply a (different) concept to an existing offense object, keeping its players' alignments and attributes. New object. */
export function setConcept(offense, conceptId, ctx) {
  const c = ctx || {};
  const r = applyConcept(offense.players, conceptId, c.tieStrength ? c : { ...c, tieStrength: declaredStrength(offense.formationId) });
  return { ...offense, conceptId: r.conceptId, players: r.players, protection: r.protection, qb: { ...offense.qb, dropType: r.qb.dropType, progressionMode: r.qb.progressionMode, progression: r.qb.progression } };
}

/** Legality of an offense object (honours offense.sandbox). ctx: { ballY }. */
export function checkOffense(offense, ctx) {
  return checkFormation(offense.players, { sandbox: !!offense.sandbox, ballY: ctx && typeof ctx.ballY === 'number' ? ctx.ballY : undefined });
}
