// GRIDIRON LAB - text formatters shared by every panel (ctx.fmt). Pure functions, no DOM.

import { yardLineLabel } from '../core/constants.js';
import { formatEvent } from '../sim/events.js';

const ORD = ['', '1st', '2nd', '3rd', '4th'];

function fin(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 3.14159 -> '3.1' (digits default 1); non-numbers -> '-'. */
export function num(v, digits) {
  return fin(v) ? v.toFixed(digits === undefined ? 1 : digits) : '-';
}

/** Signed whole yards: 17.3 -> '+17', -6.6 -> '-7', 0.2 -> '0'. */
export function yards(v) {
  if (!fin(v)) return '-';
  const r = Math.round(v);
  return r > 0 ? `+${r}` : r < 0 ? `\u2212${-r}` : '0';
}

/** Seconds with two decimals: 2.613 -> '2.61s'. */
export function time(sec) {
  return fin(sec) ? `${sec.toFixed(2)}s` : '-';
}

/** 0.4712 -> '47%'. */
export function pct(v, digits) {
  return fin(v) ? `${(v * 100).toFixed(digits || 0)}%` : '-';
}

/** 'shallow_cross' -> 'Shallow Cross'. */
export function titleCase(id) {
  return String(id === null || id === undefined ? '' : id).split(/[_\s]+/).map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

/** 'shallow_cross' -> 'shallow cross'. */
export function routeName(id) {
  return String(id === null || id === undefined ? '' : id).replace(/_/g, ' ');
}

/** '1st & 10 at OWN 35'. */
export function downDistance(situation) {
  if (!situation) return '';
  const d = ORD[situation.down] || `${situation.down}th`;
  const dist = situation.distance >= 1 ? Math.round(situation.distance) : 'inches';
  return `${d} & ${dist} at ${yardLineLabel(situation.losX)}`;
}

/** Signed ball-frame offset: 11.5 -> 'L 11.5', -6 -> 'R 6.0', 0 -> '0.0'. */
export function lateral(dy) {
  if (!fin(dy)) return '-';
  if (Math.abs(dy) < 0.05) return '0.0';
  return `${dy > 0 ? 'L' : 'R'} ${Math.abs(dy).toFixed(1)}`;
}

/** Depth relative to the line: -5 -> '5.0 behind', 7 -> '7.0 beyond'. */
export function depth(dx) {
  if (!fin(dx)) return '-';
  if (Math.abs(dx) < 0.05) return 'on the line';
  return `${Math.abs(dx).toFixed(1)} yd ${dx < 0 ? 'behind' : 'beyond'}`;
}

function routeOf(play, id) {
  if (!play || !play.offense || !id) return null;
  const list = play.offense.players;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i].route ? list[i].route.name : null;
  return null;
}

/**
 * One-line result badge: { text, tone: 'good' | 'bad' | 'neutral', headline, detail }.
 *   'Complete to Z +17 (dig) · TTT 2.61s'      'Incomplete to H (shallow cross) · TTT 2.90s'
 *   'INT by FS, intended for Z · TTT 2.10s'    'Sack −7 · 3.42s'      'TOUCHDOWN to Y +25 (seam) · TTT 2.40s'
 * `play` (optional) supplies the target's route name.
 */
export function formatResult(result, play) {
  if (!result) return { text: 'No result yet', tone: 'neutral', headline: 'No result yet', detail: '' };
  const r = result;
  const route = routeOf(play, r.targetId);
  const routeTxt = route ? ` (${routeName(route)})` : '';
  const ttt = fin(r.timeToThrow) ? `TTT ${time(r.timeToThrow)}` : '';
  let headline;
  let tone = 'neutral';
  switch (r.outcome) {
    case 'complete':
      headline = `${r.touchdown ? 'TOUCHDOWN' : 'Complete'} to ${r.targetId || '?'} ${yards(r.yards)}${routeTxt}`;
      tone = r.yards > 0 || r.touchdown ? 'good' : 'neutral';
      break;
    case 'incomplete':
      headline = `Incomplete${r.targetId ? ` to ${r.targetId}` : ''}${routeTxt}`;
      break;
    case 'interception':
      headline = `INT${r.interceptedById ? ` by ${r.interceptedById}` : ''}${r.targetId ? `, intended for ${r.targetId}` : ''}${r.defensiveTouchdown ? ' - returned for a TD' : ''}`;
      tone = 'bad';
      break;
    case 'sack':
      headline = `Sack ${yards(r.yards)}${r.tacklerId ? ` by ${r.tacklerId}` : ''}${r.safety ? ' - SAFETY' : ''}`;
      tone = 'bad';
      break;
    case 'scramble':
      headline = `${r.touchdown ? 'TOUCHDOWN scramble' : 'Scramble'} ${yards(r.yards)}`;
      tone = r.yards > 0 ? 'good' : 'neutral';
      break;
    case 'throwaway':
      headline = 'Throwaway';
      break;
    case 'timeout':
      headline = 'Play timed out';
      break;
    default:
      headline = titleCase(r.outcome || 'unknown');
  }
  const bits = [headline];
  if (ttt && r.outcome !== 'sack' && r.outcome !== 'scramble' && r.outcome !== 'timeout') bits.push(ttt);
  else if (fin(r.duration) && (r.outcome === 'sack' || r.outcome === 'scramble')) bits.push(time(r.duration));
  if (r.firstDown && !r.touchdown && r.outcome !== 'interception') bits.push('1st down');
  return { text: bits.join(' \u00b7 '), tone, headline, detail: bits.slice(1).join(' \u00b7 ') };
}

/** ctx.fmt for panels. */
export const fmt = Object.freeze({
  num, yards, time, pct, titleCase, routeName, downDistance, lateral, depth, yardLine: yardLineLabel, event: formatEvent, result: formatResult,
});
