import { geoContains } from 'd3-geo';
import { BRIDGE_LABELS, CITY_LABELS, COUNTY_LABELS, PLACE_NAME_ZOOM, WATER_LABELS } from './places.js';

// Must match the .map-label--* rules in styles.css (letter-spacing in px).
const FONT = 'Roboto, Arial, sans-serif';
const STYLES = {
  county: { font: `500 11px ${FONT}`, size: 11, spacing: 1.3 },
  water: { font: `italic 400 12px ${FONT}`, size: 12, spacing: 1 },
  city: { font: `500 12px ${FONT}`, size: 12, spacing: 0 },
  major: { font: `500 13.5px ${FONT}`, size: 13.5, spacing: 0 },
  bridge: { font: `italic 500 10.5px ${FONT}`, size: 10.5, spacing: 0 },
  place: { font: `400 10.5px ${FONT}`, size: 10.5, spacing: 0 },
  shield: { font: `500 10px ${FONT}`, size: 10, spacing: 0 },
  hq: { font: `500 11.5px ${FONT}`, size: 11.5, spacing: 0 },
};
const HQ_NAME_ZOOM = 4; // company names appear next to their logos from this zoom
const HQ_BEFORE_COUNTIES_ZOOM = 3; // from this zoom, company names win over county names
// Where a county's name may go if a company marker covers its spot, in name widths and heights.
const COUNTY_NUDGE = [[0, 0], [0, -1.4], [0, 1.4], [-0.75, 0], [0.75, 0], [0, -2.8], [0, 2.8]];
const initialsOf = (name) =>
  name
    .replace(/[^A-Za-z0-9 ]/g, '')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
export const LINE_GAP = 1.2; // line height of two-line labels, in ems
const DOT_GAP = 6; // px between a city's dot and its name
const BRIDGE_GAP = 9; // px between a bridge and its name
const SHIELD_GAP = 220; // px between two shields for the same route
const SHIELD_ZOOM = { I: 2, US: 2, SR: 3 };

let ctx;
const widths = new Map();
document.fonts?.ready.then(() => widths.clear()); // re-measure once Roboto has loaded
function textWidth(text, style) {
  const key = `${style.font}|${text}`;
  if (!widths.has(key)) {
    ctx ??= document.createElement('canvas').getContext('2d');
    if (ctx) ctx.font = style.font;
    widths.set(key, (ctx ? ctx.measureText(text).width : text.length * style.size * 0.6) + style.spacing * text.length);
  }
  return widths.get(key);
}

// Which county each label sits on (null over water or outside the nine), so the map
// can pick light or dark text for the fill underneath. Worked out once per GeoJSON.
const countyUnder = new WeakMap();
function countyAt(counties, at) {
  if (!countyUnder.has(counties)) countyUnder.set(counties, new Map());
  const cache = countyUnder.get(counties);
  if (!cache.has(at)) cache.set(at, counties.features.find((f) => geoContains(f, at))?.properties.geoid ?? null);
  return cache.get(at);
}

const overlaps = (a) => (b) => b[0] < a[2] && b[2] > a[0] && b[1] < a[3] && b[3] > a[1];

/** The boxes placed so far, bucketed in a grid so a collision test only looks at nearby ones. */
function boxGrid(boxes, cell = 64) {
  const cells = new Map();
  const each = (b, fn) => {
    for (let i = Math.floor(b[0] / cell); i <= Math.floor(b[2] / cell); i++) {
      for (let j = Math.floor(b[1] / cell); j <= Math.floor(b[3] / cell); j++) {
        if (fn(i * 65536 + j)) return true;
      }
    }
    return false;
  };
  const grid = {
    push(b) {
      each(b, (key) => {
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(b);
      });
    },
    some(test) {
      return each(test.box, (key) => cells.get(key)?.some(test));
    },
  };
  boxes.forEach(grid.push);
  return grid;
}

/**
 * The labels to draw at the current zoom, in screen pixels. Company markers come first and are
 * always drawn: every company is a logo or part of a numbered bubble (see clusters.js). The text
 * labels are then tried in priority order (selected county, counties, water, bridges, big cities,
 * company names, other cities, place names, route shields) and skipped if they would overlap one
 * already placed, a marker, an `obstacle` box (the floating controls), or run off the map.
 *
 * countyWidths: { geoid: width in px at zoom 1 }, to tell whether a county's name fits.
 * shields: [{ route: "I-280", at: [lon, lat] }], most important routes first.
 * points: the companies shown, [{ x, y, company }] at zoom 1, best known first.
 * markers: clusterCompanies(points, transform.k).
 */
export function placeLabels({
  projection,
  transform,
  width,
  height,
  countyId,
  counties,
  countyWidths,
  places,
  shields,
  points,
  markers,
  obstacles = [],
}) {
  const k = transform.k;
  const shown = (l) => k >= (l.minZoom ?? 1);
  const screen = (at) => transform.apply(projection(at));
  const boxes = boxGrid(obstacles);
  const out = [];
  const hits = (b) => Object.assign(overlaps(b), { box: b });
  const free = (b) => b[0] >= 0 && b[1] >= 0 && b[2] <= width && b[3] <= height && !boxes.some(hits(b));
  const add = (box, label) => {
    boxes.push(box);
    out.push(label);
  };
  // A box of the given size around (x, y), for text drawn with that anchor.
  const textBox = (x, y, w, size, anchor) => {
    const left = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
    return [left - 2, y - size / 2 - 1, left + w + 2, y + size / 2 + 1];
  };

  // Counties, the selected one first. If the name is wider than the county, stack it on two
  // lines ("SAN / MATEO"); if that's still too wide, use the short name ("SF").
  const isSelected = (l) => l.geoid === countyId;
  const widest = (lines) => Math.max(...lines.map((t) => textWidth(t, STYLES.county)));
  const placeCounties = () => {
    for (const l of [...COUNTY_LABELS.filter(isSelected), ...COUNTY_LABELS.filter((c) => !isSelected(c))]) {
      const [x, y] = screen(l.at);
      const room = (countyWidths[l.geoid] ?? Infinity) * k * 0.85;
      const words = l.text.toUpperCase().split(' ');
      let lines = [words.join(' ')];
      if (widest(lines) > room && words.length > 1) lines = [words.slice(0, -1).join(' '), words.at(-1)];
      if (widest(lines) > room && l.short) lines = [l.short];
      const height = STYLES.county.size * (1 + LINE_GAP * (lines.length - 1));
      // A company marker on the county's name moves the name a little, rather than hiding it.
      const spot = COUNTY_NUDGE.map(([dx, dy]) => ({ x: x + dx * widest(lines), y: y + dy * height }))
        .map((s) => ({ ...s, box: textBox(s.x, s.y, widest(lines), height, 'middle') }))
        .find((s) => free(s.box));
      if (spot) {
        add(spot.box, {
          key: `county:${l.geoid}`,
          kind: 'county',
          text: lines.join(' '),
          lines,
          x: spot.x,
          y: spot.y,
          anchor: 'middle',
          geoid: l.geoid,
          strong: isSelected(l),
          muted: Boolean(countyId) && !isSelected(l),
        });
      }
    }
  };
  // Company markers: each company's logo, or a bubble counting the companies whose logos would
  // overlap here. Placed first and never dropped, so no company goes missing for want of room.
  const logos = [];
  const discs = []; // every marker drawn, for city names whose dot is under one
  const logo = (i, x, y, r) => {
    const p = points[i].company;
    const { at, nudged } = points[i];
    const label = { key: `hq:${p.rank}`, kind: 'hq', x, y, r, company: p, initials: initialsOf(p.name), at, nudged };
    add([x - r - 1, y - r - 1, x + r + 1, y + r + 1], label);
    logos.push(label);
    discs.push(label);
  };
  const onScreen = (x, y, r) => x > -r && y > -r && x < width + r && y < height + r;
  for (const m of markers ?? []) {
    const x = m.x + transform.x;
    const y = m.y + transform.y;
    if (!onScreen(x, y, m.r)) continue;
    else if (m.members.length === 1) logo(m.members[0], x, y, m.r);
    else {
      discs.push({ x, y, r: m.r });
      add([x - m.r - 1, y - m.r - 1, x + m.r + 1, y + m.r + 1], {
        key: m.key,
        kind: 'cluster',
        x,
        y,
        r: m.r,
        members: m.members,
        companies: m.members.map((i) => points[i].company),
        center: [m.x / k, m.y / k], // at zoom 1, to fly to
      });
    }
  }
  const placeNames = () => {
    if (k < HQ_NAME_ZOOM) return;
    for (const l of [...logos].sort((a, b) => a.company.rank - b.company.rank)) {
      const w = textWidth(l.company.name, STYLES.hq);
      const name = [
        { x: l.x + l.r + 4, anchor: 'start' },
        { x: l.x - l.r - 4, anchor: 'end' },
      ]
        .map((s) => ({ ...s, box: textBox(s.x, l.y, w, STYLES.hq.size, s.anchor) }))
        .find((s) => free(s.box));
      if (name) {
        const { rank, name: text } = l.company;
        add(name.box, { key: `hqname:${rank}`, kind: 'hqname', text, x: name.x, y: l.y, anchor: name.anchor, geoid: countyAt(counties, l.at) });
      }
    }
  };

  // Zoomed in, company names matter more than the name of the county they sit in.
  const hqFirst = k >= HQ_BEFORE_COUNTIES_ZOOM;
  if (!hqFirst) placeCounties();

  for (const l of WATER_LABELS.filter(shown)) {
    const [x, y] = screen(l.at);
    const box = textBox(x, y, textWidth(l.text, STYLES.water), STYLES.water.size, 'middle');
    if (free(box)) add(box, { key: `water:${l.text}`, kind: 'water', text: l.text, x, y, anchor: 'middle' });
  }

  // Bridges: written along the span, just off the road. Steep spans get a level label beside them.
  for (const l of BRIDGE_LABELS.filter(shown)) {
    const [x, y] = screen(l.at);
    const [ax, ay] = screen(l.a);
    const [bx, by] = screen(l.b);
    let angle = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
    if (angle > 90) angle -= 180;
    if (angle <= -90) angle += 180;
    const w = textWidth(l.text, STYLES.bridge);
    const h = STYLES.bridge.size + 4;
    let label;
    let box;
    if (Math.abs(angle) > 60) {
      const anchor = l.side === 'left' ? 'end' : 'start';
      const tx = anchor === 'end' ? x - BRIDGE_GAP : x + BRIDGE_GAP;
      box = textBox(tx, y, w, STYLES.bridge.size, anchor);
      label = { x: tx, y, anchor, angle: 0 };
    } else {
      const rad = (angle * Math.PI) / 180;
      const cx = x + Math.sin(rad) * BRIDGE_GAP; // "up" in the text's own frame
      const cy = y - Math.cos(rad) * BRIDGE_GAP;
      const hx = (Math.abs(Math.cos(rad)) * w + Math.abs(Math.sin(rad)) * h) / 2;
      const hy = (Math.abs(Math.sin(rad)) * w + Math.abs(Math.cos(rad)) * h) / 2;
      box = [cx - hx, cy - hy, cx + hx, cy + hy];
      label = { x: cx, y: cy, anchor: 'middle', angle };
    }
    if (free(box)) add(box, { key: `bridge:${l.text}`, kind: 'bridge', text: l.text, ...label });
  }

  // Cities: the name goes right of the dot, else left, below or above, whichever is free.
  // The major cities go first, then company names, then the other cities.
  const curated = new Set(CITY_LABELS.map((l) => l.place ?? l.text)); // not repeated as Census place names
  const bigCity = (l) => l.major || l.outside;
  const placeCity = (l) => {
    if (!shown(l)) return;
    const style = l.major ? STYLES.major : STYLES.city;
    const [x, y] = screen(l.at);
    const dotBox = [x - 4, y - 4, x + 4, y + 4];
    const w = textWidth(l.text, style);
    const step = style.size / 2 + 5;
    const hasDot = free(dotBox);
    let spots = [
      { x: x + DOT_GAP, y, anchor: 'start' },
      { x: x - DOT_GAP, y, anchor: 'end' },
      { x, y: y + step, anchor: 'middle' },
      { x, y: y - step, anchor: 'middle' },
    ];
    if (!hasDot) {
      // A company marker on a big city's dot hides the dot, not the name: the name goes just clear of
      // the marker, on the city's side of it (never across it, where it would name the wrong place).
      const covers = (d) => Math.abs(d.x - x) < d.r + 5 && Math.abs(d.y - y) < d.r + 5; // its box on the dot's
      const cover = bigCity(l) && discs.filter(covers).sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0];
      if (!cover) return;
      const [dx, dy] = [x - cover.x, y - cover.y];
      const len = Math.hypot(dx, dy);
      const edge = cover.r + 5;
      spots = [
        { x: cover.x + edge, y, anchor: 'start', dir: [1, 0] },
        { x: cover.x - edge, y, anchor: 'end', dir: [-1, 0] },
        { x, y: cover.y + edge + style.size / 2, anchor: 'middle', dir: [0, 1] },
        { x, y: cover.y - edge - style.size / 2, anchor: 'middle', dir: [0, -1] },
      ]
        .map((s) => ({ ...s, toward: len < 3 ? 0 : (s.dir[0] * dx + s.dir[1] * dy) / len }))
        .filter((s) => s.toward > -0.2)
        .sort((a, b) => b.toward - a.toward);
    }
    const spot = spots
      .map((s) => ({ ...s, box: textBox(s.x, s.y, w, style.size, s.anchor) }))
      .find((s) => free(s.box));
    if (!spot) return;
    if (hasDot) boxes.push(dotBox);
    add(spot.box, {
      key: `city:${l.text}`,
      kind: 'city',
      text: l.text,
      x: spot.x,
      y: spot.y,
      anchor: spot.anchor,
      dot: hasDot ? [x, y] : null,
      geoid: countyAt(counties, l.at),
      major: Boolean(l.major),
      landmark: Boolean(l.landmark),
      muted: Boolean(l.outside),
    });
  };
  CITY_LABELS.filter(bigCity).forEach(placeCity);

  placeNames();
  if (hqFirst) placeCounties();

  CITY_LABELS.filter((l) => !bigCity(l)).forEach(placeCity);

  // Every other city, town and CDP, named inside its outline once zoomed in.
  places?.features.forEach((f, i) => {
    const { name, kind, label: at } = f.properties;
    if (k < PLACE_NAME_ZOOM[kind] || curated.has(name)) return;
    const [x, y] = screen(at);
    const box = textBox(x, y, textWidth(name, STYLES.place), STYLES.place.size, 'middle');
    if (free(box)) add(box, { key: `place:${i}`, kind: 'place', text: name, x, y, anchor: 'middle', geoid: countyAt(counties, at) });
  });

  // Route shields, spaced out so each highway's number repeats only every SHIELD_GAP px.
  const placedShields = new Map();
  shields?.forEach((s, i) => {
    const [type, num] = s.route.split('-');
    if (k < SHIELD_ZOOM[type]) return;
    const [x, y] = screen(s.at);
    const same = placedShields.get(s.route) ?? [];
    if (same.some(([px, py]) => Math.hypot(px - x, py - y) < SHIELD_GAP)) return;
    const w = Math.max(textWidth(num, STYLES.shield) + 8, 18);
    const h = 14;
    const box = [x - w / 2 - 1, y - h / 2 - 1, x + w / 2 + 1, y + h / 2 + 1];
    if (!free(box)) return;
    placedShields.set(s.route, [...same, [x, y]]);
    add(box, { key: `shield:${i}`, kind: 'shield', type, text: num, x, y, w, h });
  });

  return out;
}
