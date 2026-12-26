(globalThis.__glFixtureLog ||= []).push('math');

export function add(a, b) {
  return a + b;
}

export function mul(a, b) { return a * b; }

function squareImpl(x) { return mul(x, x); }

export const PI_ISH = 3.14, TAU_ISH = PI_ISH * 2;

export { squareImpl as square };
