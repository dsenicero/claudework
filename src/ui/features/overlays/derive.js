// GRIDIRON LAB - what the film-study overlays read out of a Recording, indexed once per recording. Pure: no DOM,
// no engine imports; the recording is only READ (it may be deep-frozen).
//
//   deriveRecording(rec) -> {
//     evals      { [receiverId]: [QB evaluation, ascending tick] }   every QB decision event that carries a projected
//                catch point: { tick, type, x, y (catch point), projSep (yd at arrival), sep, comp, int, laneBlocked,
//                blockerId, throwType }
//     throws     [{ tick (release), startTick, endTick (frames the ball is in the air), apexTick, apexZ, fromX, fromY,
//                   aimX, aimY, landX, landY, targetId, type, eta }]
//     catches    [{ tick, type: 'catch' | 'interception' | 'drop' | 'pbu' | 'tip' | 'incomplete', x, y, actor }]
//     line       [{ tick, type: 'rush_win' | 'block_win' | 'qb_hit' | 'sack' | 'pressure', actor, target }]
//     order      { [receiverId]: 1-based read order } from the QB's own pre-snap read event
//   }
// Results are cached in a WeakMap keyed by the recording object, so a new simulation is indexed exactly once.

const cache = new WeakMap();

const CATCH_TYPES = { catch: 1, interception: 1, drop: 1, pbu: 1, tip: 1, incomplete: 1 };
const LINE_TYPES = { rush_win: 1, block_win: 1, qb_hit: 1, sack: 1, pressure: 1 };

function num(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function buildThrow(rec, e) {
  const frames = rec.frames;
  const air = rec.meta.ballStates.indexOf('air');
  const d = e.data || {};
  const n = frames.length;
  let start = Math.min(Math.max(0, e.tick), n - 1);
  // The ball is 'air' from the release tick (or the one after it).
  let guard = 0;
  while (start < n - 1 && frames[start].ball[3] !== air && guard < 4) {
    start++;
    guard++;
  }
  let end = start;
  let apexTick = start;
  let apexZ = n ? frames[start].ball[2] : 0;
  while (end < n - 1 && frames[end + 1].ball[3] === air) {
    end++;
    if (frames[end].ball[2] > apexZ) {
      apexZ = frames[end].ball[2];
      apexTick = end;
    }
  }
  const from = n ? frames[Math.max(0, start - 1)].ball : [0, 0, 0];
  return {
    tick: e.tick, startTick: start, endTick: end, apexTick, apexZ,
    fromX: from[0], fromY: from[1],
    aimX: num(d.aimX, NaN), aimY: num(d.aimY, NaN),
    landX: num(d.landX, NaN), landY: num(d.landY, NaN),
    targetId: typeof e.target === 'string' ? e.target : null,
    type: typeof d.type === 'string' ? d.type : 'pass',
    eta: num(d.eta, 0),
  };
}

/** Index a recording (cached). Returns the object described at the top of the file. */
export function deriveRecording(rec) {
  let out = cache.get(rec);
  if (out) return out;
  out = { evals: {}, throws: [], catches: [], line: [], order: {} };
  const events = Array.isArray(rec.events) ? rec.events : [];
  const hasFrames = Array.isArray(rec.frames) && rec.frames.length > 0;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const d = e.data || null;
    if (e.type === 'presnap_read' && d && Array.isArray(d.order)) {
      for (let k = 0; k < d.order.length; k++) if (out.order[d.order[k]] === undefined) out.order[d.order[k]] = k + 1;
    }
    if (e.actor === 'QB' && typeof e.target === 'string' && d && Number.isFinite(d.catchX) && Number.isFinite(d.catchY)) {
      const list = out.evals[e.target] || (out.evals[e.target] = []);
      list.push({
        tick: e.tick, type: e.type, x: d.catchX, y: d.catchY,
        projSep: num(d.projSep, num(d.arrivalMargin, -1)), sep: num(d.sep, -1),
        comp: num(d.compProb, -1), int: num(d.intRisk, -1),
        laneBlocked: !!d.laneBlocked, blockerId: typeof d.laneBlockerId === 'string' ? d.laneBlockerId : null,
        throwType: typeof d.throwType === 'string' ? d.throwType : null,
      });
    }
    if (e.type === 'throw_release' && hasFrames) out.throws.push(buildThrow(rec, e));
    if (CATCH_TYPES[e.type] === 1 && d && Number.isFinite(d.x) && Number.isFinite(d.y)) {
      out.catches.push({ tick: e.tick, type: e.type, x: d.x, y: d.y, actor: typeof e.actor === 'string' ? e.actor : null });
    }
    if (LINE_TYPES[e.type] === 1) {
      out.line.push({ tick: e.tick, type: e.type, actor: typeof e.actor === 'string' ? e.actor : null, target: typeof e.target === 'string' ? e.target : null });
    }
  }
  cache.set(rec, out);
  return out;
}

/** The last entry of an ascending-tick list with entry.tick <= tick, or null. (Lists are a handful of entries.) */
export function latestAt(list, tick) {
  if (!list) return null;
  let found = null;
  for (let i = 0; i < list.length; i++) {
    if (list[i].tick > tick) break;
    found = list[i];
  }
  return found;
}

/** The throw that has been released by `tick` (the latest one), or null. */
export function throwAt(derived, tick) {
  return latestAt(derived.throws, tick);
}
