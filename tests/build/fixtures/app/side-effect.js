// A module imported only for its side effect.
(globalThis.__glFixtureLog ||= []).push('side-effect');
globalThis.__glFixtureSideEffect = (globalThis.__glFixtureSideEffect || 0) + 1;
