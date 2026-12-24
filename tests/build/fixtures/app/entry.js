(globalThis.__glFixtureLog ||= []).push('entry:start');
import './side-effect.js';
import {
  add,
  mul as times,
  PI_ISH,
  TAU_ISH,
  square,
} from './math.js';
import { trickyReport, closingTag } from './tricky.js';
import { isEven, cycleInfo, A_NAME } from './cycle-a.js';
import { evenAtLoad } from './cycle-b.js';
import { counter, increment, reset, total, label, mode, swapMode } from './counter.js';
import { Vec, Vec3 } from './shapes.js';
import { twice, renamedSquare, E_ISH, add as barrelAdd, twiceBase, liveCounter, increment as barrelIncrement } from './barrel.js';
import { nosemi, alpha, beta, first, second, rest, quoted, missing, one, two, three, legacy, reSource, fn, viaHelper } from './nosemi.js'
import { gen, later, agen } from './async-gen.js';
import {} from './side-effect-2.js';
import './side-effect.js';

export const VERSION = 'fixture-1';

export function run() {
  reset();
  const before = { counter, total, label, liveCounter };
  increment();
  barrelIncrement();
  const after = { counter, total, label: `${label}`, liveCounter, viaKey: { counter: 'key', total }.counter };
  const modeBefore = mode();
  swapMode();
  const modeAfter = mode();
  const v = new Vec(3, 4).plus(Vec.from([1, 1]));
  const v3 = new Vec3(1, 2, 2);
  return {
    VERSION,
    math: [add(2, 3), times(4, 5), PI_ISH, TAU_ISH, square(9), renamedSquare(3), twice(4), E_ISH, twiceBase(2, 8)],
    sameFunction: barrelAdd === add,
    tricky: trickyReport(),
    closingTag,
    cycle: cycleInfo(),
    isEven: [isEven(4), isEven(5)],
    aName: A_NAME,
    evenAtLoad,
    before,
    after,
    modes: [modeBefore, modeAfter],
    vec: [v, v.lengthSq, v.secret(), Vec.ZERO, v3, v3.lengthSq, v3 instanceof Vec],
    nosemi: [nosemi(), alpha, beta, first, second, rest, quoted, missing, one, two, three, legacy, reSource, fn(), viaHelper],
    gen: [...gen(4)],
    sideEffects: globalThis.__glFixtureSideEffect,
    log: globalThis.__glFixtureLog.slice(),
  };
}

export async function runAsync() {
  const out = [];
  for await (const v of agen(3)) out.push(v);
  return { later: await later(41), agen: out };
}

export { add, times as product };
export { Vec } from './shapes.js';
export { counter, increment };
(globalThis.__glFixtureLog ||= []).push('entry:end');
