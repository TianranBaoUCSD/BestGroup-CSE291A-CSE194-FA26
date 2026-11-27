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
// Below each zoom factor, show only the N most prominent companies (by Wikipedia coverage).
const HQ_LIMITS = [
  [1.5, 20],
  [2.5, 60],
  [4, 160],
];
const OFFICE_ZOOM = 2; // offices (not headquarters) appear from this zoom
const HQ_NAME_ZOOM = 4; // company names appear next to their logos from this zoom
const HQ_BEFORE_COUNTIES_ZOOM = 3; // from this zoom, logos win over county names
// A logo whose spot is taken moves to the nearest free spot on a spiral around (farther from SPREAD_ZOOM)
// it (drawn with a line back to its spot). Companies placed only at their city's center share one
// spot, so they get a bigger spiral. Whatever still doesn't fit is counted on the nearest logo.
const SPREAD_ZOOM = 4;
const SPREAD = { near: 6, exact: 12, approx: 60 }; // spiral spots tried: zoomed out, zoomed in, city-center group
const SPIRAL = Array.from({ length: SPREAD.approx + 1 }, (_, i) => {
  const d = i && 0.55 * Math.sqrt(i) + 0.5; // in logo widths
  return [Math.cos(i * 2.39996) * d, Math.sin(i * 2.39996) * d]; // golden-angle (sunflower) spiral
});
const COUNT_RADIUS = 4; // a hidden company counts on a logo within this many logo widths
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
 * The labels to draw at the current zoom, in screen pixels. Labels are tried in priority
 * order (selected county, counties, water, bridges, big cities, company HQs, other cities,
 * place names, route shields) and skipped if they would overlap one already placed, an
 * `obstacle` box (the floating controls), or run off the map.
 *
 * countyWidths: { geoid: width in px at zoom 1 }, to tell whether a county's name fits.
 * shields: [{ route: "I-280", at: [lon, lat] }], most important routes first.
 * companies: company HQ points, best known first (public/data/companies.geojson).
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
  companies,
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
      const box = textBox(x, y, widest(lines), height, 'middle');
      if (free(box)) {
        add(box, {
          key: `county:${l.geoid}`,
          kind: 'county',
          text: lines.join(' '),
          lines,
          x,
          y,
          anchor: 'middle',
          geoid: l.geoid,
          strong: isSelected(l),
          muted: Boolean(countyId) && !isSelected(l),
        });
      }
    }
  };
  // Zoomed in, company logos matter more than the name of the county they sit in.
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
  // The major cities go first, then company HQs, then the other cities.
  const curated = new Set(CITY_LABELS.map((l) => l.place ?? l.text)); // not repeated as Census place names
  const placeCity = (l) => {
    if (!shown(l)) return;
    const style = l.major ? STYLES.major : STYLES.city;
    const [x, y] = screen(l.at);
    const dotBox = [x - 4, y - 4, x + 4, y + 4];
    if (!free(dotBox)) return;
    const w = textWidth(l.text, style);
    const step = style.size / 2 + 5;
    const spot = [
      { x: x + DOT_GAP, y, anchor: 'start' },
      { x: x - DOT_GAP, y, anchor: 'end' },
      { x, y: y + step, anchor: 'middle' },
      { x, y: y - step, anchor: 'middle' },
    ]
      .map((s) => ({ ...s, box: textBox(s.x, s.y, w, style.size, s.anchor) }))
      .find((s) => free(s.box));
    if (!spot) return;
    boxes.push(dotBox);
    add(spot.box, {
      key: `city:${l.text}`,
      kind: 'city',
      text: l.text,
      x: spot.x,
      y: spot.y,
      anchor: spot.anchor,
      dot: [x, y],
      geoid: countyAt(counties, l.at),
      major: Boolean(l.major),
      landmark: Boolean(l.landmark),
      muted: Boolean(l.outside),
    });
  };
  const bigCity = (l) => l.major || l.outside;
  CITY_LABELS.filter(bigCity).forEach(placeCity);

  // Companies, most prominent first: a logo badge, plus the name once zoomed in.
  const placeCompanies = () => {
    if (!companies) return;
    const limit = (HQ_LIMITS.find(([zoom]) => k < zoom) ?? [0, Infinity])[1];
    const r = k < 1.5 ? 8.5 : k < 2.5 ? 10 : k < 5 ? 12 : 13;
    const step = 2 * r + 3; // centre to centre of two logos side by side
    const badges = [];
    let tried = 0; // the limit counts only companies that can show at this zoom
    companies.features.forEach((f, i) => {
      const p = f.properties;
      if ((p.kind === 'office' && k < OFFICE_ZOOM) || tried >= limit) return;
      tried += 1;
      const at = f.geometry.coordinates;
      const [ax, ay] = screen(at);
      if (ax < -step || ay < -step || ax > width + step || ay > height + step) return;
      const size = p.kind === 'office' ? r - 2 : r;
      const tries = k < SPREAD_ZOOM ? SPREAD.near : p.approx ? SPREAD.approx : SPREAD.exact;
      let spot;
      for (let t = 0; t <= tries && !spot; t++) {
        const x = ax + SPIRAL[t][0] * step;
        const y = ay + SPIRAL[t][1] * step;
        const box = [x - size - 1, y - size - 1, x + size + 1, y + size + 1];
        if (free(box)) spot = { x, y, box };
      }
      if (!spot) {
        let nearest;
        let best = COUNT_RADIUS * step;
        for (const b of badges) {
          const d = Math.hypot(b.ax - ax, b.ay - ay);
          if (d < best) [best, nearest] = [d, b];
        }
        nearest?.hidden.push({ name: p.name, at });
        return;
      }
      const badge = {
        key: `hq:${p.rank}`,
        kind: 'hq',
        x: spot.x,
        y: spot.y,
        ax,
        ay,
        at,
        r: size,
        moved: !p.approx && (spot.x !== ax || spot.y !== ay), // drawn with a line to its real spot
        company: p,
        initials: initialsOf(p.name),
        hidden: [],
      };
      add(spot.box, badge);
      badges.push(badge);
      if (k < HQ_NAME_ZOOM) return;
      const w = textWidth(p.name, STYLES.hq);
      const name = [
        { x: spot.x + size + 4, anchor: 'start' },
        { x: spot.x - size - 4, anchor: 'end' },
      ]
        .map((s) => ({ ...s, box: textBox(s.x, spot.y, w, STYLES.hq.size, s.anchor) }))
        .find((s) => free(s.box));
      if (name) {
        add(name.box, { key: `hqname:${p.rank}`, kind: 'hqname', text: p.name, x: name.x, y: spot.y, anchor: name.anchor, geoid: countyAt(counties, at) });
      }
    });
  };
  placeCompanies();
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
