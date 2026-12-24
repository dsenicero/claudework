// GRIDIRON LAB - inline SVG icon set (24 x 24, stroke = currentColor). No external assets.
// icon('play') -> SVGElement; ICONS[name] is the inner markup. Unknown names fall back to a dot.

const NS = 'http://www.w3.org/2000/svg';

export const ICONS = Object.freeze({
  play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none"/>',
  restart: '<path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v4.5h4.5"/>',
  stepBack: '<path d="M18 5.5v13L8.5 12z" fill="currentColor" stroke="none"/><path d="M6 5v14"/>',
  stepForward: '<path d="M6 5.5v13l9.5-6.5z" fill="currentColor" stroke="none"/><path d="M18 5v14"/>',
  loop: '<path d="M17 2.5l3 3-3 3"/><path d="M4 11V9.5a4 4 0 0 1 4-4h12"/><path d="M7 21.5l-3-3 3-3"/><path d="M20 13v1.5a4 4 0 0 1-4 4H4"/>',
  undo: '<path d="M8 6L4 10l4 4"/><path d="M4 10h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="M16 6l4 4-4 4"/><path d="M20 10H10a6 6 0 0 0 0 12h3"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="8.6" cy="8.6" r="1.1" fill="currentColor"/><circle cx="15.4" cy="15.4" r="1.1" fill="currentColor"/><circle cx="12" cy="12" r="1.1" fill="currentColor"/><circle cx="15.4" cy="8.6" r="1.1" fill="currentColor"/><circle cx="8.6" cy="15.4" r="1.1" fill="currentColor"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  rotate: '<path d="M20 11a8 8 0 1 0-2.3 6.2"/><path d="M20 5v6h-6"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12.5l9 5 9-5"/><path d="M3 17l9 5 9-5"/>',
  more: '<circle cx="12" cy="5" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="19" r="1.6" fill="currentColor"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
  chevronUp: '<path d="M6 15l6-6 6 6"/>',
  chevronLeft: '<path d="M15 6l-6 6 6 6"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  edit: '<path d="M4 20h4l10.5-10.5-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  pointer: '<path d="M6 3.5l12 9-5.2 1 3 6-2.4 1.2-3-6L6 18.5z"/>',
  route: '<circle cx="6" cy="18" r="2.4"/><path d="M6 15.6V11a3 3 0 0 1 3-3h7"/><path d="M13.5 4.5L17 8l-3.5 3.5"/>',
  users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 20c.4-3.6 2.8-5.5 6-5.5s5.600 1.900 6 5.500"/><circle cx="17" cy="9.500" r="2.400"/><path d="M17.500 14.600c2 .4 3.200 2 3.500 4.400"/>',
  shield: '<path d="M12 3l7.500 2.800v5.700c0 4.500-3 7.900-7.500 9.500-4.500-1.600-7.500-5-7.500-9.500V5.800z"/>',
  film: '<rect x="3.500" y="4.500" width="17" height="15" rx="2"/><path d="M8 4.500v15M16 4.500v15M3.500 9.500H8M3.500 14.500H8M16 9.500h4.500M16 14.500h4.500"/>',
  chart: '<path d="M4 20V4"/><path d="M4 20h16"/><path d="M7.500 15.500l4-5 3.500 3 4.500-7"/>',
  list: '<path d="M8.500 6.500H20M8.500 12H20M8.500 17.500H20"/><circle cx="4.700" cy="6.500" r="1.100" fill="currentColor"/><circle cx="4.700" cy="12" r="1.100" fill="currentColor"/><circle cx="4.700" cy="17.500" r="1.100" fill="currentColor"/>',
  eye: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  grid: '<path d="M4 4h16v16H4zM4 9.300h16M4 14.700h16M9.300 4v16M14.700 4v16"/>',
  sidebarLeft: '<rect x="3.500" y="4.500" width="17" height="15" rx="2"/><path d="M9.500 4.500v15"/>',
  sidebarRight: '<rect x="3.500" y="4.500" width="17" height="15" rx="2"/><path d="M14.500 4.500v15"/>',
  panelBottom: '<rect x="3.500" y="4.500" width="17" height="15" rx="2"/><path d="M3.500 14h17"/>',
  info: '<circle cx="12" cy="12" r="8.500"/><path d="M12 11v5.500"/><circle cx="12" cy="7.800" r="1" fill="currentColor"/>',
  football: '<path d="M4 20c-1-6 2-13 9-15.500 2.500-.9 5-.900 7-.500.400 2 .400 4.500-.500 7C17 18 10 21 4 20z"/><path d="M9 15l6-6M10.500 11.500l2 2M12.500 9.500l2 2"/>',
  player: '<circle cx="12" cy="12" r="7.500"/><path d="M12 4.500V1.800"/>',
  trash: '<path d="M4.500 7h15M9.500 7V4.500h5V7M6.500 7l1 13h9l1-13"/>',
  swap: '<path d="M7 4L3.500 7.500 7 11"/><path d="M3.500 7.500h13"/><path d="M17 13l3.500 3.500L17 20"/><path d="M20.500 16.500h-13"/>',
  dot: '<circle cx="12" cy="12" r="3" fill="currentColor"/>',
});

/** SVG markup string for an icon (for innerHTML-free use prefer icon()). */
export function iconMarkup(name, size) {
  const s = size || 18;
  const body = ICONS[name] || ICONS.dot;
  return `<svg xmlns="${NS}" viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** Create an <svg> element for an icon. */
export function icon(name, size) {
  const tpl = document.createElement('template');
  tpl.innerHTML = iconMarkup(name, size);
  const svg = tpl.content.firstChild;
  svg.classList.add('gl-icon');
  return svg;
}
