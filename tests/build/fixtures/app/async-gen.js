(globalThis.__glFixtureLog ||= []).push('async-gen');

export function* gen(n) {
  for (let i = 0; i < n; i++) yield i * i;
}

export async function later(value) {
  const v = await Promise.resolve(value);
  return v + 1;
}

export async function* agen(n) {
  for (let i = 0; i < n; i++) yield await later(i);
}
