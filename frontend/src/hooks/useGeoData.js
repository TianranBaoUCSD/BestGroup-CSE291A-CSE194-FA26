import { useEffect, useState } from 'react';
import { fetchGeoJSON } from '../lib/api.js';
import { rewind } from '../lib/geo.js';

// Drawn around and over the counties. The map works without them, so a failed load is ignored.
const EXTRAS = ['context', 'roads', 'places', 'companies'];

/** Loads the nine county outlines, then the backdrop, highways, city outlines and company HQs. */
export function useGeoData() {
  const [geo, setGeo] = useState({ counties: null, context: null, roads: null, places: null, companies: null, error: null });

  useEffect(() => {
    const ctrl = new AbortController();
    fetchGeoJSON('/data/counties.geojson', ctrl.signal)
      .then((counties) => setGeo((g) => ({ ...g, counties: rewind(counties), error: null })))
      .catch((err) => {
        if (err.name !== 'AbortError') setGeo((g) => ({ ...g, counties: null, error: err.message }));
      });
    for (const name of EXTRAS) {
      fetchGeoJSON(`/data/${name}.geojson`, ctrl.signal)
        .then((data) => setGeo((g) => ({ ...g, [name]: rewind(data) })))
        .catch(() => {});
    }
    return () => ctrl.abort();
  }, []);

  return geo;
}
