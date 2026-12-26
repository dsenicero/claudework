(globalThis.__glFixtureLog ||= []).push('cycle-a:start');
// cycle-a <-> cycle-b import each other. Evaluation order: b runs to completion first, then a.
import { isOdd, B_NAME, describeB, tableB } from './cycle-b.js';

export const A_NAME = 'module-a';

export function isEven(n) {
  return n === 0 ? true : isOdd(n - 1);
}

export function cycleInfo() {
  // Imported names used as shorthand property, property key, method name, and shadowed by a parameter.
  const shorthand = { isOdd, B_NAME };
  const keyed = { B_NAME: 'key, not a reference', describeB() { return 'own method'; } };
  const shadowed = ((B_NAME) => `${B_NAME}!`)('local value');
  return {
    shorthandName: shorthand.B_NAME,
    shorthandCall: shorthand.isOdd(3),
    keyed: keyed.B_NAME,
    method: keyed.describeB(),
    shadowed,
    imported: B_NAME,
    described: describeB(),
    table: tableB(),
    even10: isEven(10),
    even7: isEven(7),
  };
}
(globalThis.__glFixtureLog ||= []).push('cycle-a:end');
