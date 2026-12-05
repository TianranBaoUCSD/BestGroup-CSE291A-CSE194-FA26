// Company markers that never overlap and never leave a company out. Every company is drawn at its
// own spot; where two markers would overlap at the current zoom they merge into a numbered bubble,
// placed where most of its companies are. Zooming in spreads the spots apart, so bubbles split into
// smaller ones and finally into single logos.

export const MARKER_GAP = 2; // px kept clear between two markers
const MAX_RADIUS = 24; // the biggest marker, so a neighbour search knows how far to look
const APPROX_WEIGHT = 0.25; // a company shown at its city's center says little about where a bubble belongs

/** A company logo's radius in px: bigger zoomed in; offices a little smaller than headquarters. */
export const iconRadius = (k, office = false) => (k < 1.5 ? 8.5 : k < 2.5 ? 10 : k < 5 ? 12 : 13) - (office ? 2 : 0);
/** A bubble's radius in px: a little bigger than a logo, growing slowly with its count. */
export const clusterRadius = (n, k) => Math.min(iconRadius(k) + 1.5 + 1.6 * Math.log2(n), MAX_RADIUS);

/** Max-heap of [priority, a, b]. */
function heap() {
  const h = [];
  const swap = (i, j) => ([h[i], h[j]] = [h[j], h[i]]);
  return {
    get size() {
      return h.length;
    },
    push(item) {
      h.push(item);
      for (let i = h.length - 1; i > 0; ) {
        const up = (i - 1) >> 1;
        if (h[up][0] >= h[i][0]) break;
        swap(i, up);
        i = up;
      }
    },
    pop() {
      const top = h[0];
      const last = h.pop();
      if (h.length) {
        h[0] = last;
        for (let i = 0; ; ) {
          const l = 2 * i + 1;
          const r = l + 1;
          let m = i;
          if (l < h.length && h[l][0] > h[m][0]) m = l;
          if (r < h.length && h[r][0] > h[m][0]) m = r;
          if (m === i) break;
          swap(i, m);
          i = m;
        }
      }
      return top;
    },
  };
}

const cellKey = (i, j) => i * 100003 + j;

/**
 * Where a bubble goes: the densest spot among its companies, not their average (which can fall in
 * the empty space between two groups). Finds the busiest patch about a bubble wide, then settles
 * on the local peak with a few mean-shift steps. xs, ys: every company's position in px.
 */
function densityCenter(points, xs, ys, members, h) {
  const weight = (i) => (points[i].company.approx ? APPROX_WEIGHT : 1);
  const bins = new Map();
  for (const i of members) {
    const bi = Math.floor(xs[i] / h);
    const bj = Math.floor(ys[i] / h);
    const key = cellKey(bi, bj);
    let b = bins.get(key);
    if (!b) bins.set(key, (b = { bi, bj, w: 0, x: 0, y: 0 }));
    const w = weight(i);
    b.w += w;
    b.x += w * xs[i];
    b.y += w * ys[i];
  }
  let best = -1;
  let cx = 0;
  let cy = 0;
  for (const b of bins.values()) {
    let w = 0;
    let x = 0;
    let y = 0;
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        const nb = bins.get(cellKey(b.bi + di, b.bj + dj));
        if (nb) [w, x, y] = [w + nb.w, x + nb.x, y + nb.y];
      }
    }
    if (w > best) [best, cx, cy] = [w, x / w, y / w];
  }
  for (let step = 0; step < 8; step++) {
    let w = 0;
    let x = 0;
    let y = 0;
    for (const i of members) {
      const k = weight(i) * Math.exp(-((xs[i] - cx) ** 2 + (ys[i] - cy) ** 2) / (2 * h * h));
      [w, x, y] = [w + k, x + k * xs[i], y + k * ys[i]];
    }
    if (w < 1e-12) break;
    const moved = Math.hypot(x / w - cx, y / w - cy);
    [cx, cy] = [x / w, y / w];
    if (moved < 0.05) break;
  }
  return [cx, cy];
}

/**
 * The markers to draw at zoom k: each is one company's logo or a bubble for several.
 * points: [{ x, y, company }] at zoom 1 (projected px), most prominent company first.
 * Returns [{ key, x, y, r, members }]: x, y in px at zoom k (add the pan offset for the screen),
 * members as indices into points, most prominent first.
 *
 * Closest-first merging: the two markers that overlap the most merge first, into a bubble at
 * their companies' densest spot; repeat until no two markers overlap. Only overlapping markers
 * ever merge, so a company with room for its logo always gets it.
 */
export function clusterCompanies(points, k) {
  const xs = points.map((p) => p.x * k);
  const ys = points.map((p) => p.y * k);
  const items = [];
  const cell = 2 * MAX_RADIUS + MARKER_GAP;
  const grid = new Map();
  const cellOf = (it) => cellKey(Math.floor(it.x / cell), Math.floor(it.y / cell));
  const add = (it) => {
    it.id = items.length;
    it.alive = true;
    items.push(it);
    const key = cellOf(it);
    if (!grid.has(key)) grid.set(key, new Set());
    grid.get(key).add(it.id);
    return it;
  };
  const remove = (it) => {
    it.alive = false;
    grid.get(cellOf(it)).delete(it.id);
  };
  // Every live marker that could overlap `it`.
  const near = (it, fn) => {
    const reach = it.r + MAX_RADIUS + MARKER_GAP;
    for (let i = Math.floor((it.x - reach) / cell); i <= Math.floor((it.x + reach) / cell); i++) {
      for (let j = Math.floor((it.y - reach) / cell); j <= Math.floor((it.y + reach) / cell); j++) {
        grid.get(cellKey(i, j))?.forEach((id) => id !== it.id && fn(items[id]));
      }
    }
  };
  const queue = heap();
  // Queue a pair that overlaps, the worst overlap (needing the most zoom to separate) first.
  const consider = (a, b) => {
    const need = a.r + b.r + MARKER_GAP;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (d < need) queue.push([need / Math.max(d, 1e-9), a.id, b.id]);
  };

  points.forEach((p, i) => add({ x: xs[i], y: ys[i], r: iconRadius(k, p.company.kind === 'office'), members: [i] }));
  for (const it of items) near(it, (o) => o.id > it.id && consider(it, o));
  while (queue.size) {
    const [, a, b] = queue.pop();
    if (!items[a].alive || !items[b].alive) continue;
    remove(items[a]);
    remove(items[b]);
    const members = [...items[a].members, ...items[b].members].sort((m, n) => m - n);
    const r = clusterRadius(members.length, k);
    const [x, y] = densityCenter(points, xs, ys, members, r);
    const it = add({ x, y, r, members });
    near(it, (o) => consider(it, o));
  }
  return items
    .filter((it) => it.alive)
    .map(({ x, y, r, members }) => ({
      key:
        members.length === 1
          ? `hq:${points[members[0]].company.rank}`
          : `cluster:${members.map((i) => points[i].company.rank).join('.')}`,
      x,
      y,
      r,
      members,
    }));
}

/**
 * Companies at (nearly) the same spot, in one building or all placed at one city's center, would
 * share a bubble even fully zoomed in. Each such company, the less known of the two, is moved over
 * just far enough that at zoom maxK its logo sits beside the other's, so every bubble splits into
 * single logos by maxK. Best known first: they keep their own spots. points at zoom 1, as for
 * clusterCompanies; returns copies, a moved one with `nudged: true`.
 */
export function spreadApart(points, maxK) {
  const radius = (p) => iconRadius(maxK, p.company.kind === 'office');
  const need = (p, q) => (radius(p) + radius(q) + MARKER_GAP + 1) / maxK; // centre to centre, at zoom 1
  const cell = (2 * iconRadius(maxK) + MARKER_GAP + 1) / maxK; // the most `need` can be
  const grid = new Map();
  const clash = (p, x, y) => {
    for (let i = Math.floor(x / cell) - 1; i <= Math.floor(x / cell) + 1; i++) {
      for (let j = Math.floor(y / cell) - 1; j <= Math.floor(y / cell) + 1; j++) {
        if (grid.get(cellKey(i, j))?.some((q) => Math.hypot(q.x - x, q.y - y) < need(p, q))) return true;
      }
    }
    return false;
  };
  return points.map((p) => {
    let [x, y] = [p.x, p.y];
    // The nearest free spot on a sunflower spiral around its own.
    for (let t = 1; t < 5000 && clash(p, x, y); t++) {
      const d = cell * (0.35 * Math.sqrt(t) + 0.7);
      [x, y] = [p.x + Math.cos(t * 2.39996) * d, p.y + Math.sin(t * 2.39996) * d];
    }
    const q = { ...p, x, y, nudged: x !== p.x || y !== p.y };
    const key = cellKey(Math.floor(x / cell), Math.floor(y / cell));
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(q);
    return q;
  });
}

/**
 * The zoom a bubble's click flies to: the least zoom (from k, at most maxK) at which every one of
 * its companies has its own logo, none left in a smaller bubble. By maxK every company has one
 * (see spreadApart).
 */
export function zoomToSeparate(points, members, k, maxK) {
  const mine = new Set(members);
  const apart = (z) => clusterCompanies(points, z).every((c) => c.members.length === 1 || !c.members.some((i) => mine.has(i)));
  // A little past the least zoom, for breathing room between the logos, if that still works.
  const roomy = (z) => (z * 1.04 < maxK && apart(z * 1.04) ? z * 1.04 : z);
  // No zoom below this can do it: its two closest companies need their logos side by side. Starting
  // here skips the costly low zooms, where the bubbles are big.
  let start = k * 1.02;
  for (let pass = 0; pass < 2; pass++) {
    const r = (i) => iconRadius(start, points[i].company.kind === 'office');
    for (const i of members) {
      for (const j of members) {
        if (j <= i) continue;
        const d = Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y);
        start = Math.max(start, (r(i) + r(j) + MARKER_GAP) / Math.max(d, 1e-9));
      }
    }
  }
  if (start >= maxK) return maxK;
  if (apart(start)) return roomy(start);
  // Coarse steps up to the first zoom that separates them, then finer steps below it.
  let lo = start;
  let hi = maxK;
  for (let z = start * 1.25; z < maxK; z *= 1.25) {
    if (apart(z)) {
      hi = z;
      break;
    }
    lo = z;
  }
  for (let z = lo * 1.04; z < hi; z *= 1.04) if (apart(z)) return roomy(z);
  return hi === maxK ? maxK : roomy(hi);
}
