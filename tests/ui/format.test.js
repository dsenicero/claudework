// Formatters (ctx.fmt), the result badge text, icons, and source hygiene of src/ui.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fmt, num, yards, time, pct, titleCase, routeName, downDistance, lateral, depth, formatResult } from '../../src/ui/format.js';
import { ICONS, iconMarkup } from '../../src/ui/icons.js';
import { MOBILE_TABS } from '../../src/ui/panels/registry.js';
import { SHORTCUT_HELP } from '../../src/ui/shortcuts.js';
import { defaultPlay } from '../../src/offense/playbuilder.js';
import { runPlay } from '../../src/sim/engine.js';
import { formatEvent } from '../../src/sim/events.js';

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'ui');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test('number formatters', () => {
  assert.equal(num(3.14159), '3.1');
  assert.equal(num(3.14159, 3), '3.142');
  assert.equal(num(undefined), '-');
  assert.equal(num(NaN), '-');
  assert.equal(yards(17.3), '+17');
  assert.equal(yards(-6.6), '\u22127');
  assert.equal(yards(0.2), '0');
  assert.equal(yards(null), '-');
  assert.equal(time(2.613), '2.61s');
  assert.equal(time(null), '-');
  assert.equal(pct(0.4712), '47%');
  assert.equal(pct(0.4712, 1), '47.1%');
  assert.equal(titleCase('shallow_cross'), 'Shallow Cross');
  assert.equal(titleCase(null), '');
  assert.equal(routeName('shallow_cross'), 'shallow cross');
  assert.equal(lateral(11.5), 'L 11.5');
  assert.equal(lateral(-6), 'R 6.0');
  assert.equal(lateral(0.01), '0.0');
  assert.equal(depth(-5), '5.0 yd behind');
  assert.equal(depth(7), '7.0 yd beyond');
  assert.equal(depth(0), 'on the line');
  assert.equal(downDistance({ down: 1, distance: 10, losX: 45 }), '1st & 10 at OWN 35');
  assert.equal(downDistance(defaultPlay().situation), '1st & 10 at OWN 35');
  assert.equal(downDistance({ down: 3, distance: 0.4, losX: 60 }).startsWith('3rd & inches'), true);
  assert.equal(downDistance(null), '');
  for (const k of ['num', 'yards', 'time', 'pct', 'titleCase', 'routeName', 'downDistance', 'lateral', 'depth', 'yardLine', 'event', 'result']) {
    assert.equal(typeof fmt[k], 'function', `ctx.fmt.${k}`);
  }
  assert.equal(fmt.event, formatEvent);
});

test('result badge text: "Complete to Z +17 (dig) · TTT 2.61s" and the other outcomes', () => {
  const play = defaultPlay();
  const r = formatResult({ outcome: 'complete', yards: 17.2, targetId: 'Z', timeToThrow: 2.613, firstDown: false }, play);
  assert.equal(r.text, 'Complete to Z +17 (dig) \u00b7 TTT 2.61s');
  assert.equal(r.tone, 'good');
  assert.equal(r.headline, 'Complete to Z +17 (dig)');
  assert.equal(formatResult({ outcome: 'complete', yards: 17, targetId: 'Z', timeToThrow: 2.6, firstDown: true }, play).text, 'Complete to Z +17 (dig) \u00b7 TTT 2.60s \u00b7 1st down');
  assert.match(formatResult({ outcome: 'complete', yards: 65, targetId: 'Y', timeToThrow: 2.4, touchdown: true, firstDown: true }, play).text, /^TOUCHDOWN to Y \+65 \(.+\) \u00b7 TTT 2\.40s$/);
  assert.equal(formatResult({ outcome: 'complete', yards: -2, targetId: 'RB', timeToThrow: 3 }).tone, 'neutral');
  assert.equal(formatResult({ outcome: 'incomplete', targetId: 'H', timeToThrow: 2.9 }, play).text, 'Incomplete to H (shallow cross) \u00b7 TTT 2.90s');
  const int = formatResult({ outcome: 'interception', targetId: 'Z', interceptedById: 'FS', timeToThrow: 2.1 }, play);
  assert.equal(int.text, 'INT by FS, intended for Z \u00b7 TTT 2.10s');
  assert.equal(int.tone, 'bad');
  const sack = formatResult({ outcome: 'sack', yards: -7.2, tacklerId: 'RE', duration: 3.42, timeToThrow: null });
  assert.equal(sack.text, 'Sack \u22127 by RE \u00b7 3.42s');
  assert.equal(sack.tone, 'bad');
  assert.equal(formatResult({ outcome: 'scramble', yards: 6, duration: 5.1, firstDown: false }).text, 'Scramble +6 \u00b7 5.10s');
  assert.equal(formatResult({ outcome: 'throwaway', timeToThrow: 4 }).text, 'Throwaway \u00b7 TTT 4.00s');
  assert.equal(formatResult({ outcome: 'timeout' }).text, 'Play timed out');
  assert.equal(formatResult({ outcome: 'weird_thing' }).headline, 'Weird Thing');
  assert.deepEqual(formatResult(null), { text: 'No result yet', tone: 'neutral', headline: 'No result yet', detail: '' });
});

test('result badge on real plays: every seed formats to a known headline with the engine\'s own numbers', () => {
  const play = defaultPlay();
  for (const seed of [1, 2, 3, 12345, 99, 4242]) {
    const out = runPlay(play, { seed, record: false });
    const r = formatResult(out.result, play);
    assert.match(r.text, /^(Complete|TOUCHDOWN|Incomplete|INT|Sack|Scramble|Throwaway|Play timed out)/, `seed ${seed}: ${r.text}`);
    assert.ok(['good', 'bad', 'neutral'].includes(r.tone));
    if (out.result.outcome === 'complete') {
      assert.ok(r.text.includes(` to ${out.result.targetId} `));
      assert.ok(r.text.includes(`TTT ${out.result.timeToThrow.toFixed(2)}s`));
    }
    for (const e of out.events) assert.match(fmt.event(e), /^-?\d+\.\d\ds: ./);
  }
});

test('icons: inline SVG markup for every icon the shell references; unknown names fall back', () => {
  for (const name of ['play', 'pause', 'restart', 'stepBack', 'stepForward', 'loop', 'undo', 'redo', 'dice', 'plus', 'minus', 'fit', 'rotate', 'layers',
    'more', 'chevronDown', 'chevronUp', 'chevronLeft', 'chevronRight', 'close', 'check', 'edit', 'pointer', 'route', 'users', 'shield', 'film', 'chart',
    'list', 'eye', 'target', 'grid', 'sidebarLeft', 'sidebarRight', 'panelBottom', 'football', 'player', 'trash']) {
    assert.ok(typeof ICONS[name] === 'string' && ICONS[name].startsWith('<'), `icon ${name}`);
  }
  for (const t of MOBILE_TABS) assert.ok(ICONS[t.icon], `tab icon ${t.icon}`);
  const svg = iconMarkup('play', 20);
  assert.match(svg, /^<svg[^>]+viewBox="0 0 24 24"/);
  assert.match(svg, /width="20"/);
  assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(svg), 'no external references');
  assert.equal(iconMarkup('definitely-not-an-icon', 16).includes(ICONS.dot), true);
  assert.ok(SHORTCUT_HELP.length >= 8 && SHORTCUT_HELP.every((k) => k.length === 2));
});

test('src/ui hygiene: named-export ES modules, no frameworks or external assets, placeholders replaced', () => {
  const files = walk(UI);
  const js = files.filter((f) => f.endsWith('.js'));
  assert.ok(js.length >= 25);
  for (const f of js) {
    const src = readFileSync(f, 'utf8');
    const rel = path.relative(UI, f);
    assert.ok(!/BASELINE STUB/.test(src), `${rel}: stub header left behind`);
    assert.ok(!/^\s*export\s+default\b/m.test(src), `${rel}: default export`);
    assert.ok(!/^\s*export\s+\*/m.test(src), `${rel}: export *`);
    assert.ok(!/import\s+\*\s+as/.test(src), `${rel}: import * as`);
    assert.ok(!/\bimport\s*\(/.test(src), `${rel}: dynamic import`);
    assert.ok(!/\brequire\s*\(/.test(src), `${rel}: require`);
    assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(src), `${rel}: external URL`);
    assert.ok(!/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(src) || rel === 'icons.js', `${rel}: HTML string injection`);
    assert.ok(!/\beval\s*\(|new Function\b/.test(src), `${rel}: eval`);
    for (const m of src.matchAll(/from\s+'([^']+)'/g)) assert.ok(/^\.\.?\//.test(m[1]) && m[1].endsWith('.js'), `${rel}: import '${m[1]}' must be relative with .js`);
  }
  const css = readFileSync(path.join(UI, 'styles.css'), 'utf8');
  assert.ok(!/@import|https?:\/\//.test(css.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')), 'styles.css: no external assets');
  for (const token of ['--gl-bg', '--gl-surface', '--gl-fg', '--gl-accent', '--gl-hit', '--gl-safe-b', 'overscroll-behavior', 'touch-action: none', 'prefers-reduced-motion', ':focus-visible']) {
    assert.ok(css.includes(token), `styles.css has ${token}`);
  }
  const html = readFileSync(path.join(UI, 'index.template.html'), 'utf8');
  assert.equal(html.split('/*__CSS__*/').length, 2, 'one CSS slot');
  assert.equal(html.split('/*__JS__*/').length, 2, 'one JS slot');
  assert.match(html, /<meta name="viewport" content="[^"]*width=device-width[^"]*viewport-fit=cover/);
  assert.ok(!/<(script|link)[^>]+(src|href)="https?:/.test(html), 'no external scripts or stylesheets');
  const main = readFileSync(path.join(UI, 'main.js'), 'utf8');
  assert.match(main, /window\.__GL_BOOT_OK = true/);
  assert.match(main, /window\.__GL = /);
});

test('the simulation is reached only through the store: no UI module steps a world or edits a recording', () => {
  for (const f of walk(UI).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(f, 'utf8');
    const rel = path.relative(UI, f).split(path.sep).join('/');
    const engine = /from\s+'[^']*sim\/engine\.js'/.test(src);
    if (rel !== 'store.js') assert.ok(!engine, `${rel} imports the engine (only store.js may, for runSim)`);
    assert.ok(!/from\s+'[^']*sim\/(world|kinematics|qbBrain|coverageBrain|linePlay|ball|catch|carrier|pursuit|routeRunner|matchRules|perception)\.js'/.test(src), `${rel} imports a simulation subsystem`);
    assert.ok(!/\brecording\.(frames|events|meta|statics|result)\b[^;\n]*[^=!<>]=[^=]/.test(src), `${rel} assigns into a recording`);
  }
  const store = readFileSync(path.join(UI, 'store.js'), 'utf8');
  assert.match(store, /runPlay\(clonePlay\(/, 'runSim hands the engine a clone of the play');
  assert.ok(!/\bstep\b\s*[,}]/.test(store.match(/import\s*\{[^}]*\}\s*from\s*'\.\.\/sim\/engine\.js'/)[0]), 'store does not import step');
});
