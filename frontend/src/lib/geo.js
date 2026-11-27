// Geometry helpers for the SVG map. Coordinates are GeoJSON [longitude, latitude].

const polygonsOf = (geometry) => (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates);

/** Twice the signed planar area of a ring; positive means counterclockwise. */
function ringArea(ring) {
  let sum = 0;
  for (let i = 1; i < ring.length; i++) sum += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
  return sum;
}

/**
 * Wind rings the way d3-geo expects: outer rings clockwise, holes counterclockwise.
 * (GeoJSON recommends the opposite; d3 would then fill the whole globe *except* the county.)
 */
export function rewind(collection) {
  const fixPolygon = (rings) =>
    rings.map((ring, i) => ((ringArea(ring) > 0) === (i === 0) ? [...ring].reverse() : ring));
  return {
    ...collection,
    features: collection.features.map((f) => {
      const g = f.geometry;
      if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') return f;
      const coordinates = g.type === 'Polygon' ? fixPolygon(g.coordinates) : g.coordinates.map(fixPolygon);
      return { ...f, geometry: { ...g, coordinates } };
    }),
  };
}

/** A feature's largest polygon, so zooming to San Francisco ignores the far-off Farallon Islands. */
export function mainPolygon(feature) {
  const polys = polygonsOf(feature.geometry);
  const main = polys.reduce((a, b) => (Math.abs(ringArea(b[0])) > Math.abs(ringArea(a[0])) ? b : a));
  return { type: 'Polygon', coordinates: main };
}

/**
 * Split the counties' outlines into borders shared by two counties (`inner`) and the
 * edge of the whole region (`outer`: the coastline and the borders with outside counties).
 * Each is a MultiLineString, so every shared border is drawn once instead of twice.
 */
export function splitBorders(collection) {
  const key = (a, b) => (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? `${a}|${b}` : `${b}|${a}`);
  const rings = collection.features.flatMap((f) => polygonsOf(f.geometry).flat());

  const uses = new Map();
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const k = key(ring[i - 1], ring[i]);
      uses.set(k, (uses.get(k) ?? 0) + 1);
    }
  }

  const inner = [];
  const outer = [];
  const drawn = new Set();
  for (const ring of rings) {
    let line = null;
    let lineShared = false;
    for (let i = 1; i < ring.length; i++) {
      const k = key(ring[i - 1], ring[i]);
      const shared = uses.get(k) > 1;
      if (drawn.has(k)) {
        line = null; // the neighbouring county already drew this segment
        continue;
      }
      drawn.add(k);
      if (!line || lineShared !== shared) {
        line = [ring[i - 1]];
        lineShared = shared;
        (shared ? inner : outer).push(line);
      }
      line.push(ring[i]);
    }
  }
  return {
    inner: { type: 'MultiLineString', coordinates: inner },
    outer: { type: 'MultiLineString', coordinates: outer },
  };
}
