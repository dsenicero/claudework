(globalThis.__glFixtureLog ||= []).push('barrel');
// Re-exports (with and without renaming) plus a local re-export of an imported binding.
export { add, mul as twiceBase } from './math.js';
export {
  counter as liveCounter,
  increment,
} from './counter.js';
import { square } from './math.js';
export { square as renamedSquare };

export const E_ISH = 2.718;
export function twice(x) { return square(x) / x * 2; }
