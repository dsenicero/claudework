(globalThis.__glFixtureLog ||= []).push('cycle-b:start');
import { isEven, A_NAME } from './cycle-a.js';

export const B_NAME = 'module-b';

// `isEven` is a hoisted function in cycle-a, so it is already callable while cycle-a is mid-evaluation.
export const evenAtLoad = isEven(0);

export function isOdd(n) {
  return n === 0 ? false : isEven(n - 1);
}

// A_NAME is a const in cycle-a that is NOT initialised yet while this module evaluates;
// reading it later (inside a function) must see the live value.
export function describeB() {
  return `${B_NAME} sees ${A_NAME}`;
}

class Holder {
  isEven() { return 'class method'; }
  get A_NAME() { return 'class getter'; }
  static make() { return new Holder(); }
}

export function tableB() {
  const h = Holder.make();
  return {
    isEven,
    A_NAME,
    nested: { A_NAME, other: 1 },
    list: [A_NAME, isEven(3), h.isEven(), h.A_NAME],
    keyOnly: { A_NAME: 'a key', isEven: 'another key' },
    ternary: isEven(2) ? A_NAME : isEven,
    typeofFn: typeof isEven,
  };
}
(globalThis.__glFixtureLog ||= []).push('cycle-b:end');
