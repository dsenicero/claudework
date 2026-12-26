// Coverage library: turns personnel + front + coverage + the OFFENSIVE ALIGNMENT into one contract Assignment per
// defender. Roles ("deep third", "curl-flat", "hook" ...) are mapped onto whoever the package has available, so
// every coverage works with every personnel group. Nothing here reads offensive routes. See docs/COVERAGES.md.

import { FIELD, sideSign, otherSide, ballSpotY } from '../core/constants.js';
import { clamp } from '../core/vec.js';
import { unitOf, getPackage, syncRoster, rosterMatches, buildRoster } from './personnel.js';
import { analyseOffense, manTargets, findEligible } from './numbering.js';
import { alignFront, rushAssignment, openLane, getFront } from './fronts.js';
import { makeZone, zoneGeometry, zoneLabel, zoneFamily, isDeepZone, resolveZoneParams, ZONE_IDS } from './zones.js';
import { alignDefense, homeSides, COVERAGE_SHELLS, getDisguise } from './alignment.js';

// ---------------------------------------------------------------------------------------------------------------
// Role suitability (lower = better). Type keys: CB, NB, FS, SS, S (other safeties), MIKE, ILB, OLB, DL.
// ---------------------------------------------------------------------------------------------------------------

const COST = {
  deepOut: { CB: 0, NB: 3, S: 4, FS: 4, SS: 4, ILB: 9, OLB: 9, MIKE: 9 },
  deepMid: { FS: 0, S: 1, SS: 2, NB: 4, CB: 5, ILB: 8, MIKE: 8, OLB: 9 },
  deepHalf: { FS: 0, SS: 0, S: 1, CB: 3, NB: 4, ILB: 8, MIKE: 9, OLB: 9 },
  flatCorner: { CB: 0, NB: 2, S: 4, SS: 4, FS: 5, OLB: 6, ILB: 7, MIKE: 8 },
  apex: { NB: 0, S: 0.5, SS: 1, OLB: 1.5, ILB: 3, FS: 4, MIKE: 4, CB: 4 },
  apexWeak: { SS: 0, NB: 0.25, S: 0.5, OLB: 1, ILB: 2, MIKE: 3.5, FS: 4, CB: 4 },
  underWeak: { NB: 0.25, OLB: 1, ILB: 2, S: 2.5, SS: 3, MIKE: 3.5, FS: 4, CB: 4 },
  downSafety: { SS: 0, S: 1, FS: 3, NB: 4, OLB: 5, ILB: 5, MIKE: 6, CB: 7 },
  hook: { ILB: 0, MIKE: 0.5, OLB: 1, S: 3, SS: 3, NB: 3.5, FS: 5, CB: 6 },
  middle: { MIKE: 0, ILB: 1, OLB: 2, S: 3, SS: 3.5, NB: 4, FS: 5, CB: 6 },
  blitz: { NB: 0, OLB: 0.5, MIKE: 1, ILB: 1.5, SS: 2.5, S: 2.5, CB: 5, FS: 6 },
  edgeRush: { OLB: 0, ILB: 3, MIKE: 3.5, NB: 4, SS: 5, S: 5, CB: 8, FS: 8 },
  spy: { MIKE: 0, ILB: 0.5, OLB: 1, SS: 2, S: 2, NB: 3, FS: 4, CB: 6 },
};

const MAN_COST = {
  wide: { CB: 0, NB: 2, S: 4, SS: 4, FS: 4, OLB: 7, ILB: 8, MIKE: 8.5 },
  slot: { NB: 0, S: 1.5, CB: 2, SS: 2, FS: 2.5, OLB: 4, ILB: 5, MIKE: 6 },
  te: { SS: 1, S: 1, OLB: 1.5, NB: 2.5, ILB: 2.5, FS: 3, MIKE: 3.5, CB: 5 },
  back: { ILB: 1, OLB: 1.5, MIKE: 2, SS: 2.5, S: 2.5, NB: 3.5, FS: 4, CB: 7 },
};

function typeKey(p) {
  const u = unitOf(p);
  if (u === 'DL') return 'DL';
  if (p.id === 'FS' || p.id === 'SS' || p.id === 'MIKE') return p.id;
  if (p.pos === 'CB' || p.pos === 'NB' || p.pos === 'S' || p.pos === 'ILB' || p.pos === 'OLB') return p.pos;
  return u === 'LB' ? 'ILB' : 'S';
}

function tableCost(table, p) {
  const v = table[typeKey(p)];
  return v === undefined ? 20 : v;
}

// ---------------------------------------------------------------------------------------------------------------
// Assignment context
// ---------------------------------------------------------------------------------------------------------------

function numOr(v, d) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function pressNum(v) {
  if (v === true) return 1;
  return clamp(numOr(v, 0), 0, 1);
}

function makeCtx(defPlayers, analysis, opts) {
  const o = opts || {};
  const players = Array.isArray(defPlayers) ? defPlayers.filter(Boolean) : [];
  const ballY = numOr(o.ballY, FIELD.CENTER_Y);
  const an = analysis || analyseOffense([], { ballY });
  const frontId = getFront(o.frontId, o.fallbackFront).id;
  const ctx = {
    players, an, o, ballY,
    strong: an.passStrength, weak: otherSide(an.passStrength),
    sides: homeSides(players, an),
    fr: o.front || alignFront(players, an, frontId),
    zctx: { ballY, losX: numOr(o.losX, null), analysis: an, resolvedZoneParams: resolveZoneParams(o.zoneParams) },
    cushion: clamp(numOr(o.cushion, 7), 1, 15),
    press: pressNum(o.pressLevel),
    out: {}, avail: [], lanes: {}, dl: [],
  };
  for (const p of players) {
    if (unitOf(p) === 'DL') ctx.dl.push(p);
    else ctx.avail.push(p);
  }
  return ctx;
}

function sidePen(ctx, p, side) {
  if (side === 'M' || side === undefined || side === null) return 0;
  const h = ctx.sides[p.id];
  return h === side ? 0 : h === 'M' || h === undefined ? 0.5 : 1.5;
}

/** Remove and return the best available defender for a cost function (ties: roster order), or null. */
function take(ctx, costFn) {
  let best = -1;
  let bestC = Infinity;
  for (let i = 0; i < ctx.avail.length; i++) {
    const c = costFn(ctx.avail[i]);
    if (c < bestC) { bestC = c; best = i; }
  }
  if (best < 0) return null;
  return ctx.avail.splice(best, 1)[0];
}

function takeId(ctx, id) {
  for (let i = 0; i < ctx.avail.length; i++) if (ctx.avail[i].id === id) return ctx.avail.splice(i, 1)[0];
  return null;
}

function Z(ctx, zoneId) {
  return makeZone(zoneId, ctx.zctx);
}

/** Fill one zone role. `side` (for the side preference) defaults to the zone's own side. */
function zoneRole(ctx, costKey, zoneId, side) {
  const g = Z(ctx, zoneId);
  const sd = side === undefined ? (/_L$/.test(zoneId) ? 'L' : /_R$/.test(zoneId) ? 'R' : 'M') : side;
  const p = take(ctx, (q) => tableCost(COST[costKey], q) + sidePen(ctx, q, sd));
  if (p) ctx.out[p.id] = g;
  return p;
}

// --- rush ------------------------------------------------------------------------------------------------------

function laneFor(ctx, p, sideHint) {
  let side = sideHint || ctx.sides[p.id];
  if (side !== 'L' && side !== 'R') {
    // middle players alternate, starting to the passing strength
    side = ctx.midFlip ? ctx.weak : ctx.strong;
    ctx.midFlip = !ctx.midFlip;
  }
  const os = otherSide(side);
  const order = unitOf(p) === 'LB' && p.pos !== 'OLB' ? ['A', 'B', 'C', 'edge'] : ['edge', 'C', 'B', 'A'];
  const prefs = [];
  for (const g of order) prefs.push(g + '_' + side);
  for (const g of order) prefs.push(g + '_' + os);
  const lane = openLane(prefs, ctx.lanes);
  ctx.lanes[lane] = true;
  return lane;
}

/** All down linemen rush their front lane (except ids in `skip`). */
function rushLine(ctx, skip) {
  for (const p of ctx.dl) {
    if (skip && skip[p.id]) continue;
    const spot = ctx.fr.spots[p.id];
    if (spot) {
      ctx.out[p.id] = rushAssignment(spot);
      ctx.lanes[spot.lane] = true;
    } else {
      ctx.out[p.id] = { type: 'rush', lane: laneFor(ctx, p), delay: 0, move: 'auto' };
    }
  }
}

/** Number of rushers a normal (non-pressure) coverage sends: every lineman; three-man lines add an edge backer. */
function baseRushCount(ctx) {
  const n = ctx.dl.length;
  if (Number.isFinite(ctx.o.rushers)) return clamp(Math.round(ctx.o.rushers), n, 8);
  if (n >= 4) return n;
  const hasOlb = ctx.avail.some((p) => p.pos === 'OLB');
  return hasOlb || n < 3 ? 4 : 3;
}

/** Send second-level rushers until `total` players rush. A walked-up edge keeps his front lane as a plain 'rush'. */
function addRushers(ctx, total, costKey, asBlitz) {
  let have = 0;
  for (const id of Object.keys(ctx.out)) if (isRusher(ctx.out[id])) have++;
  while (have < total && ctx.avail.length > 0) {
    const p = take(ctx, (q) => {
      const spot = ctx.fr.spots[q.id];
      const pref = Array.isArray(ctx.o.blitzers) && ctx.o.blitzers.indexOf(q.id) >= 0 ? -10 : 0;
      return tableCost(COST[costKey], q) + (spot ? -0.75 : 0) + (q.id === 'JACK' ? -0.5 : 0) + pref
        + (costKey === 'blitz' ? sidePen(ctx, q, ctx.strong) * 0.4 : 0);
    });
    const spot = ctx.fr.spots[p.id];
    let lane;
    if (spot && !ctx.lanes[spot.lane]) { lane = spot.lane; ctx.lanes[lane] = true; } else lane = laneFor(ctx, p, spot ? spot.side : undefined);
    if (asBlitz) ctx.out[p.id] = { type: 'blitz', lane, delay: 0 };
    else {
      ctx.out[p.id] = { type: 'rush', lane, delay: 0, move: 'auto' };
      if (/^edge/.test(lane)) ctx.out[p.id].contain = true;
    }
    have++;
  }
}

function baseRush(ctx) {
  rushLine(ctx);
  addRushers(ctx, baseRushCount(ctx), 'edgeRush', false);
}

// --- man -------------------------------------------------------------------------------------------------------

/**
 * Man-match the available defenders to `targets` (priority order) by alignment.
 * style: { technique:'off'|'trail', lev:'inside'|'outside'|'head', forceLev?, basePress? (0..1) }
 */
function assignMan(ctx, targets, style) {
  const press = Math.max(ctx.press, style.basePress || 0);
  for (const rec of targets) {
    if (ctx.avail.length === 0) break;
    const kind = rec.isBack ? 'back' : rec.kind;
    const side = rec.side === 'L' || rec.side === 'R' ? rec.side : null;
    const p = take(ctx, (q) => tableCost(MAN_COST[kind], q) + (kind === 'back' || !side ? 0 : sidePen(ctx, q, side) * 0.75));
    const u = unitOf(p);
    const corner = p.pos === 'CB' && kind === 'wide';
    let technique = style.technique;
    if (!rec.isBack && ((corner && press >= 0.5) || press >= 0.9)) {
      technique = 'press';
    }
    let leverage = rec.isBack ? 'head' : style.lev;
    if (corner && !style.forceLev && (ctx.o.cornerLeverage === 'inside' || ctx.o.cornerLeverage === 'outside' || ctx.o.cornerLeverage === 'head')) {
      leverage = ctx.o.cornerLeverage;
    }
    let cushion;
    if (technique === 'press') cushion = 1;
    else if (rec.isBack) cushion = u === 'LB' ? 4.5 : 6;
    else if (u === 'LB') cushion = 4.5;
    else if (p.pos === 'S') cushion = kind === 'wide' ? ctx.cushion : 7;
    else if (kind === 'wide') cushion = technique === 'trail' ? Math.min(ctx.cushion, 4) : ctx.cushion;
    else cushion = technique === 'trail' ? 4 : Math.min(ctx.cushion, 5);
    ctx.out[p.id] = { type: 'man', targetId: rec.id, technique, leverage, cushion };
  }
}

// --- leftovers -------------------------------------------------------------------------------------------------

/** Give every defender still unassigned the next extra role; after the list runs out they spy the QB. */
function extras(ctx, list) {
  let i = 0;
  while (ctx.avail.length > 0) {
    const role = i < list.length ? list[i] : 'spy';
    i++;
    if (role === 'spy') {
      const p = take(ctx, (q) => tableCost(COST.spy, q));
      ctx.out[p.id] = { type: 'spy', targetId: 'QB', depth: unitOf(p) === 'DB' ? 8 : 5 };
    } else if (role === 'double') {
      const rec = ctx.an.receivers[ctx.strong][0] || ctx.an.receivers[ctx.weak][0];
      const p = take(ctx, (q) => tableCost(COST.deepHalf, q));
      if (rec) ctx.out[p.id] = { type: 'double', targetId: rec.id, role: 'over' };
      else ctx.out[p.id] = Z(ctx, 'robber');
    } else {
      const key = role === 'middle_hook' ? 'middle' : role === 'robber' ? 'downSafety' : zoneFamily(role) === 'curlFlat' ? 'apex' : 'hook';
      zoneRole(ctx, key, role);
    }
  }
  // linemen that no rule covered (custom packages only) rush
  for (const p of ctx.players) {
    if (!ctx.out[p.id]) ctx.out[p.id] = { type: 'rush', lane: laneFor(ctx, p), delay: 0, move: 'auto' };
  }
  finalizeContain(ctx);
  return ctx.out;
}

const GAP_RANK = { A: 0, B: 1, C: 2, edge: 3 };

/**
 * Once the real rushers are known, the outermost rusher on each side owns contain: a C-gap rusher with nobody
 * outside him widens to the edge lane (the walked-up backer outside him may have dropped into coverage).
 */
function finalizeContain(ctx) {
  for (const side of ['L', 'R']) {
    let outer = null;
    let rank = -1;
    for (const p of ctx.players) {
      const a = ctx.out[p.id];
      if (!isRusher(a)) continue;
      const parts = String(a.lane).split('_');
      if (parts[1] !== side) continue;
      if (a.type === 'rush' && a.contain) delete a.contain;
      if (GAP_RANK[parts[0]] > rank) { rank = GAP_RANK[parts[0]]; outer = a; }
    }
    if (!outer || rank < 2) continue;
    if (outer.type === 'rush') {
      outer.lane = 'edge_' + side;
      outer.contain = true;
    }
  }
}

function zs(base, side) {
  return base + '_' + side;
}

// ---------------------------------------------------------------------------------------------------------------
// Coverage rule sets
// ---------------------------------------------------------------------------------------------------------------

function assignCover3(ctx, variant) {
  const S = ctx.strong;
  const W = ctx.weak;
  baseRush(ctx);
  if (variant === 'cloud') {
    zoneRole(ctx, 'flatCorner', zs('hard_flat', S));
    zoneRole(ctx, 'deepOut', zs('deep_third', W));
    zoneRole(ctx, 'deepMid', 'deep_third_M');
    zoneRole(ctx, 'deepHalf', zs('deep_third', S));
    zoneRole(ctx, 'apex', zs('hook_curl', S));
    zoneRole(ctx, 'middle', 'middle_hook');
    zoneRole(ctx, 'underWeak', zs('curl_flat', W));
    return extras(ctx, [zs('hook', W), 'robber']);
  }
  zoneRole(ctx, 'deepOut', 'deep_third_L');
  zoneRole(ctx, 'deepOut', 'deep_third_R');
  zoneRole(ctx, 'deepMid', 'deep_third_M');
  if (variant === 'sky') {
    zoneRole(ctx, 'downSafety', zs('flat', S), S);
    zoneRole(ctx, 'apex', zs('hook_curl', S));
    zoneRole(ctx, 'underWeak', zs('curl_flat', W));
    zoneRole(ctx, 'middle', 'middle_hook');
    return extras(ctx, [zs('hook', W), 'robber']);
  }
  if (variant === 'buzz') {
    zoneRole(ctx, 'downSafety', zs('hook', S), 'M');
    zoneRole(ctx, 'apex', zs('curl_flat', S));
    zoneRole(ctx, 'underWeak', zs('curl_flat', W));
    zoneRole(ctx, 'hook', zs('hook', W));
    return extras(ctx, ['middle_hook', 'robber']);
  }
  zoneRole(ctx, 'apex', zs('curl_flat', S));
  // the down safety has no side preference here: in base he is already used, in nickel he rotates weak
  {
    const g = Z(ctx, zs('curl_flat', W));
    const p = take(ctx, (q) => tableCost(COST.apexWeak, q) + (typeKey(q) === 'SS' ? 0 : sidePen(ctx, q, W)));
    if (p) ctx.out[p.id] = g;
  }
  zoneRole(ctx, 'hook', zs('hook', S));
  zoneRole(ctx, 'hook', zs('hook', W));
  return extras(ctx, ['middle_hook', 'robber']);
}

function assignCover2(ctx, tampa) {
  const S = ctx.strong;
  const W = ctx.weak;
  baseRush(ctx);
  zoneRole(ctx, 'deepHalf', 'deep_half_L');
  zoneRole(ctx, 'deepHalf', 'deep_half_R');
  zoneRole(ctx, 'flatCorner', 'hard_flat_L');
  zoneRole(ctx, 'flatCorner', 'hard_flat_R');
  zoneRole(ctx, 'middle', tampa ? 'tampa_middle' : 'middle_hook');
  zoneRole(ctx, 'apex', zs('hook_curl', S));
  zoneRole(ctx, 'underWeak', zs('hook_curl', W));
  return extras(ctx, tampa ? ['middle_hook', 'robber'] : ['robber']);
}

function assignCover4Drop(ctx) {
  const S = ctx.strong;
  const W = ctx.weak;
  baseRush(ctx);
  zoneRole(ctx, 'deepOut', 'deep_quarter_1', 'L');
  zoneRole(ctx, 'deepOut', 'deep_quarter_4', 'R');
  zoneRole(ctx, 'deepHalf', 'deep_quarter_2', 'L');
  zoneRole(ctx, 'deepHalf', 'deep_quarter_3', 'R');
  zoneRole(ctx, 'middle', 'middle_hook');
  zoneRole(ctx, 'apex', zs('curl_flat', S));
  zoneRole(ctx, 'underWeak', zs('curl_flat', W));
  return extras(ctx, ['robber']);
}

function matchRole(ctx, costKey, rule, side, zoneId, extra) {
  const g = zoneGeometry(zoneId, ctx.zctx);
  const p = take(ctx, (q) => tableCost(COST[costKey], q) + sidePen(ctx, q, rule === 'q_hook' ? 'M' : side));
  if (!p) return null;
  const a = { type: 'match', rule, side, landmark: g.landmark, zone: zoneId };
  if (extra) Object.assign(a, extra);
  const mp = ctx.o.matchParams || ctx.o.match;
  if (mp && typeof mp === 'object') {
    const params = {};
    for (const k of ['carryDepth', 'underDepth', 'carryTo', 'commDelay']) if (Number.isFinite(mp[k])) params[k] = mp[k];
    if (Object.keys(params).length > 0) a.params = params;
  }
  ctx.out[p.id] = a;
  return p;
}

/** Base zone of the weak apex in the Quarters solo check (3x1, weak corner MEG): the weak hook, not a second man under #1. */
export const SOLO_WEAK_APEX_ZONE = 'hook';

function assignQuartersMatch(ctx) {
  const S = ctx.strong;
  const W = ctx.weak;
  baseRush(ctx);
  const mp = ctx.o.matchParams || ctx.o.match || {};
  const tech = mp.cornerTechnique === 'MEG' ? 'MEG' : 'MOD';
  // versus 3x1 the weak corner is locked on the single receiver (MEG) and the weak safety can poach #3
  const trips = ctx.an.isTrips && ctx.an.counts[W] <= 1;
  const techOf = (side) => (trips && side === W ? 'MEG' : tech);
  const callOf = (side) => (trips ? (side === W ? 'solo' : 'stress') : 'base');
  matchRole(ctx, 'deepOut', 'q_corner', 'L', 'deep_quarter_1', { technique: techOf('L'), call: callOf('L') });
  matchRole(ctx, 'deepOut', 'q_corner', 'R', 'deep_quarter_4', { technique: techOf('R'), call: callOf('R') });
  matchRole(ctx, 'deepHalf', 'q_safety', 'L', 'deep_quarter_2', { call: callOf('L') });
  matchRole(ctx, 'deepHalf', 'q_safety', 'R', 'deep_quarter_3', { call: callOf('R') });
  matchRole(ctx, 'middle', 'q_hook', S, 'middle_hook', { call: callOf(S) });
  matchRole(ctx, 'apex', 'q_apex', S, zs('curl_flat', S), { call: callOf(S) });
  // Solo check (3x1): the weak corner is already locked on the single receiver, so a curl-flat drop under him would
  // put two defenders on one route and nobody in the weak hook, where the back and the first crosser arrive. The
  // weak apex with no #2 plays the weak HOOK ("final 3": the back or the first crosser); his rule set is unchanged.
  matchRole(ctx, 'underWeak', 'q_apex', W, zs(trips ? SOLO_WEAK_APEX_ZONE : 'curl_flat', W), { call: callOf(W) });
  return extras(ctx, ['robber']);
}

function assignCover6(ctx) {
  const S = ctx.strong;
  const W = ctx.weak;
  baseRush(ctx);
  // quarters to the passing strength, a deep half + cloud corner to the weak side
  zoneRole(ctx, 'deepOut', S === 'L' ? 'deep_quarter_1' : 'deep_quarter_4', S);
  zoneRole(ctx, 'deepHalf', zs('deep_half', W));
  zoneRole(ctx, 'deepHalf', S === 'L' ? 'deep_quarter_2' : 'deep_quarter_3', S);
  zoneRole(ctx, 'flatCorner', zs('hard_flat', W));
  zoneRole(ctx, 'middle', 'middle_hook');
  zoneRole(ctx, 'apex', zs('curl_flat', S));
  zoneRole(ctx, 'underWeak', zs('hook_curl', W));
  return extras(ctx, ['robber']);
}

function assignCover1(ctx, robber) {
  baseRush(ctx);
  zoneRole(ctx, 'deepMid', 'deep_third_M');
  if (robber) zoneRole(ctx, 'downSafety', 'robber');
  assignMan(ctx, manTargets(ctx.an), { technique: 'off', lev: 'outside' });
  return extras(ctx, ['middle_hook', 'double', 'spy']);
}

function assignCover2Man(ctx) {
  baseRush(ctx);
  zoneRole(ctx, 'deepHalf', 'deep_half_L');
  zoneRole(ctx, 'deepHalf', 'deep_half_R');
  assignMan(ctx, manTargets(ctx.an), { technique: 'trail', lev: 'inside', forceLev: true });
  return extras(ctx, ['middle_hook', 'spy']);
}

function reserveBlitzers(ctx) {
  // user-named blitzers are taken out of the man pool first (only while enough cover men remain)
  const picked = [];
  if (!Array.isArray(ctx.o.blitzers)) return picked;
  const need = Math.min(manTargets(ctx.an).length, ctx.avail.length);
  for (const id of ctx.o.blitzers) {
    if (ctx.avail.length <= need) break;
    const p = takeId(ctx, id);
    if (p) picked.push(p);
  }
  return picked;
}

function assignCover0(ctx) {
  // five rush, five man, one low "rat" spying the quarterback: no deep help
  rushLine(ctx);
  const held = reserveBlitzers(ctx);
  assignMan(ctx, manTargets(ctx.an), { technique: 'off', lev: 'inside', forceLev: true });
  for (const p of held) ctx.avail.push(p);
  addRushers(ctx, Math.max(5, ctx.dl.length), 'blitz', true);
  return extras(ctx, ['spy', 'double', 'spy']);
}

function assignCover0Blitz(ctx) {
  // press man on every eligible, everybody else comes
  rushLine(ctx);
  const held = reserveBlitzers(ctx);
  assignMan(ctx, manTargets(ctx.an), { technique: 'off', lev: 'inside', forceLev: true, basePress: 1 });
  for (const p of held) ctx.avail.push(p);
  const want = Number.isFinite(ctx.o.rushers) ? clamp(Math.round(ctx.o.rushers), ctx.dl.length, 8) : 7;
  addRushers(ctx, Math.max(want, ctx.dl.length), 'blitz', true);
  return extras(ctx, ['spy', 'double']);
}

function assignZoneBlitz(ctx) {
  const S = ctx.strong;
  const W = ctx.weak;
  // the dropper: the lineman furthest outside on the side away from the pressure (an end when possible)
  let dropper = null;
  if (ctx.dl.length >= 2) {
    let bestScore = -Infinity;
    for (const p of ctx.dl) {
      const spot = ctx.fr.spots[p.id];
      if (!spot) continue;
      const score = (spot.side === W ? 10 : 0) + sideSign(W) * spot.dy + (p.pos === 'DE' ? 3 : 0);
      if (score > bestScore) { bestScore = score; dropper = p; }
    }
  }
  const skip = {};
  if (dropper) skip[dropper.id] = true;
  rushLine(ctx, skip);
  zoneRole(ctx, 'deepOut', 'deep_third_L');
  zoneRole(ctx, 'deepOut', 'deep_third_R');
  zoneRole(ctx, 'deepMid', 'deep_third_M');
  // overload the passing strength with second-level rushers
  const lineRush = ctx.dl.length - (dropper ? 1 : 0);
  const reserveUnder = dropper ? 2 : 3;
  const canSend = Math.max(0, ctx.avail.length - reserveUnder);
  addRushers(ctx, lineRush + Math.min(Math.max(0, 5 - lineRush), canSend), 'blitz', true);
  zoneRole(ctx, 'apex', zs('curl_flat', S));
  zoneRole(ctx, 'middle', 'middle_hook');
  if (dropper) {
    ctx.out[dropper.id] = Z(ctx, zs('hook', W));
    ctx.out[dropper.id].fromLine = true;
  } else {
    zoneRole(ctx, 'hook', zs('hook', W));
  }
  return extras(ctx, [zs('curl_flat', W), 'robber']);
}

// ---------------------------------------------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------------------------------------------

function cov(id, label, family, description, ruleDoc, fn) {
  return Object.freeze({
    id, label, family, shell: COVERAGE_SHELLS[id], description, ruleDoc,
    // assign(defPlayers, offenseAnalysis, opts) -> {[defId]: Assignment} for all defenders
    assign: (defPlayers, offenseAnalysis, opts) => fn(makeCtx(defPlayers, offenseAnalysis, opts)),
  });
}

/**
 * The coverage library. `family`: 'man' | 'zone' | 'match' | 'pressure'. `shell` is the natural pre-snap picture.
 * assign opts: { frontId, cushion, cornerLeverage, pressLevel, ballY, losX, zoneParams, rushers?, blitzers?: [defId],
 *                matchParams?: {carryDepth, underDepth, carryTo, commDelay, cornerTechnique:'MOD'|'MEG'} }
 */
export const COVERAGES = Object.freeze([
  cov('cover0', 'Cover 0', 'man', 'Man coverage with no deep safety: five rush, five man, one low rat.',
    'Rush: every down lineman plus second-level blitzers to make five. Coverage: the five eligibles are manned by alignment '
    + '(corners on the #1s, nickel on the slot, safety / backer on the tight end and the back) from inside leverage, because '
    + 'nobody is deep. The one defender left over spies the quarterback as a low rat. No deep zone exists.',
    assignCover0),
  cov('cover1', 'Cover 1', 'man', 'Man-free: man across with one deep middle safety and a low-hole helper.',
    'Rush four. The free safety plays the deep middle third. Five defenders man the five eligibles by alignment; corners use '
    + 'the called leverage (default outside, funnelling to the post safety and the hole), slot and tight-end defenders play '
    + 'outside leverage. The remaining underneath defender (normally the MIKE) plays the low hole (middle hook), walling '
    + 'crossers and helping on in-breakers.',
    (c) => assignCover1(c, false)),
  cov('cover1_robber', 'Cover 1 Robber', 'man', 'Man-free with a safety robbing the intermediate middle.',
    'Rush four. Free safety deep middle. The strong safety drops down as the robber: a zone at 8-10 yd over the ball reading '
    + 'the quarterback, jumping digs and crossers. The other five man the eligibles by alignment (a linebacker replaces the '
    + 'safety in the matchups). An extra defender, if the package has one, plays the low hole.',
    (c) => assignCover1(c, true)),
  cov('cover2', 'Cover 2', 'zone', 'Two deep halves, five underneath: cloud corners in the hard flats.',
    'Rush four. Safeties: deep halves, landmarks 2 yd outside the hashes. Corners: hard flat (jam #1, squat at 5 yd, sink '
    + 'under the corner route). Three underneath: hook-curl to each side and the MIKE in the middle hook at 10-12 yd. The '
    + 'deep middle between the safeties is the known void.',
    (c) => assignCover2(c, false)),
  cov('cover2_man', 'Cover 2 Man', 'man', 'Two deep halves over five-man trail coverage.',
    'Rush four. Safeties: deep halves. Five underneath defenders man the eligibles by alignment using trail technique '
    + '(inside and underneath the receiver, forced leverage inside) because there is deep help over the top on both sides. '
    + 'An extra defender plays the low hole.',
    assignCover2Man),
  cov('tampa2', 'Tampa 2', 'zone', 'Cover 2 with the MIKE running the deep middle.',
    'Same as Cover 2 for the safeties (deep halves), corners (hard flats) and the two hook-curl defenders. The MIKE does NOT '
    + 'sit in the middle hook: he opens to the passing strength and carries the deep middle to a landmark about 20 yd deep '
    + '(zone tampa_middle, 13-27 yd), closing the hole between the safeties and turning the coverage into a three-deep look '
    + 'after the snap. The cost is the vacated short middle.',
    (c) => assignCover2(c, true)),
  cov('cover3', 'Cover 3', 'zone', 'Three deep, four under. Default rotation: Sky (a safety is the fourth underneath defender).',
    'Rush four. Corners: deep outside thirds. Free safety: deep middle third. Underneath: curl-flat to each side and two '
    + 'hooks. Base personnel: the strong safety rotates down to the strong curl-flat (Sky), SAM strong hook, MIKE weak hook, '
    + 'WILL weak curl-flat. Nickel: the nickel takes the strong curl-flat over the slot and the strong safety rotates down '
    + 'weak. Cloud (corner in the flat, safety deep third over him) is available as cover3_cloud.',
    (c) => assignCover3(c, 'base')),
  cov('cover3_buzz', 'Cover 3 Buzz', 'zone', 'Three deep; the safety rotates down INSIDE to the hook.',
    'Rush four. Three deep as Cover 3. The strong safety buzzes down to the strong hook (inside the apex defender), reading '
    + 'the quarterback and robbing in-breakers; the apex defenders (nickel / SAM strong, WILL weak) widen to the curl-flats; '
    + 'the remaining linebacker takes the weak hook.',
    (c) => assignCover3(c, 'buzz')),
  cov('cover3_sky', 'Cover 3 Sky', 'zone', 'Three deep; the safety rotates down OUTSIDE to the flat.',
    'Rush four. Three deep as Cover 3. The strong safety rotates down to the strong flat (Sky = Safety is the flat / force '
    + 'defender); the strong apex defender (nickel / SAM) plays hook-curl inside him; the MIKE plays the middle hook; the '
    + 'weak apex (WILL) plays the weak curl-flat.',
    (c) => assignCover3(c, 'sky')),
  cov('cover3_cloud', 'Cover 3 Cloud', 'zone', 'Three deep with the strong corner in the flat and a safety over the top.',
    'Rush four. Strong corner: hard flat (Cloud = Corner is the flat / force defender). Strong safety: deep outside third '
    + 'over him. Free safety: deep middle third. Weak corner: deep outside third. Underneath: strong hook-curl, middle '
    + 'hook, weak curl-flat.',
    (c) => assignCover3(c, 'cloud')),
  cov('cover4_drop', 'Cover 4 Drop', 'zone', 'Spot-drop quarters: four deep, three under, no pattern reading.',
    'Rush four. Corners and safeties each drop to a deep quarter of the field (landmarks, not receivers) and break on the '
    + 'throw. Three underneath: curl-flat to each side and the MIKE in the middle hook. Flats are conceded.',
    assignCover4Drop),
  cov('quarters_match', 'Quarters Match', 'match', 'Pattern-matching quarters (MOD corners, safeties reading #2).',
    'Rush four. Corners (q_corner, MOD): man #1 once he is vertical past the carry depth (8 yd); if #1 breaks under, sink and '
    + 'look for #2 to the corner. Safeties (q_safety): read #2 - vertical past 8 yd means carry him man-to-man; #2 under or '
    + 'out means rob / double #1 from the inside. Apex defenders (q_apex): wall and carry #2 through the seam, pass him to '
    + 'the safety, then expand to the first receiver to the flat. MIKE (q_hook): relate to #3 / the back, wall crossers. '
    + 'Versus 3x1 the weak corner is locked (MEG) and the weak safety poaches #3 vertical ("solo").',
    assignQuartersMatch),
  cov('cover6', 'Cover 6', 'zone', 'Quarter-quarter-half: quarters to the passing strength, Cover 2 to the weak side.',
    'Rush four. Passing-strength side: corner and safety play the two deep quarters. Weak side: safety plays the deep half, '
    + 'corner plays the hard flat (cloud). Underneath: strong curl-flat, MIKE middle hook, weak hook-curl. Three deep zones.',
    assignCover6),
  cov('cover0_blitz', 'Cover 0 Blitz', 'pressure', 'All-out pressure: press man on every eligible, everyone else rushes.',
    'Each eligible receiver is manned by alignment from press / inside leverage with no help. Every remaining defender '
    + 'rushes: the linemen plus linebackers, nickel or a safety - six rushers against five eligibles (seven when the offense '
    + 'shows fewer than five eligibles). `blitzers` can name who comes; `rushers` can lower the count (the spare man spies).',
    assignCover0Blitz),
  cov('zone_blitz', 'Zone Blitz (Fire Zone)', 'pressure', 'Five-man pressure with a dropping lineman: three deep, three under.',
    'Five rush: the linemen except the end away from the pressure, plus second-level blitzers (nickel / SAM / MIKE first) '
    + 'through the open gaps to the passing strength. The backside end drops off the line to the weak hook (hot). Behind it: '
    + 'three deep thirds (corners and free safety) and three underneath (strong curl-flat / seam, middle hook, the dropping '
    + 'lineman in the weak hook).',
    assignZoneBlitz),
]);

/** Coverage lookup by id. */
export const COVERAGE_BY_ID = Object.freeze(COVERAGES.reduce((m, c) => { m[c.id] = c; return m; }, {}));
/** All coverage ids in library order. */
export const COVERAGE_IDS = Object.freeze(COVERAGES.map((c) => c.id));

const COVERAGE_ALIASES = {
  c0: 'cover0', c1: 'cover1', c2: 'cover2', c3: 'cover3', c4: 'cover4_drop', c6: 'cover6', cover4: 'cover4_drop',
  cover4drop: 'cover4_drop', quarters: 'quarters_match', quartersmatch: 'quarters_match', cover4match: 'quarters_match',
  cover1robber: 'cover1_robber', robber: 'cover1_robber', cover2man: 'cover2_man', '2man': 'cover2_man', tampa: 'tampa2',
  tampa2: 'tampa2', cover3buzz: 'cover3_buzz', cover3sky: 'cover3_sky', cover3cloud: 'cover3_cloud', cover0blitz: 'cover0_blitz',
  zoneblitz: 'zone_blitz', firezone: 'zone_blitz',
};

/** Coverage by id or loose alias ('Tampa 2', 'quarters', 'cover-3' ...). Unknown -> Cover 3. */
export function getCoverage(id) {
  const key = String(id === undefined || id === null ? '' : id);
  if (Object.prototype.hasOwnProperty.call(COVERAGE_BY_ID, key)) return COVERAGE_BY_ID[key];
  const loose = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const c of COVERAGES) if (c.id.replace(/_/g, '') === loose) return c;
  if (Object.prototype.hasOwnProperty.call(COVERAGE_ALIASES, loose)) return COVERAGE_BY_ID[COVERAGE_ALIASES[loose]];
  return COVERAGE_BY_ID.cover3;
}

// ---------------------------------------------------------------------------------------------------------------
// Assignment helpers
// ---------------------------------------------------------------------------------------------------------------

/** True for an assignment that attacks the quarterback (rush, or a blitz that is not a simulated pressure). */
export function isRusher(a) {
  return !!a && (a.type === 'rush' || (a.type === 'blitz' && !a.sim));
}

/** Number of rushers in an assignment map. */
export function countRushers(assignments) {
  let n = 0;
  for (const id of Object.keys(assignments)) if (isRusher(assignments[id])) n++;
  return n;
}

/** Number of deep halves / thirds / quarters in an assignment map (match rules count by their base zone). */
export function countDeepZones(assignments) {
  let n = 0;
  for (const id of Object.keys(assignments)) {
    const a = assignments[id];
    if (!a) continue;
    if ((a.type === 'zone' || a.type === 'match') && a.zone && isDeepZone(a.zone)) n++;
  }
  return n;
}

const LANE_RE = /^(A|B|C|edge)_(L|R)$/;
const MATCH_RULE_IDS = ['q_corner', 'q_safety', 'q_apex', 'q_hook', 'c3_seam_curl_flat', 'c3_hook'];

function isPoint(p) {
  return !!p && Number.isFinite(p.dx) && Number.isFinite(p.dy);
}

/** Contract-shape check. Returns null when valid, else a short reason. */
export function validateAssignment(a) {
  if (!a || typeof a !== 'object') return 'not an object';
  switch (a.type) {
    case 'rush':
      if (!LANE_RE.test(a.lane)) return 'rush: bad lane';
      if (!Number.isFinite(a.delay) || a.delay < 0) return 'rush: bad delay';
      if (['auto', 'power', 'finesse'].indexOf(a.move) < 0) return 'rush: bad move';
      return null;
    case 'man':
      if (typeof a.targetId !== 'string' || !a.targetId) return 'man: no target';
      if (['press', 'off', 'trail'].indexOf(a.technique) < 0) return 'man: bad technique';
      if (['inside', 'outside', 'head'].indexOf(a.leverage) < 0) return 'man: bad leverage';
      if (!Number.isFinite(a.cushion) || a.cushion <= 0) return 'man: bad cushion';
      return null;
    case 'zone':
      if (ZONE_IDS.indexOf(a.zone) < 0) return 'zone: unknown zone id';
      if (!isPoint(a.landmark)) return 'zone: bad landmark';
      if (!(a.width > 0) || !(a.depth > 0)) return 'zone: bad size';
      if (a.poly !== undefined && (!Array.isArray(a.poly) || a.poly.length < 3 || !a.poly.every(isPoint))) return 'zone: bad poly';
      return null;
    case 'match':
      if (typeof a.rule !== 'string' || !a.rule) return 'match: no rule';
      if (a.side !== 'L' && a.side !== 'R') return 'match: bad side';
      if (!isPoint(a.landmark)) return 'match: bad landmark';
      return null;
    case 'spy':
      if (typeof a.targetId !== 'string' || !a.targetId) return 'spy: no target';
      if (!Number.isFinite(a.depth) || a.depth <= 0) return 'spy: bad depth';
      return null;
    case 'double':
      if (typeof a.targetId !== 'string' || !a.targetId) return 'double: no target';
      if (['over', 'under', 'inside', 'outside'].indexOf(a.role) < 0) return 'double: bad role';
      return null;
    case 'blitz':
      if (!LANE_RE.test(a.lane)) return 'blitz: bad lane';
      if (!Number.isFinite(a.delay) || a.delay < 0) return 'blitz: bad delay';
      if (a.dropTo !== undefined && a.dropTo !== null && validateAssignment(a.dropTo) !== null) return 'blitz: bad dropTo';
      return null;
    default:
      return 'unknown type';
  }
}

function cloneJson(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

/**
 * Fill the optional / derivable fields of a (user-written) assignment so it is a complete contract Assignment:
 * rush / blitz defaults, man technique / leverage / cushion, geometry of a standard zone id, match landmark, spy depth.
 * Returns a new object; returns null when the input cannot be completed.
 * @param ctx { ballY, losX, analysis, zoneParams, cushion, cornerLeverage }
 */
export function completeAssignment(a, ctx) {
  if (!a || typeof a !== 'object' || typeof a.type !== 'string') return null;
  const c = ctx || {};
  const out = cloneJson(a);
  const zctx = { ballY: c.ballY, losX: c.losX, analysis: c.analysis, zoneParams: c.zoneParams };
  const side = out.side === 'L' || out.side === 'R' ? out.side : (c.analysis ? c.analysis.passStrength : 'R');
  switch (out.type) {
    case 'rush':
      if (!LANE_RE.test(out.lane)) out.lane = 'B_' + side;
      if (!Number.isFinite(out.delay) || out.delay < 0) out.delay = 0;
      if (['auto', 'power', 'finesse'].indexOf(out.move) < 0) out.move = 'auto';
      break;
    case 'blitz':
      if (!LANE_RE.test(out.lane)) out.lane = 'B_' + side;
      if (!Number.isFinite(out.delay) || out.delay < 0) out.delay = 0;
      if (out.dropTo) {
        out.dropTo = completeAssignment(out.dropTo, ctx);
        if (!out.dropTo) delete out.dropTo;
      }
      break;
    case 'man':
      if (typeof out.targetId !== 'string' || !out.targetId) return null;
      if (['press', 'off', 'trail'].indexOf(out.technique) < 0) out.technique = 'off';
      if (['inside', 'outside', 'head'].indexOf(out.leverage) < 0) out.leverage = c.cornerLeverage || 'inside';
      if (!Number.isFinite(out.cushion) || out.cushion <= 0) out.cushion = out.technique === 'press' ? 1 : numOr(c.cushion, 7);
      break;
    case 'zone': {
      if (out.zone === undefined || out.zone === 'custom' || ZONE_IDS.indexOf(out.zone) < 0) {
        out.zone = 'custom';
        if (!isPoint(out.landmark)) {
          if (Array.isArray(out.poly) && out.poly.length >= 3) {
            let sx = 0;
            let sy = 0;
            for (const p of out.poly) { sx += p.dx; sy += p.dy; }
            out.landmark = { dx: sx / out.poly.length, dy: sy / out.poly.length };
          } else if (out.bounds) out.landmark = { dx: (out.bounds.dx0 + out.bounds.dx1) / 2, dy: (out.bounds.dy0 + out.bounds.dy1) / 2 };
          else return null;
        }
        if (!(out.width > 0)) out.width = out.bounds ? Math.abs(out.bounds.dy1 - out.bounds.dy0) || 8 : 8;
        if (!(out.depth > 0)) out.depth = out.bounds ? Math.abs(out.bounds.dx1 - out.bounds.dx0) || 8 : 8;
      } else if (!isPoint(out.landmark) || !(out.width > 0) || !(out.depth > 0)) {
        const g = makeZone(out.zone, zctx);
        if (!isPoint(out.landmark)) out.landmark = g.landmark;
        if (!(out.width > 0)) out.width = g.width;
        if (!(out.depth > 0)) out.depth = g.depth;
        if (!out.bounds && out.landmark === g.landmark && out.width === g.width && out.depth === g.depth) out.bounds = g.bounds;
      }
      break;
    }
    case 'match': {
      if (typeof out.rule !== 'string' || !out.rule) return null;
      out.side = side;
      if (!isPoint(out.landmark)) {
        const zid = out.rule === 'q_corner' ? (side === 'L' ? 'deep_quarter_1' : 'deep_quarter_4')
          : out.rule === 'q_safety' ? (side === 'L' ? 'deep_quarter_2' : 'deep_quarter_3')
            : out.rule === 'q_hook' || out.rule === 'c3_hook' ? 'middle_hook' : 'curl_flat_' + side;
        out.landmark = zoneGeometry(zid, zctx).landmark;
        if (!out.zone) out.zone = zid;
      }
      break;
    }
    case 'spy':
      if (typeof out.targetId !== 'string' || !out.targetId) out.targetId = 'QB';
      if (!Number.isFinite(out.depth) || out.depth <= 0) out.depth = 5;
      break;
    case 'double':
      if (typeof out.targetId !== 'string' || !out.targetId) return null;
      if (['over', 'under', 'inside', 'outside'].indexOf(out.role) < 0) out.role = 'over';
      break;
    default:
      return null;
  }
  return out;
}

const LANE_WORDS = { A: 'A gap', B: 'B gap', C: 'C gap', edge: 'edge' };

function laneText(lane) {
  const m = LANE_RE.exec(String(lane));
  return m ? LANE_WORDS[m[1]] + ' ' + (m[2] === 'L' ? 'left' : 'right') : 'rush lane';
}

const MATCH_LABELS = {
  q_corner: 'Quarters corner', q_safety: 'Quarters safety', q_apex: 'Quarters apex', q_hook: 'Quarters hook',
  c3_seam_curl_flat: 'Seam-curl-flat', c3_hook: 'Match hook',
};

/** Short human description of an assignment, e.g. "Man on Z (press, inside leverage)". */
export function describeAssignment(a) {
  if (!a || typeof a !== 'object') return 'No assignment';
  switch (a.type) {
    case 'rush':
      return 'Rush ' + laneText(a.lane) + (a.contain ? ' (contain)' : '') + (a.move && a.move !== 'auto' ? ', ' + a.move + ' move' : '')
        + (a.delay > 0 ? ', delayed ' + a.delay.toFixed(1) + 's' : '');
    case 'blitz':
      return (a.sim ? 'Simulated pressure ' : a.delay > 0 ? 'Delayed blitz ' : 'Blitz ') + laneText(a.lane)
        + (a.delay > 0 ? ' (' + a.delay.toFixed(1) + 's)' : '') + (a.sim && a.dropTo ? ', then ' + describeAssignment(a.dropTo).toLowerCase() : '');
    case 'man':
      return 'Man on ' + a.targetId + ' (' + (a.technique === 'press' ? 'press' : a.technique === 'trail' ? 'trail' : 'off ' + a.cushion + ' yd')
        + ', ' + (a.leverage === 'head' ? 'head-up' : a.leverage + ' leverage') + ')';
    case 'zone':
      return (a.zone === 'custom' ? (a.poly ? 'Custom polygon zone' : 'Custom zone') : zoneLabel(a.zone))
        + (a.landmark ? ' @ ' + Math.round(a.landmark.dx) + ' yd' : '') + (a.fromLine ? ' (drops off the line)' : '');
    case 'match':
      return (MATCH_LABELS[a.rule] || 'Match ' + a.rule) + ' ' + (a.side === 'L' ? 'left' : 'right')
        + (a.technique ? ' (' + a.technique + ')' : '') + (a.call && a.call !== 'base' ? ' [' + a.call + ']' : '');
    case 'spy':
      return 'Spy ' + (a.targetId || 'QB') + ' at ' + a.depth + ' yd';
    case 'double':
      return 'Double ' + a.targetId + ' (' + a.role + ')';
    default:
      return 'Unknown assignment';
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Pattern-match rule metadata (consumed by the runtime match brain)
// ---------------------------------------------------------------------------------------------------------------

/** Trigger conditions a match rule can name. Each is judged from perceived receiver motion after the recognition delay. */
export const MATCH_WHEN = Object.freeze(['vertical', 'under', 'out', 'cross', 'absent']);
/** Reactions a match rule can name. */
export const MATCH_THEN = Object.freeze(['man', 'carry', 'rob', 'double', 'zone', 'flat', 'wall', 'sink']);

const MATCH_DEFAULTS = { carryDepth: 8, underDepth: 5, carryTo: 12, commDelay: 0.25 };

function trig(when, key, then, extra, doc) {
  return Object.assign({ when, key, then }, extra || {}, { doc });
}

function buildRule(rule, P, technique) {
  switch (rule) {
    case 'q_corner': {
      const meg = technique === 'MEG';
      return {
        rule, label: 'Quarters corner', key: '#1', technique: meg ? 'MEG' : 'MOD', baseZone: 'deep_quarter',
        triggers: meg ? [
          trig('vertical', '#1', 'man', { depth: 0 }, 'MEG: man #1 everywhere he goes from the snap.'),
          trig('under', '#1', 'man', { depth: P.underDepth }, 'MEG: stay locked on #1 on in-breakers.'),
          trig('out', '#1', 'man', { depth: P.underDepth }, 'MEG: stay locked on #1 on out-breakers.'),
        ] : [
          trig('vertical', '#1', 'man', { depth: P.carryDepth }, `#1 still vertical past ${P.carryDepth} yd: lock him man-to-man (MOD = man only deep).`),
          trig('under', '#1', 'sink', { depth: P.underDepth, lookTo: '#2' }, `#1 breaks under ${P.underDepth} yd: sink in the deep outside quarter, eyes to #2 for the corner / wheel.`),
          trig('out', '#1', 'sink', { depth: P.underDepth, lookTo: '#2' }, '#1 breaks out short: stay over the top, the apex defender owns the flat.'),
          trig('absent', '#1', 'zone', {}, 'No #1 (nub side): play the deep quarter, help on #2.'),
        ],
        passOff: [{ receive: '#2', from: 'q_safety', when: 'out', doc: 'Take #2 on the corner route once the safety calls it (after the communication delay).' }],
      };
    }
    case 'q_safety':
      return {
        rule, label: 'Quarters safety', key: '#2', technique: 'read #2', baseZone: 'deep_quarter',
        triggers: [
          trig('vertical', '#2', 'man', { depth: P.carryDepth }, `#2 vertical past ${P.carryDepth} yd: carry him man-to-man.`),
          trig('under', '#2', 'rob', { depth: P.carryDepth, target: '#1' }, `#2 breaks under before ${P.carryDepth} yd: rob #1 from the inside (post / dig / curl).`),
          trig('out', '#2', 'double', { depth: P.carryDepth, target: '#1', role: 'inside' }, `#2 breaks out before ${P.carryDepth} yd: double #1 inside-and-over; the apex takes #2.`),
          trig('cross', '#2', 'rob', { depth: P.carryDepth, target: '#1' }, '#2 crosses the formation: pass him to the hook defender, rob #1 and watch for a crosser coming back.'),
          trig('absent', '#2', 'double', { target: '#1', role: 'over' }, 'No #2 (or he blocks): help over the top of #1 / poach the deep middle.'),
        ],
        passOff: [
          { give: '#2', to: 'q_apex', when: 'out', doc: '#2 to the flat goes to the apex defender.' },
          { give: '#2', to: 'q_hook', when: 'under', doc: '#2 under goes to the hook defender.' },
          { give: '#2', to: 'q_corner', when: 'out', minDepth: P.carryDepth, doc: '#2 to the corner behind a sinking corner: call it to the corner.' },
        ],
      };
    case 'q_apex':
      return {
        rule, label: 'Quarters apex (flat) defender', key: '#2', technique: 'wall / carry', baseZone: 'curl_flat',
        triggers: [
          trig('vertical', '#2', 'carry', { depth: 0, carryTo: P.carryTo, passTo: 'q_safety' }, `#2 vertical: collision and carry him up the seam to ${P.carryTo} yd, then pass him to the safety and sink under #1.`),
          trig('out', '#2', 'flat', { depth: P.carryDepth }, '#2 to the flat: take him (first to the flat is mine).'),
          trig('under', '#2', 'wall', { depth: P.carryDepth, passTo: 'q_hook' }, '#2 under: wall him, pass him to the hook defender, expand to the curl of #1.'),
          trig('out', '#3', 'flat', { depth: P.underDepth }, 'Back / #3 to the flat: expand and take him.'),
          trig('absent', '#2', 'zone', {}, 'No #2: play your zone - curl-to-flat off #1, or in the solo check (3x1, corner locked on #1) the weak hook: the back or the first crosser.'),
        ],
        passOff: [
          { give: '#2', to: 'q_safety', when: 'vertical', minDepth: P.carryTo, doc: 'Release #2 to the safety at the carry limit.' },
          { give: '#2', to: 'q_hook', when: 'under', doc: 'Shallow crosser goes to the hook defender.' },
        ],
      };
    case 'q_hook':
      return {
        rule, label: 'Quarters hook (MIKE)', key: '#3', technique: 'final 3', baseZone: 'middle_hook',
        triggers: [
          trig('vertical', '#3', 'carry', { depth: 0, carryTo: P.carryTo + 3, passTo: 'q_safety' }, '#3 vertical (trips / back up the middle): carry him until a safety takes over.'),
          trig('under', '#3', 'wall', { depth: P.carryDepth }, '#3 under or sitting: wall and squeeze him, eyes to the quarterback.'),
          trig('out', '#3', 'zone', { depth: P.underDepth, passTo: 'q_apex' }, '#3 to the flat: pass him to the apex defender and hold the hook, looking for the next crosser.'),
          trig('cross', 'any', 'wall', {}, 'Any crosser entering the hook: collision, carry to the far hash, pass to the opposite apex.'),
          trig('absent', '#3', 'zone', {}, '#3 stays in to block: play the middle hook and rob the first in-breaker.'),
        ],
        passOff: [{ give: 'crosser', to: 'q_apex', when: 'cross', doc: 'Crossers are handed to the far-side apex at the hash.' }],
      };
    case 'c3_seam_curl_flat':
      return {
        rule, label: 'Cover 3 seam-curl-flat', key: '#2', technique: 'match the seam', baseZone: 'curl_flat',
        triggers: [
          trig('vertical', '#2', 'carry', { depth: 0, carryTo: P.carryTo, passTo: 'deep_third' }, `#2 vertical: carry the seam to ${P.carryTo} yd, then hand him to the deep-third player.`),
          trig('out', '#2', 'flat', { depth: P.carryDepth }, '#2 out: expand to the flat through the curl.'),
          trig('under', '#2', 'zone', { depth: P.carryDepth, passTo: 'c3_hook' }, '#2 under: pass him inside, settle in the curl window of #1.'),
          trig('absent', '#2', 'zone', {}, 'No #2: curl-to-flat off #1.'),
        ],
        passOff: [{ give: '#2', to: 'deep_third', when: 'vertical', minDepth: P.carryTo, doc: 'Seam route released to the deep third.' }],
      };
    case 'c3_hook':
      return {
        rule, label: 'Cover 3 match hook', key: '#3', technique: 'final 3', baseZone: 'hook',
        triggers: [
          trig('vertical', '#3', 'carry', { depth: 0, carryTo: P.carryTo, passTo: 'deep_third' }, '#3 vertical: carry him to the post safety.'),
          trig('under', '#3', 'wall', { depth: P.carryDepth }, '#3 under: wall him and pass him across.'),
          trig('out', '#3', 'zone', { depth: P.underDepth, passTo: 'c3_seam_curl_flat' }, '#3 out: hand him to the curl-flat defender.'),
          trig('absent', '#3', 'zone', {}, 'No #3: play the hook.'),
        ],
        passOff: [{ give: 'crosser', to: 'c3_hook', when: 'cross', doc: 'Crossers are passed hook to hook.' }],
      };
    default:
      return null;
  }
}

/** Match rule ids with metadata. */
export const MATCH_RULES = Object.freeze(MATCH_RULE_IDS.slice());

/**
 * Thresholds and triggers of a pattern-match rule for the runtime brain.
 * @param ruleOrAssignment a rule id ('q_corner' | 'q_safety' | 'q_apex' | 'q_hook' | 'c3_seam_curl_flat' | 'c3_hook')
 *        or a match Assignment (its rule / technique / params are used)
 * @param overrides { carryDepth (yd #2 or #1 must be vertical before a defender commits, default 8), underDepth (yd, default 5),
 *        carryTo (yd an underneath defender carries a vertical before passing it off, default 12),
 *        commDelay (s between a pass-off call and the receiving defender acting on it, default 0.25), technique }
 * @returns { rule, label, key, technique, baseZone, carryDepth, underDepth, carryTo, commDelay,
 *            triggers: [{when (MATCH_WHEN), key, then (MATCH_THEN), depth?, target?, role?, carryTo?, passTo?, lookTo?, doc}],
 *            passOff: [{give|receive, to|from, when, minDepth?, doc}], doc } - a fresh plain object; null for unknown rules.
 * Semantics: a trigger fires when the defender PERCEIVES its key receiver doing `when` (vertical = still stemming upfield
 * beyond `depth`; under / out = breaking inside / outside before `depth`; cross = crossing the ball; absent = no such
 * receiver or he stays in to block), never from the route definition. The first matching trigger in list order wins.
 */
export function matchRuleSpec(ruleOrAssignment, overrides) {
  const isObj = ruleOrAssignment && typeof ruleOrAssignment === 'object';
  const rule = isObj ? ruleOrAssignment.rule : ruleOrAssignment;
  const P = Object.assign({}, MATCH_DEFAULTS);
  const sources = [isObj ? ruleOrAssignment.params : null, overrides];
  let technique = isObj ? ruleOrAssignment.technique : undefined;
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    if (Number.isFinite(src.carryDepth)) P.carryDepth = clamp(src.carryDepth, 3, 20);
    if (Number.isFinite(src.underDepth)) P.underDepth = clamp(src.underDepth, 1, 12);
    if (Number.isFinite(src.carryTo)) P.carryTo = clamp(src.carryTo, 5, 30);
    if (Number.isFinite(src.commDelay)) P.commDelay = clamp(src.commDelay, 0, 2);
    if (typeof src.technique === 'string') technique = src.technique;
  }
  if (P.carryTo < P.carryDepth) P.carryTo = P.carryDepth;
  const spec = buildRule(String(rule), P, technique);
  if (!spec) return null;
  spec.carryDepth = P.carryDepth;
  spec.underDepth = P.underDepth;
  spec.carryTo = P.carryTo;
  spec.commDelay = P.commDelay;
  spec.doc = spec.triggers.map((t) => t.doc).join(' ');
  return spec;
}

// ---------------------------------------------------------------------------------------------------------------
// Whole-defense builders
// ---------------------------------------------------------------------------------------------------------------

function situationOf(situation) {
  const s = situation || {};
  const ballY = ballSpotY(s.ballY);
  const losX = clamp(numOr(s.losX, 35), FIELD.GOAL_NEAR + 0.5, FIELD.GOAL_FAR - 0.5);
  return { ballY, losX };
}

/**
 * Compute assignments and alignment for a defense without touching any object.
 * @param def contract play.defense fields (personnel, frontId, coverageId, disguiseId, cushion, cornerLeverage, safetyDepth,
 *        pressLevel, players, overrides) plus optional zoneParams, matchParams, rushers, blitzers, alignOverrides
 * @returns { players (roster used), analysis, assignments: {[id]: Assignment}, align: {[id]: {dx,dy}}, frontId, coverageId }
 */
export function resolveDefense(def, offPlayers, situation) {
  const d = def || {};
  const { ballY, losX } = situationOf(situation);
  const pkgObj = getPackage(d.personnel === undefined || d.personnel === null ? 'nickel' : d.personnel);
  const players = rosterMatches(d.players, pkgObj) ? d.players : syncRoster(d.players, pkgObj);
  const analysis = analyseOffense(offPlayers || [], { ballY, losX });
  const frontId = getFront(d.frontId, pkgObj.defaultFront).id;
  const coverage = getCoverage(d.coverageId);
  const front = alignFront(players, analysis, frontId);
  const common = {
    frontId, front, cushion: d.cushion, cornerLeverage: d.cornerLeverage, safetyDepth: d.safetyDepth, pressLevel: d.pressLevel,
    ballY, losX, zoneParams: d.zoneParams, matchParams: d.matchParams, rushers: d.rushers, blitzers: d.blitzers,
  };
  const assignments = coverage.assign(players, analysis, common);
  const overrides = d.overrides && typeof d.overrides === 'object' ? d.overrides : {};
  const cctx = { ballY, losX, analysis, zoneParams: d.zoneParams, cushion: d.cushion, cornerLeverage: d.cornerLeverage };
  for (const p of players) {
    if (!Object.prototype.hasOwnProperty.call(overrides, p.id)) continue;
    const done = completeAssignment(overrides[p.id], cctx);
    if (done) assignments[p.id] = done;
  }
  const align = alignDefense(players, offPlayers, Object.assign({}, common, {
    coverageId: coverage.id, disguiseId: d.disguiseId, analysis, assignments,
  }));
  const ao = d.alignOverrides && typeof d.alignOverrides === 'object' ? d.alignOverrides : {};
  for (const p of players) {
    const v = ao[p.id];
    if (!v || !Number.isFinite(v.dx) || !Number.isFinite(v.dy)) continue;
    align[p.id] = {
      dx: clamp(v.dx, 0.75, Math.max(0.75, FIELD.LENGTH - 0.75 - losX)),
      dy: clamp(v.dy, 1.5 - ballY, FIELD.WIDTH - 1.5 - ballY),
    };
  }
  return { players, analysis, assignments, align, frontId, coverageId: coverage.id };
}

/**
 * (Re)compute play.defense.players[*].align and .assignment from personnel / front / coverage / cushion / leverage /
 * safety depth / disguise and the OFFENSIVE ALIGNMENT ONLY, then apply play.defense.overrides[defId] on top (an
 * override replaces the coverage's assignment and the defender lines up for it). The roster is regenerated when it
 * does not match the personnel package (players whose id survives keep their attributes). Mutates and returns `play`.
 */
export function applyDefense(play) {
  if (!play || typeof play !== 'object') return play;
  if (!play.defense || typeof play.defense !== 'object') play.defense = {};
  const def = play.defense;
  const offPlayers = play.offense && Array.isArray(play.offense.players) ? play.offense.players : [];
  const res = resolveDefense(def, offPlayers, play.situation);
  def.players = res.players;
  for (const p of def.players) {
    p.align = res.align[p.id];
    p.assignment = res.assignments[p.id];
  }
  return play;
}

/**
 * Build a complete contract `play.defense` object.
 * @param cfg { personnel ('nickel'), frontId (package default), coverageId ('cover3'), disguiseId (null), cushion (7),
 *              cornerLeverage ('outside'), safetyDepth (12), pressLevel (0), overrides ({}), players? (reuse a roster),
 *              rosterOverrides?, zoneParams?, matchParams?, rushers?, blitzers?, alignOverrides? }
 * @param offPlayers OffPlayer[] (alignment only)
 * @param situation { losX, ballY } (contract play.situation)
 */
export function buildDefense(cfg, offPlayers, situation) {
  const c = cfg || {};
  const pkgObj = getPackage(c.personnel === undefined || c.personnel === null ? 'nickel' : c.personnel);
  const coverage = getCoverage(c.coverageId === undefined ? 'cover3' : c.coverageId);
  const disguise = getDisguise(c.disguiseId);
  const defense = {
    personnel: typeof c.personnel === 'string' ? c.personnel : pkgObj.custom ? pkgObj : pkgObj.id,
    frontId: getFront(c.frontId, pkgObj.defaultFront).id,
    coverageId: coverage.id,
    disguiseId: disguise ? disguise.id : null,
    cushion: clamp(numOr(c.cushion, 7), 1, 15),
    cornerLeverage: c.cornerLeverage === 'inside' || c.cornerLeverage === 'head' ? c.cornerLeverage : 'outside',
    safetyDepth: clamp(numOr(c.safetyDepth, 12), 6, 25),
    pressLevel: pressNum(c.pressLevel),
    players: Array.isArray(c.players) && rosterMatches(c.players, pkgObj) ? c.players : buildRoster(pkgObj, { overrides: c.rosterOverrides }),
    overrides: c.overrides && typeof c.overrides === 'object' ? cloneJson(c.overrides) : {},
  };
  for (const k of ['zoneParams', 'matchParams', 'rushers', 'blitzers', 'alignOverrides']) if (c[k] !== undefined) defense[k] = cloneJson(c[k]);
  applyDefense({ situation: situation || {}, offense: { players: offPlayers || [] }, defense });
  return defense;
}

/** Plain-English summary lines "LABEL id: assignment" for a defender list (diagnostics / UI). */
export function describeDefense(defPlayers) {
  return defPlayers.map((p) => `${p.id}: ${describeAssignment(p.assignment)}`);
}

/** Does this man / double / spy assignment target the given offensive player id? */
export function targetsPlayer(a, offId) {
  return !!a && (a.type === 'man' || a.type === 'double' || a.type === 'spy') && a.targetId === offId;
}

/** Eligible ids (by alignment) that no man / double assignment covers - empty for a sound man coverage. */
export function uncoveredEligibles(assignments, analysis) {
  const covered = {};
  for (const id of Object.keys(assignments)) {
    const a = assignments[id];
    if (a && (a.type === 'man' || a.type === 'double')) covered[a.targetId] = true;
  }
  const out = [];
  for (const e of analysis.eligibles) if (!covered[e.id] && findEligible(analysis, e.id)) out.push(e.id);
  return out;
}
