(globalThis.__glFixtureLog ||= []).push('tricky');
// import { nope } from './does-not-exist.js';
/* export default 42;
   import * as ns from 'x';
   export * from './nope.js'; */
import { add } from './math.js'; // trailing comment: import('./x.js')

const s1 = 'import { a } from "./nope.js"; export default 1;';
const s2 = "export * from './nope.js'";
const s3 = 'it\'s an import("x") // not a comment';
const s4 = "line \
continuation with export default";
const t1 = `export { x } from './nope.js'
import './multi-line-template.js'
${add(1, 2)} and ${`nested ${'import("y")'} ${add(2, 2)} ${{ export: 5 }.export}`} } { \` \${ import('z')`;
const r1 = /import\s*\(/g;
const r2 = /[/]export {/;
const r3 = /["'`]/;
const r4 = /export default \/\/ [^/\]]+$/i;
const div = (a, b, g) => a / b / g; // two divisions, not a regex: import('nope')
const afterParen = (4 + 4) / 2 / 1;
const afterBracket = [8][0] / 2 / 1;
const obj = { import: 1, export: 2, from: 3, as: 4, default: 5 };
const viaDot = obj.import + obj.export + obj.from + obj.as + obj.default;

class Keywords {
  import() { return 'method import'; }
  export() { return 'method export'; }
  static from() { return new Keywords(); }
}

function regexAfterControl(x) {
  if (x) /re/.test('re');
  return x ? /a\/b/.source : 'no';
}

const label = 'a' /* import './c.js' */ + 'b'; // export const zz = 1
const url = 'http://example.invalid/not-a-comment'; // this part is a comment

export const closingTag = '</script><!-- <script> </SCRIPT>';

export function trickyReport() {
  const k = Keywords.from();
  r1.lastIndex = 0; // the `g` flag makes test() stateful
  return {
    s1, s2, s3, s4, t1,
    regexes: [r1.source, r2.source, r3.source, r4.source, r1.flags],
    matches: [r1.test('import ('), r2.test('/export {'), r3.test('`'), r4.test('EXPORT DEFAULT // x')],
    div: div(100, 5, 2),
    afterParen,
    afterBracket,
    viaDot,
    methods: [k.import(), k.export()],
    regexAfterControl: [regexAfterControl(true), regexAfterControl(false)],
    label,
    url,
    closingTag,
  };
}
