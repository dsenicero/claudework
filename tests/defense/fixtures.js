// Hand-built offensive alignment fixtures (contract OffPlayer shape, alignment fields only + a poison `route`
// getter used to prove the defense never reads routes).

const LINE = [
  ['LT', 3.0], ['LG', 1.5], ['C', 0], ['RG', -1.5], ['RT', -3.0],
];

function ol() {
  return LINE.map(([id, dy]) => ({ id, pos: 'OL', label: id, align: { dx: id === 'C' ? -0.3 : -0.6, dy }, onLine: true, role: 'block', route: null }));
}

function pl(id, pos, dx, dy, onLine) {
  return { id, pos, label: id, align: { dx, dy }, onLine: !!onLine, role: pos === 'QB' ? 'qb' : 'route', route: null };
}

/** 11 personnel, shotgun, trips to the offense's right: Z wide, H slot, Y attached TE right; X alone left; RB offset left. */
export function gunTripsRight() {
  return ol().concat([
    pl('QB', 'QB', -5, 0), pl('RB', 'RB', -5, 1.6),
    pl('X', 'WR', -0.3, 18, true), pl('Z', 'WR', -1, -19), pl('H', 'WR', -1, -11), pl('Y', 'TE', -0.5, -4.5, true),
  ]);
}

/** Mirror of gunTripsRight. */
export function gunTripsLeft() {
  return gunTripsRight().map((p) => Object.assign({}, p, { align: { dx: p.align.dx, dy: -p.align.dy } }));
}

/** 10 personnel 2x2 spread: X + H left, Z + Y(slot) right, RB offset right. */
export function gun2x2() {
  return ol().concat([
    pl('QB', 'QB', -5, 0), pl('RB', 'RB', -5, -1.6),
    pl('X', 'WR', -0.3, 19, true), pl('H', 'WR', -1, 9), pl('Z', 'WR', -0.3, -19, true), pl('Y', 'WR', -1, -9),
  ]);
}

/** Empty 3x2: trips right (Z, H, Y detached), X and RB (split out wide-slot) left. */
export function emptyTrips() {
  return ol().concat([
    pl('QB', 'QB', -5, 0),
    pl('X', 'WR', -0.3, 19, true), pl('RB', 'RB', -1, 10),
    pl('Z', 'WR', -0.3, -20, true), pl('H', 'WR', -1, -13), pl('Y', 'TE', -1, -7),
  ]);
}

/** 21 personnel I-formation: QB under center, FB and RB stacked, TE right, X left, Z right. */
export function iForm() {
  return ol().concat([
    pl('QB', 'QB', -1, 0), pl('FB', 'FB', -4, 0), pl('RB', 'RB', -7, 0),
    pl('X', 'WR', -0.3, 17, true), pl('Z', 'WR', -1, -17), pl('Y', 'TE', -0.5, -4.5, true),
  ]);
}

/** Bunch right: three receivers within 4 yd of each other about 6 yd outside the right tackle; X alone left; RB left. */
export function bunchRight() {
  return ol().concat([
    pl('QB', 'QB', -5, 0), pl('RB', 'RB', -5, 1.6),
    pl('X', 'WR', -0.3, 18, true),
    pl('Y', 'TE', -0.3, -8.5, true), pl('Z', 'WR', -1.2, -10.5), pl('H', 'WR', -1.2, -6.8),
  ]);
}

/** Stack left: two receivers stacked on the left, Z right, TE right, RB dotted behind a pistol QB. */
export function pistolStack() {
  return ol().concat([
    pl('QB', 'QB', -4, 0), pl('RB', 'RB', -7, 0),
    pl('X', 'WR', -0.3, 14, true), pl('H', 'WR', -1.8, 14.6),
    pl('Z', 'WR', -1, -18), pl('Y', 'TE', -0.5, -4.5, true),
  ]);
}

export const FIXTURES = {
  gunTripsRight, gunTripsLeft, gun2x2, emptyTrips, iForm, bunchRight, pistolStack,
};

/**
 * Copy of a fixture where reading `route`, `role`, `block` or `motion` of any offensive player throws: the defense
 * must work from alignment alone.
 */
export function poisoned(players) {
  return players.map((p) => {
    const o = { id: p.id, pos: p.pos, label: p.label, align: { dx: p.align.dx, dy: p.align.dy }, onLine: p.onLine };
    for (const k of ['route', 'role', 'block', 'motion']) {
      Object.defineProperty(o, k, { enumerable: true, get() { throw new Error('defense read offense.' + k); } });
    }
    return o;
  });
}

export const PACKAGE_IDS = ['43', '34', 'nickel', 'big_nickel', 'dime', 'dollar', 'quarter'];
