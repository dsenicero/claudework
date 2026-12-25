// GRIDIRON LAB - film-study overlay catalogue: ids, groups, plain-English descriptions, legend entries, the canvas
// palette and the presets of the overlay menu. Pure data + pure helpers (no DOM), shared by the canvas drawing code
// (draw.js), the menu (src/ui/overlayMenu.js) and the tests, so the legend can never drift from what is drawn.

/** Canvas colours. The tones match the --gl-good / --gl-warn / --gl-bad / --gl-info / --gl-accent tokens. */
export const PALETTE = Object.freeze({
  good: '#4cc38a',
  warn: '#e3b341',
  bad: '#f0616d',
  info: '#7db4ff',
  accent: '#35d0ba',
  neutral: 'rgba(205,214,224,0.8)',
  faint: 'rgba(205,214,224,0.4)',
  conflict: '#e879c7',
  vision: 'rgba(255,240,190,0.9)',
  visionFill: 'rgba(255,240,190,0.10)',
  ball: '#f3c38a',
  ink: 'rgba(240,244,248,0.95)',
  halo: 'rgba(8,12,16,0.82)',
  // from renderer/basicOverlays.js (legend only)
  route: 'rgba(250,236,190,0.92)',
  zoneDeep: 'rgba(125,180,255,0.75)',
  zoneUnder: 'rgba(242,205,90,0.75)',
  man: 'rgba(255,150,130,0.9)',
  trailOff: 'rgba(238,242,246,0.7)',
  trailDef: 'rgba(238,112,92,0.7)',
});

/** Menu group order. Overlays of other features keep their own group names and are listed after these. */
export const GROUP_ORDER = Object.freeze(['Offense', 'Defense', 'Quarterback', 'Protection', 'Movement']);

/**
 * Every overlay the menu knows how to explain. `own: true` = registered by this feature (draw.js); the others are the
 * foundation overlays (renderer/basicOverlays.js) and appear here only for their description and legend.
 * legend: [{ color, mark: 'line' | 'dash' | 'ring' | 'fill' | 'dot', text }]
 */
export const OVERLAY_INFO = Object.freeze([
  {
    id: 'routes', group: 'Offense',
    about: 'The routes as drawn. Numbers are the quarterback\'s read order.',
    legend: [{ color: PALETTE.route, mark: 'line', text: 'Route as drawn (dashed = check, then release)' }],
  },
  {
    id: 'separation', own: true, label: 'Separation', group: 'Offense', order: 110, layer: 'under',
    about: 'A ring around each eligible receiver out to his nearest defender, with the distance in yards.',
    legend: [
      { color: PALETTE.good, mark: 'ring', text: 'Open: 3 yd or more' },
      { color: PALETTE.warn, mark: 'ring', text: 'Contested: 1.5 to 3 yd' },
      { color: PALETTE.bad, mark: 'ring', text: 'Covered: under 1.5 yd' },
    ],
  },
  {
    id: 'zones', group: 'Defense',
    about: 'Each zone defender\'s area and the landmark he drops to.',
    legend: [
      { color: PALETTE.zoneDeep, mark: 'fill', text: 'Deep zone' },
      { color: PALETTE.zoneUnder, mark: 'fill', text: 'Underneath zone (dashed edge = pattern-match)' },
    ],
  },
  {
    id: 'man', group: 'Defense',
    about: 'Who each man defender, double or spy is assigned to.',
    legend: [{ color: PALETTE.man, mark: 'dash', text: 'Man assignment (dotted = spy)' }],
  },
  {
    id: 'leverage', own: true, label: 'Leverage', group: 'Defense', order: 120, layer: 'over',
    about: 'Where each cover defender sits on his receiver: inside or outside, over the top or underneath.',
    legend: [
      { color: PALETTE.info, mark: 'line', text: 'Over the top (defender is deeper)' },
      { color: PALETTE.warn, mark: 'line', text: 'Underneath / trailing (defender is shallower)' },
      { color: PALETTE.neutral, mark: 'line', text: 'Even depth' },
    ],
  },
  {
    id: 'conflict', own: true, label: 'Stretched zones (live)', group: 'Defense', order: 130, layer: 'under', modes: ['replay'],
    about: 'Live, from positions at the current tick: zone defenders with a receiver on each side of them, or one high and one low. A quick highlight only - the Conflicts panel (and its "Conflict binds" overlay) is the analysis that names the bind and who comes open.',
    legend: [{ color: PALETTE.conflict, mark: 'ring', text: 'Defender in a bind, tied to the two receivers stressing him' }],
  },
  {
    id: 'qb-vision', own: true, label: 'QB vision + read', group: 'Quarterback', order: 140, layer: 'under', modes: ['replay'],
    about: 'The quarterback\'s recorded field of vision and the receiver he is reading right now.',
    legend: [
      { color: PALETTE.vision, mark: 'fill', text: 'Vision cone (what he can see this instant)' },
      { color: PALETTE.accent, mark: 'ring', text: 'Current read, with its place in the progression' },
    ],
  },
  {
    id: 'lanes', own: true, label: 'Throwing lanes', group: 'Quarterback', order: 150, layer: 'under',
    about: 'The line from the quarterback to each eligible receiver, coloured by what stands in it.',
    legend: [
      { color: PALETTE.good, mark: 'line', text: 'Clear lane' },
      { color: PALETTE.warn, mark: 'line', text: 'Tight: a defender within 2.2 yd of the lane' },
      { color: PALETTE.bad, mark: 'line', text: 'Blocked: the QB judged it blocked, or a defender is within 1.1 yd' },
    ],
  },
  {
    id: 'windows', own: true, label: 'Throw windows', group: 'Quarterback', order: 160, layer: 'under', modes: ['replay'],
    about: 'How open the quarterback rates each receiver, and the size of the window at the projected catch point.',
    legend: [
      { color: PALETTE.good, mark: 'ring', text: 'Open window (gauge around the receiver fills as it opens)' },
      { color: PALETTE.warn, mark: 'ring', text: 'Tight window' },
      { color: PALETTE.bad, mark: 'ring', text: 'Closed window' },
      { color: PALETTE.neutral, mark: 'dash', text: 'Circle at the catch point: yards to the nearest defender at arrival' },
    ],
  },
  {
    id: 'catch-point', own: true, label: 'Catch points + ball flight', group: 'Quarterback', order: 170, layer: 'over', modes: ['replay'],
    about: 'Where the quarterback projects each catch, then the ball\'s real path, height and landing spot.',
    legend: [
      { color: PALETTE.neutral, mark: 'dot', text: 'Projected catch point (with completion chance)' },
      { color: PALETTE.ball, mark: 'line', text: 'Ball flight: the arc is lifted by its height above the turf' },
      { color: PALETTE.ball, mark: 'dash', text: 'Ground track to the landing spot' },
      { color: PALETTE.good, mark: 'dot', text: 'Where the ball was caught (red = intercepted or broken up)' },
    ],
  },
  {
    id: 'pressure', own: true, label: 'Pressure + pocket', group: 'Protection', order: 180, layer: 'under',
    about: 'The pocket the blockers form around the quarterback and how close each rusher is to getting home.',
    legend: [
      { color: PALETTE.good, mark: 'fill', text: 'Pocket (turns amber, then red, as recorded pressure rises)' },
      { color: PALETTE.bad, mark: 'line', text: 'Free rusher, with his time to the quarterback' },
      { color: PALETTE.faint, mark: 'dash', text: 'Blocked rusher, with his distance' },
    ],
  },
  {
    id: 'blocking', own: true, label: 'Blocking engagements', group: 'Protection', order: 190, layer: 'over', modes: ['replay'],
    about: 'Who is locked up with whom, and who is winning from how the pair is moving.',
    legend: [
      { color: PALETTE.good, mark: 'line', text: 'Blocker holding his ground' },
      { color: PALETTE.warn, mark: 'line', text: 'Even: the rusher is gaining slowly' },
      { color: PALETTE.bad, mark: 'line', text: 'Rusher winning: he is driving at the quarterback' },
    ],
  },
  {
    id: 'trails', group: 'Movement',
    about: 'Where every player has actually run so far.',
    legend: [
      { color: PALETTE.trailOff, mark: 'line', text: 'Offense' },
      { color: PALETTE.trailDef, mark: 'line', text: 'Defense' },
    ],
  },
  {
    id: 'velocity', group: 'Movement',
    about: 'An arrow showing where each player will be in 0.4 s at his present speed.',
    legend: [{ color: PALETTE.neutral, mark: 'line', text: 'Velocity (longer = faster)' }],
  },
  {
    id: 'pursuit', own: true, label: 'Pursuit angles', group: 'Movement', order: 200, layer: 'under', modes: ['replay'],
    about: 'After the catch: the straight line each defender needs to cut off the ball carrier, graded against where he is really running.',
    legend: [
      { color: PALETTE.good, mark: 'line', text: 'On a good angle (within 20 degrees)' },
      { color: PALETTE.warn, mark: 'line', text: 'Off line (20 to 45 degrees)' },
      { color: PALETTE.bad, mark: 'line', text: 'Poor angle' },
      { color: PALETTE.faint, mark: 'dash', text: 'Cannot cut him off: pure chase' },
    ],
  },
]);

/**
 * Presets of the overlay menu. `on` lists the catalogue overlays a preset switches ON; every other catalogue overlay
 * is switched OFF. on: null = each overlay's own default. Overlays of other features are never touched.
 */
export const PRESETS = Object.freeze([
  { id: 'default', label: 'Default', about: 'The view the app starts with.', on: null },
  { id: 'coverage', label: 'Coverage study', about: 'Zones, man lines, leverage, separation and conflicts.', on: ['routes', 'zones', 'man', 'leverage', 'separation', 'conflict', 'pursuit'] },
  { id: 'protection', label: 'Protection study', about: 'The pocket, the rush and every block.', on: ['pressure', 'blocking', 'trails'] },
  { id: 'qb', label: 'QB study', about: 'Vision, read, lanes, windows and the ball.', on: ['routes', 'qb-vision', 'lanes', 'windows', 'catch-point'] },
  { id: 'clean', label: 'Clean', about: 'Routes only.', on: ['routes'] },
]);

/** Catalogue entry by overlay id, or null. */
export function overlayInfo(id) {
  for (let i = 0; i < OVERLAY_INFO.length; i++) if (OVERLAY_INFO[i].id === id) return OVERLAY_INFO[i];
  return null;
}

/** Preset by id, or null. */
export function presetById(id) {
  for (let i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === id) return PRESETS[i];
  return null;
}

function currentValue(def, overlays) {
  const v = overlays ? overlays[def.id] : undefined;
  return v === undefined ? !!def.defaultOn : !!v;
}

/**
 * What a preset would set: [{ id, value }] for every registered, visible overlay that is in the catalogue.
 * `defs` = the overlay registry list ([{ id, defaultOn, hidden }]).
 */
export function presetTargets(preset, defs) {
  const out = [];
  if (!preset) return out;
  for (let i = 0; i < defs.length; i++) {
    const d = defs[i];
    if (d.hidden || !overlayInfo(d.id)) continue;
    out.push({ id: d.id, value: preset.on === null ? !!d.defaultOn : preset.on.indexOf(d.id) >= 0 });
  }
  return out;
}

/** Only the entries of presetTargets that differ from the current toggles (state.overlays). */
export function presetChanges(preset, defs, overlays) {
  const t = presetTargets(preset, defs);
  const out = [];
  for (let i = 0; i < t.length; i++) {
    const d = defs.find((x) => x.id === t[i].id);
    if (currentValue(d, overlays) !== t[i].value) out.push(t[i]);
  }
  return out;
}

/** Id of the first preset the current toggles match exactly, or null. */
export function activePreset(defs, overlays) {
  for (let i = 0; i < PRESETS.length; i++) {
    const t = presetTargets(PRESETS[i], defs);
    if (t.length && presetChanges(PRESETS[i], defs, overlays).length === 0) return PRESETS[i].id;
  }
  return null;
}

/** Sort registry groups ([{ group, items }]) into GROUP_ORDER, unknown groups after them in their existing order. */
export function sortGroups(groups) {
  const rank = (g) => {
    const i = GROUP_ORDER.indexOf(g.group);
    return i < 0 ? GROUP_ORDER.length : i;
  };
  return groups.map((g, i) => ({ g, i })).sort((a, b) => rank(a.g) - rank(b.g) || a.i - b.i).map((x) => x.g);
}

/**
 * Legend rows for the overlays that are switched on and drawn in this mode:
 * [{ id, label, about, idle (true = on, but only drawn in the other mode), legend }].
 */
export function legendFor(defs, overlays, mode) {
  const out = [];
  for (let i = 0; i < defs.length; i++) {
    const d = defs[i];
    if (d.hidden || !currentValue(d, overlays)) continue;
    const info = overlayInfo(d.id);
    if (!info) continue;
    out.push({ id: d.id, label: d.label, about: info.about, idle: !!d.modes && d.modes.indexOf(mode) < 0, legend: info.legend });
  }
  return out;
}
