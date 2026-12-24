(globalThis.__glFixtureLog ||= []).push('counter');

// `export let` bindings are live: importers must observe later mutations.
export let counter = 0;
export let total = 10, label = 'start';

export function increment() {
  counter++;
  total += 5;
  label = `count:${counter}`;
  return counter;
}

export function reset() { counter = 0; total = 10; label = 'start'; mode = initialMode; }

// A function declaration that is reassigned later is a live binding too.
export function mode() { return 'initial'; }
const initialMode = mode;
export function swapMode() { mode = function swapped() { return 'swapped'; }; }
