// GRIDIRON LAB - the "play card" picture and the field-view capture (feature "playbook").
//
//   cardInfo(play)                       pure: the text of a play card, every word read from the PlayConfig
//   drawPlayCard(ctx, play, w, h, extra) paints the card (title, offense, defense, situation, diagram, read order)
//   playCardCanvas(play, extra)          DOM: a 1080 x 1350 canvas with the card
//   fieldViewCanvas(renderer, store, { overlays })  DOM: a copy of the field canvas as it is on screen right now,
//                                        with or without the analysis overlays
//
// A card shows the design. The only outcome it may print is `extra.resultLine`: the result of the simulation that is
// on screen, labelled with its seed - and only while that run still matches the play (the caller checks `stale`).

import { getFormation } from '../../../offense/formations.js';
import { getConcept, protectionLabel } from '../../../offense/concepts.js';
import { getCoverage } from '../../../defense/coverages.js';
import { getPackage } from '../../../defense/personnel.js';
import { downDistance, routeName } from '../../format.js';
import { listOverlays, overlayEnabled } from '../../renderer/overlays.js';
import { diagramModel, drawDiagram } from './diagram.js';

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

const KIND_LABEL = { read: '', hot: 'hot', alert: 'alert', checkdown: 'checkdown' };

function hashWord(play) {
  const y = play.situation.ballY;
  if (y > 29) return 'left hash';
  if (y < 24.3) return 'right hash';
  return 'middle of the field';
}

/**
 * -> { title, offense, defense, situation, protection, seed, reads: ['1. Z dig', ...], routes: ['X - go', ...], tags }
 */
export function cardInfo(play) {
  const off = play.offense;
  const def = play.defense;
  const f = getFormation(off.formationId);
  const c = off.conceptId ? getConcept(off.conceptId) : null;
  const cov = getCoverage(def.coverageId);
  const pkg = typeof def.personnel === 'string' ? getPackage(def.personnel).label : 'Custom package';
  const byId = {};
  for (const p of off.players) byId[p.id] = p;
  const prog = off.qb && Array.isArray(off.qb.progression) ? off.qb.progression : [];
  const reads = prog.map((r, i) => {
    const p = byId[r.targetId];
    const route = p && p.route && p.route.name ? routeName(p.route.name) : r.tag ? routeName(r.tag) : '';
    const kind = KIND_LABEL[r.kind] || '';
    return `${i + 1}. ${p ? p.label || p.id : r.targetId}${route ? ` ${route}` : ''}${kind ? ` (${kind})` : ''}`;
  });
  const routes = off.players
    .filter((p) => (p.role === 'route' || p.role === 'check_release') && p.route)
    .map((p) => {
      const name = p.route.name ? routeName(p.route.name) : 'custom route';
      return `${p.label || p.id} - ${name}${p.role === 'check_release' && !/check/.test(name) ? ' (after checking protection)' : ''}`;
    });
  return {
    title: play.name || 'Untitled play',
    offense: `${off.personnel} personnel \u00b7 ${f ? f.name : 'Custom formation'} \u00b7 ${c ? c.name : 'Custom concept'}`,
    defense: `vs ${pkg} \u00b7 ${cov.label}${def.frontId ? ` \u00b7 ${routeName(def.frontId)} front` : ''}`,
    situation: `${downDistance(play.situation)} \u00b7 ${hashWord(play)}`,
    protection: off.protection && off.protection.scheme ? `Protection: ${protectionLabel(off.protection.scheme)}` : '',
    seed: `Seed ${play.seed}`,
    reads,
    routes,
    tags: Array.isArray(play.tags) ? play.tags.slice() : [],
  };
}

function fitText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}\u2026`).width > maxWidth) s = s.slice(0, -1);
  return `${s}\u2026`;
}

/** Break a list of short items into lines no wider than maxWidth, joined by `sep`. */
function flow(ctx, items, maxWidth, sep) {
  const lines = [];
  let line = '';
  for (const it of items) {
    const next = line ? `${line}${sep}${it}` : it;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = it;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Paint the card on a context of w x h pixels. extra: { resultLine?: text } */
export function drawPlayCard(ctx, play, w, h, extra) {
  const info = cardInfo(play);
  const x = extra || {};
  const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
  const pad = Math.round(w * 0.045);
  ctx.fillStyle = '#0d1218';
  ctx.fillRect(0, 0, w, h);

  // Header.
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  let y = pad + 44;
  ctx.fillStyle = '#f2f5f8';
  ctx.font = `800 46px ${FONT}`;
  ctx.fillText(fitText(ctx, info.title, w - 2 * pad), pad, y);
  y += 46;
  ctx.font = `600 27px ${FONT}`;
  ctx.fillStyle = '#eef2f6';
  ctx.fillText(fitText(ctx, info.offense, w - 2 * pad), pad, y);
  y += 38;
  ctx.fillStyle = '#f08a76';
  ctx.fillText(fitText(ctx, info.defense, w - 2 * pad), pad, y);
  y += 38;
  ctx.font = `500 24px ${FONT}`;
  ctx.fillStyle = '#9fb0c2';
  const meta = [info.situation, info.protection, info.seed].filter(Boolean).join('   \u00b7   ');
  ctx.fillText(fitText(ctx, meta, w - 2 * pad), pad, y);
  y += 26;

  // Footer text is measured first so the diagram gets everything that is left.
  ctx.font = `500 24px ${FONT}`;
  const readLines = info.reads.length ? flow(ctx, info.reads, w - 2 * pad - 150, '    ') : [];
  const routeLines = info.routes.length ? flow(ctx, info.routes, w - 2 * pad - 150, '   \u00b7   ') : [];
  const footLines = readLines.length + routeLines.length + (x.resultLine ? 1 : 0) + (info.tags.length ? 1 : 0);
  const footH = footLines * 34 + 78;
  const rect = { x: pad, y, w: w - 2 * pad, h: h - y - footH };
  drawDiagram(ctx, diagramModel(play), rect, { pad: 10 });
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 2;
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

  // Legend under the diagram.
  y = rect.y + rect.h + 38;
  const row = (label, lines, color) => {
    if (!lines.length) return;
    ctx.font = `700 20px ${FONT}`;
    ctx.fillStyle = '#7d8ea0';
    ctx.fillText(label, pad, y);
    ctx.font = `500 24px ${FONT}`;
    ctx.fillStyle = color;
    for (const line of lines) {
      ctx.fillText(fitText(ctx, line, w - 2 * pad - 150), pad + 150, y);
      y += 34;
    }
  };
  row('QB READS', readLines, '#f2f5f8');
  row('ROUTES', routeLines, '#c7d2dd');
  if (info.tags.length) row('TAGS', [info.tags.join(', ')], '#c7d2dd');
  if (x.resultLine) row('LAST RUN', [x.resultLine], '#35d0ba');

  ctx.font = `700 20px ${FONT}`;
  ctx.fillStyle = '#5d6d7e';
  ctx.textAlign = 'right';
  ctx.fillText('GRIDIRON LAB', w - pad, h - pad + 14);
  ctx.textAlign = 'left';
  ctx.font = `500 18px ${FONT}`;
  ctx.fillText('Offense attacks up the page. Circles: offense. Triangles: defense. Dashed: check, then release.', pad, h - pad + 14);
  return info;
}

/** A canvas holding the play card. */
export function playCardCanvas(play, extra) {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  drawPlayCard(canvas.getContext('2d'), play, CARD_WIDTH, CARD_HEIGHT, extra);
  return canvas;
}

/** A canvas holding only the diagram (thumbnails, clean exports). cssW x cssH at `scale` device pixels per CSS px. */
export function diagramCanvas(play, cssW, cssH, scale, opts) {
  const k = scale || 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(cssW * k);
  canvas.height = Math.round(cssH * k);
  const ctx = canvas.getContext('2d');
  drawDiagram(ctx, diagramModel(play), { x: 0, y: 0, w: canvas.width, h: canvas.height }, opts || { pad: 3 * k });
  return canvas;
}

/** Overlays that count as "analysis" for a clean capture: everything the user can toggle except the routes. */
export function analysisOverlaysOn(state) {
  return listOverlays().filter((d) => !d.hidden && d.id !== 'routes' && overlayEnabled(d, state));
}

/**
 * Copy the field canvas exactly as it is drawn now (camera, replay frame, markers).
 * opts.overlays === false: the analysis overlays that are on are switched off for the one frame that is captured,
 * then state.overlays is put back as the very same object ('playbook/overlays' reducer, controller.js).
 */
export function fieldViewCanvas(renderer, store, opts) {
  const without = !!opts && opts.overlays === false;
  const saved = store.getState().overlays;
  const on = without ? analysisOverlaysOn(store.getState()) : [];
  if (on.length) {
    const off = { ...saved };
    for (const d of on) off[d.id] = false;
    store.dispatch({ type: 'playbook/overlays', overlays: off });
  }
  let copy;
  try {
    renderer.renderNow();
    const src = renderer.canvas;
    copy = document.createElement('canvas');
    copy.width = src.width;
    copy.height = src.height;
    copy.getContext('2d').drawImage(src, 0, 0);
  } finally {
    if (on.length) {
      store.dispatch({ type: 'playbook/overlays', overlays: saved }); // the very same object: nothing changed for the user
      renderer.renderNow();
    }
  }
  return copy;
}
