#!/usr/bin/env node
// "Watch it like a coach": run ONE play and print the decision / event log plus ASCII field snapshots at the key
// moments (snap, 1.0 s, 2.0 s, release, arrival, end).
//
//   node scripts/trace.mjs [--coverage id] [--concept id] [--formation id] [--personnel id] [--front id]
//                          [--defpersonnel id] [--seed n] [--ascii] [--defense] [--routes] [--all-events]
//                          [--at 1.5,2.5] [--quiet]
//
//   --ascii       print the field snapshots (off by default: the log only)
//   --defense     with each snapshot, one line per coverage defender: what he is playing right now
//   --routes      with each snapshot, one line per receiver: route progress, separation, QB window score
//   --all-events  print every event (default: hides per-rep line noise such as block_win)
//   --at          extra snapshot times (seconds after the snap)
//
// The world is stepped here with the real engine (createWorld / step); nothing is re-simulated or estimated.

import { defaultPlay, buildPlay, DEFAULT_PLAY_SPEC } from '../src/offense/playbuilder.js';
import { COVERAGE_BY_ID } from '../src/defense/coverages.js';
import { createWorld, step } from '../src/sim/engine.js';
import { formatEvent } from '../src/sim/events.js';
import { describeDefender, isCoverageDefender } from '../src/sim/coverageBrain.js';
import { routeProgress } from '../src/sim/routeRunner.js';
import { pocketInfo } from '../src/sim/linePlay.js';
import { DT, OFFENSE_COUNT, FIELD } from '../src/core/constants.js';

function parseArgs(argv) {
  const o = { seed: undefined, ascii: false, defense: false, routes: false, allEvents: false, at: [], quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--coverage') o.coverage = next();
    else if (a === '--concept') o.concept = next();
    else if (a === '--formation') o.formation = next();
    else if (a === '--personnel') o.personnel = next();
    else if (a === '--front') o.front = next();
    else if (a === '--defpersonnel') o.defPersonnel = next();
    else if (a === '--seed') o.seed = Number(next());
    else if (a === '--ascii') o.ascii = true;
    else if (a === '--defense') o.defense = true;
    else if (a === '--routes') o.routes = true;
    else if (a === '--all-events') o.allEvents = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--at') o.at = next().split(',').map(Number).filter((n) => Number.isFinite(n));
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

function makePlay(o) {
  const d = DEFAULT_PLAY_SPEC;
  const defense = {
    personnel: o.defPersonnel || d.defense.personnel,
    frontId: o.front || d.defense.frontId,
    coverageId: o.coverage || d.defense.coverageId,
  };
  if (!o.concept && !o.formation && !o.personnel) return defaultPlay({ defense });
  return buildPlay({
    formationId: o.formation || d.formationId,
    personnel: o.personnel || d.personnel,
    conceptId: o.concept || d.conceptId,
    defense,
    situation: d.situation,
    seed: d.seed,
  });
}

// ASCII field: offense attacks UP the page. One column per yard across the field (offense's left on the left of
// the page), one row per yard of depth. Offense in upper case labels, defense in lower case, ball '*'.
function snapshot(world, label) {
  const lines = [];
  const losX = world.losX;
  let xMin = losX - 10;
  let xMax = losX + 26;
  for (const p of world.players) {
    if (p.x > xMax - 1) xMax = Math.min(FIELD.LENGTH, Math.ceil(p.x) + 2);
    if (p.x < xMin + 1) xMin = Math.max(0, Math.floor(p.x) - 2);
  }
  if (world.ball.x > xMax - 1) xMax = Math.min(FIELD.LENGTH, Math.ceil(world.ball.x) + 2);
  const W = 54;
  const rows = [];
  for (let x = xMax; x >= xMin; x--) {
    const row = new Array(W).fill(' ');
    if (x === Math.round(losX)) row.fill('-');
    else if (x === Math.round(world.firstDownX)) for (let c = 0; c < W; c += 2) row[c] = '.';
    else if ((x - 10) % 5 === 0) for (let c = 0; c < W; c += 6) row[c] = ':';
    rows.push({ x, row });
  }
  const put = (x, y, text) => {
    const r = xMax - Math.round(x);
    if (r < 0 || r >= rows.length) return;
    // offense's left (+y) at the left of the page
    let c = Math.round(FIELD.WIDTH - y) - (text.length >> 1);
    if (c < 0) c = 0;
    if (c + text.length > W) c = W - text.length;
    for (let k = 0; k < text.length; k++) rows[r].row[c + k] = text[k];
  };
  const short = (p) => {
    if (p.team === 'O') return p.id.length > 2 ? p.id.slice(0, 2) : p.id;
    const id = p.id.toLowerCase();
    return id.length > 3 ? id.slice(0, 3) : id;
  };
  // draw linemen first so skill players overwrite them
  const order = world.players.slice().sort((a, b) => (a.pos === 'OL' || a.pos === 'DE' || a.pos === 'DT' ? 0 : 1) - (b.pos === 'OL' || b.pos === 'DE' || b.pos === 'DT' ? 0 : 1));
  for (const p of order) put(p.x, p.y, short(p));
  const b = world.ball;
  if (b.state === 'air' || b.state === 'loose') put(b.x, b.y, '*');
  const t = ((world.tick - world.snapTick) * DT).toFixed(2);
  lines.push(`--- ${label}  t=${t}s  phase=${world.phase}  ball=${b.state}${b.state === 'air' ? ` z=${b.z.toFixed(1)}` : ''}${b.carrier >= 0 ? ` (${world.players[b.carrier].id})` : ''} ---`);
  for (const r of rows) lines.push(`${String(r.x - 10).padStart(3)} |${r.row.join('')}|`);
  lines.push('     L' + ' '.repeat(W - 2) + 'R');
  return lines.join('\n');
}

function receiverLines(world) {
  const out = [];
  const m = world.metrics;
  const prog = {};
  for (const idx of world.eligible) {
    const p = world.players[idx];
    routeProgress(world, idx, prog);
    const nd = m.nearestDefenderIdx[idx];
    out.push(`   ${p.id.padEnd(3)} ${p.state.padEnd(9)} leg ${prog.leg}/${prog.legs}${prog.done ? ' done' : ''}  at (${(p.x - world.losX).toFixed(1)}, ${(p.y - world.ballY).toFixed(1)}) v=${p.speed.toFixed(1)}  sep ${m.separation[idx] >= 0 ? m.separation[idx].toFixed(1) : ' - '}${nd >= 0 ? ` (${world.players[nd].id})` : ''}  window ${m.windowScore[idx].toFixed(2)}${m.laneBlocked[idx] ? ' LANE' : ''}`);
  }
  return out;
}

function defenderLines(world) {
  const out = [];
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const p = world.players[i];
    if (!isCoverageDefender(p)) continue;
    out.push(`   ${p.id.padEnd(4)} ${p.state.padEnd(13)} at (${(p.x - world.losX).toFixed(1)}, ${(p.y - world.ballY).toFixed(1)}) v=${p.speed.toFixed(1)}  ${describeDefender(world, i)}`);
  }
  return out;
}

function pocketLine(world) {
  const pk = pocketInfo(world, {});
  const qb = world.players[world.qb.idx];
  return `   QB at (${(qb.x - world.losX).toFixed(1)}, ${(qb.y - world.ballY).toFixed(1)}) ${qb.state}  pressure ${pk.pressure.toFixed(2)} (${pk.side}/${pk.kind})  integrity ${pk.integrity.toFixed(2)}  free rushers ${pk.freeCount}  min time-to-QB ${Number.isFinite(pk.minTimeToQb) ? pk.minTimeToQb.toFixed(2) : '-'}`;
}

const NOISE = { block_win: 1 };

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log('node scripts/trace.mjs [--coverage id] [--concept id] [--formation id] [--seed n] [--ascii] [--defense] [--routes] [--all-events] [--at 1.5,2.5]');
    return 0;
  }
  if (o.coverage && !COVERAGE_BY_ID[o.coverage]) throw new Error(`unknown coverage ${o.coverage} (have: ${Object.keys(COVERAGE_BY_ID).join(', ')})`);
  const play = makePlay(o);
  const world = createWorld(play, { seed: o.seed, record: false });
  console.log(`${play.name}  [coverage ${play.defense.coverageId}, seed ${world.seed}]`);
  if (!o.quiet) {
    console.log('Progression: ' + play.offense.qb.progression.map((r) => `${r.targetId}${r.kind !== 'read' ? `(${r.kind})` : ''}`).join(' > ')
      + `   protection: ${play.offense.protection.scheme}   drop: ${play.offense.qb.dropType}`);
    console.log('Routes: ' + play.offense.players.filter((p) => p.route).map((p) => `${p.id} ${p.route.name}${p.role === 'check_release' ? ' (check-release)' : ''}`).join(', '));
    console.log('Defense: ' + play.defense.players.map((p) => {
      const a = p.assignment;
      const what = a.type === 'zone' ? a.zone : a.type === 'man' ? `man ${a.targetId}` : a.type === 'match' ? `match ${a.rule}` : a.type === 'rush' || a.type === 'blitz' ? `${a.type} ${a.lane}` : a.type;
      return `${p.id}:${what}`;
    }).join('  '));
  }

  const marks = new Map(); // tick -> label
  const sec = (s) => world.snapTick + Math.round(s / DT);
  marks.set(world.snapTick, 'SNAP');
  marks.set(sec(1), '1.0 s');
  marks.set(sec(2), '2.0 s');
  for (const t of o.at) marks.set(sec(t), `${t.toFixed(2)} s`);
  let printed = 0;
  let sawThrow = false;
  let sawArrival = false;
  const detail = (label) => {
    if (o.ascii) console.log(snapshot(world, label));
    else console.log(`--- ${label} t=${((world.tick - world.snapTick) * DT).toFixed(2)}s ---`);
    if (o.routes || o.ascii) for (const l of receiverLines(world)) console.log(l);
    if (o.defense) for (const l of defenderLines(world)) console.log(l);
    if (o.routes || o.ascii) console.log(pocketLine(world));
  };
  const limit = world.maxTick + 2;
  while (world.phase !== 'dead' && world.tick < limit) {
    const tick = world.tick;
    step(world);
    // events of this tick
    for (; printed < world.events.length; printed++) {
      const e = world.events[printed];
      if (!o.allEvents && NOISE[e.type]) continue;
      console.log(`  ${formatEvent(e)}`);
    }
    world.tick = tick; // label the snapshot with the tick just simulated
    if (marks.has(tick) && world.phase !== 'dead') detail(marks.get(tick));
    if (!sawThrow && world.stats.throwTick >= 0) {
      sawThrow = true;
      detail('RELEASE');
    }
    if (sawThrow && !sawArrival && world.ball.state !== 'air') {
      sawArrival = true;
      if (world.phase !== 'dead') detail('ARRIVAL');
    }
    if (world.phase === 'dead') detail('END');
    world.tick = tick + (world.phase === 'dead' ? 0 : 1);
    if (world.phase === 'dead') break;
  }
  const r = world.result;
  if (r) {
    console.log(`RESULT: ${r.outcome}  yards ${r.yards}  air ${r.airYards}  yac ${r.yac}  target ${r.targetId}  TTT ${r.timeToThrow}  pressure@${r.timeToPressure}  reads ${r.readSequence.join('>')}  estComp ${r.estCompletionProb}  estInt ${r.estInterceptionProb}`);
  }
  return 0;
}

process.exitCode = main();
