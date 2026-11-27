// Hand-placed map labels. `at` is [longitude, latitude]. A label shows while the
// map's zoom factor is at least `minZoom` (default 1, the whole Bay Area).

// County names sit near the point farthest from the county's border (Santa Clara's is
// nudged southeast, off Silicon Valley). `short` is used whenever the full name is
// wider than the county at the current zoom.
export const COUNTY_LABELS = [
  { geoid: '06097', text: 'Sonoma', at: [-122.96, 38.63] },
  { geoid: '06055', text: 'Napa', at: [-122.354, 38.569] },
  { geoid: '06095', text: 'Solano', at: [-121.878, 38.243] },
  { geoid: '06041', text: 'Marin', at: [-122.663, 38.053] },
  { geoid: '06013', text: 'Contra Costa', at: [-121.893, 37.89] },
  { geoid: '06001', text: 'Alameda', at: [-121.731, 37.627] },
  { geoid: '06081', text: 'San Mateo', at: [-122.318, 37.468] },
  { geoid: '06085', text: 'Santa Clara', at: [-121.62, 37.2] },
  { geoid: '06075', text: 'San Francisco', short: 'SF', at: [-122.447, 37.755] },
];

export const WATER_LABELS = [
  { text: 'Pacific Ocean', at: [-123.2, 37.4] },
  { text: 'San Francisco Bay', at: [-122.27, 37.62], minZoom: 2.6 },
  { text: 'San Pablo Bay', at: [-122.36, 38.065], minZoom: 3 },
];

// Drawn along the bridge, which runs from `a` to `b`; `at` is the middle of the span.
// Positions come from the TIGER/Line road data, so the labels sit on the drawn roads.
export const BRIDGE_LABELS = [
  { text: 'Golden Gate Bridge', at: [-122.4784, 37.8176], a: [-122.4775, 37.8098], b: [-122.4792, 37.8254], minZoom: 2, side: 'left' },
  { text: 'Bay Bridge', at: [-122.3778, 37.7981], a: [-122.3873, 37.7893], b: [-122.3683, 37.8068], minZoom: 2 },
  { text: 'San Mateo Bridge', at: [-122.2333, 37.5937], a: [-122.2623, 37.5738], b: [-122.1965, 37.6047], minZoom: 2.4 },
  { text: 'Dumbarton Bridge', at: [-122.1222, 37.5035], a: [-122.127, 37.5002], b: [-122.1173, 37.5068], minZoom: 3 },
  { text: 'Richmond–San Rafael Bridge', at: [-122.4501, 37.9356], a: [-122.4653, 37.9398], b: [-122.434, 37.9345], minZoom: 3 },
  { text: 'Carquinez Bridge', at: [-122.2259, 38.063], a: [-122.2264, 38.0611], b: [-122.2266, 38.065], minZoom: 3.5 },
  { text: 'Benicia–Martinez Bridge', at: [-122.1205, 38.0375], a: [-122.117, 38.032], b: [-122.125, 38.043], minZoom: 3.5 },
  { text: 'Antioch Bridge', at: [-121.7517, 38.03], a: [-121.7516, 38.017], b: [-121.7516, 38.043], minZoom: 3.5 },
];

// In priority order: when two labels would overlap, the earlier one wins.
// `major` cities get a bigger dot and type. `place` names the Census place the label
// stands for, so the place's own (smaller) name isn't drawn as well.
export const CITY_LABELS = [
  { text: 'San Jose', at: [-121.8863, 37.3382], major: true },
  { text: 'Oakland', at: [-122.2712, 37.8044], major: true },
  { text: 'Palo Alto', at: [-122.143, 37.4419] },
  { text: 'Santa Rosa', at: [-122.7141, 38.4404] },
  // Silicon Valley
  { text: 'Mountain View', at: [-122.0839, 37.3861], minZoom: 1.5 },
  { text: 'Cupertino', at: [-122.0322, 37.323], minZoom: 1.5 },
  { text: 'Menlo Park', at: [-122.1817, 37.453], minZoom: 1.5 },
  { text: 'Sunnyvale', at: [-122.0363, 37.3688], minZoom: 1.5 },
  { text: 'Santa Clara', at: [-121.9552, 37.3541], minZoom: 1.5 },
  { text: 'Redwood City', at: [-122.2364, 37.4852], minZoom: 1.5 },
  { text: 'Stanford University', place: 'Stanford', at: [-122.1697, 37.4275], minZoom: 2.5, landmark: true },
  { text: 'Berkeley', at: [-122.2727, 37.8716], minZoom: 1.5 },
  { text: 'Fremont', at: [-121.9886, 37.5485], minZoom: 1.5 },
  { text: 'Napa', at: [-122.2869, 38.2975], minZoom: 1.5 },
  { text: 'Vallejo', at: [-122.2566, 38.1041], minZoom: 1.5 },
  { text: 'Concord', at: [-122.0311, 37.978], minZoom: 1.5 },
  { text: 'San Rafael', at: [-122.5311, 37.9735], minZoom: 1.5 },
  { text: 'Fairfield', at: [-122.04, 38.2494], minZoom: 1.5 },
  { text: 'Hayward', at: [-122.0808, 37.6688], minZoom: 1.5 },
  { text: 'Milpitas', at: [-121.8996, 37.4323], minZoom: 2.2 },
  { text: 'Los Gatos', at: [-121.9624, 37.2358], minZoom: 2.2 },
  { text: 'Los Altos', at: [-122.1141, 37.3852], minZoom: 2.2 },
  { text: 'San Mateo', at: [-122.3255, 37.563], minZoom: 2.2 },
  { text: 'Walnut Creek', at: [-122.0652, 37.9101], minZoom: 2.2 },
  { text: 'Petaluma', at: [-122.6367, 38.2324], minZoom: 2.2 },
  { text: 'Livermore', at: [-121.768, 37.6819], minZoom: 2.2 },
  { text: 'Pleasanton', at: [-121.8747, 37.6624], minZoom: 2.2 },
  { text: 'Antioch', at: [-121.8058, 38.0049], minZoom: 2.2 },
  { text: 'Richmond', at: [-122.3477, 37.9358], minZoom: 2.2 },
  { text: 'Daly City', at: [-122.4702, 37.6879], minZoom: 2.2 },
  { text: 'Novato', at: [-122.5697, 38.1074], minZoom: 2.2 },
  { text: 'Vacaville', at: [-121.9877, 38.3566], minZoom: 2.2 },
  { text: 'Gilroy', at: [-121.5683, 37.0058], minZoom: 2.2 },
  { text: 'Morgan Hill', at: [-121.6544, 37.1305], minZoom: 2.2 },
  { text: 'Half Moon Bay', at: [-122.4286, 37.4636], minZoom: 2.2 },
  { text: 'Healdsburg', at: [-122.8692, 38.6105], minZoom: 2.2 },
  { text: 'Saratoga', at: [-122.023, 37.2638], minZoom: 3 },
  { text: 'Campbell', at: [-121.95, 37.2872], minZoom: 3 },
  { text: 'East Palo Alto', at: [-122.1411, 37.4688], minZoom: 3 },
  { text: 'Atherton', at: [-122.1977, 37.4613], minZoom: 3 },
  { text: 'Foster City', at: [-122.2711, 37.5585], minZoom: 3 },
  { text: 'Burlingame', at: [-122.3661, 37.5841], minZoom: 3 },
  { text: 'South San Francisco', at: [-122.4077, 37.6547], minZoom: 3 },
  { text: 'San Bruno', at: [-122.4111, 37.6305], minZoom: 3 },
  { text: 'Pacifica', at: [-122.4869, 37.6138], minZoom: 3 },
  { text: 'Emeryville', at: [-122.2852, 37.8313], minZoom: 3 },
  { text: 'Alameda', at: [-122.2416, 37.7652], minZoom: 3 },
  { text: 'San Leandro', at: [-122.1561, 37.7249], minZoom: 3 },
  { text: 'Union City', at: [-122.0439, 37.5934], minZoom: 3 },
  { text: 'Newark', at: [-122.0402, 37.5297], minZoom: 3 },
  { text: 'Dublin', at: [-121.9358, 37.7022], minZoom: 3 },
  { text: 'San Ramon', at: [-121.978, 37.7799], minZoom: 3 },
  { text: 'Danville', at: [-121.9999, 37.8216], minZoom: 3 },
  { text: 'Lafayette', at: [-122.118, 37.8858], minZoom: 3 },
  { text: 'Orinda', at: [-122.1797, 37.8771], minZoom: 3 },
  { text: 'El Cerrito', at: [-122.3108, 37.9161], minZoom: 3 },
  { text: 'Martinez', at: [-122.1341, 38.0194], minZoom: 3 },
  { text: 'Benicia', at: [-122.1586, 38.0494], minZoom: 3 },
  { text: 'Pittsburg', at: [-121.8847, 38.028], minZoom: 3 },
  { text: 'Brentwood', at: [-121.6958, 37.9319], minZoom: 3 },
  { text: 'Suisun City', at: [-122.0402, 38.2382], minZoom: 3 },
  { text: 'Dixon', at: [-121.8233, 38.4455], minZoom: 3 },
  { text: 'Sausalito', at: [-122.4853, 37.8591], minZoom: 3 },
  { text: 'Mill Valley', at: [-122.545, 37.906], minZoom: 3 },
  { text: 'Tiburon', at: [-122.4566, 37.8735], minZoom: 3 },
  { text: 'Sonoma', at: [-122.458, 38.2919], minZoom: 3 },
  { text: 'Rohnert Park', at: [-122.7011, 38.3396], minZoom: 3 },
  { text: 'Sebastopol', at: [-122.8239, 38.4021], minZoom: 3 },
  { text: 'St. Helena', at: [-122.4703, 38.5052], minZoom: 3 },
  { text: 'Calistoga', at: [-122.5797, 38.5788], minZoom: 3 },
  { text: 'Cloverdale', at: [-123.0172, 38.8055], minZoom: 3 },
  // Outside the nine counties, drawn muted for orientation.
  { text: 'Sacramento', at: [-121.4944, 38.5816], outside: true },
  { text: 'Stockton', at: [-121.2908, 37.9577], outside: true },
  { text: 'Santa Cruz', at: [-122.0308, 36.9741], outside: true },
];

// Every other Census place (city, town or CDP) gets its name inside its outline once
// zoomed in this far, in small muted type.
export const PLACE_NAME_ZOOM = { city: 4, cdp: 5.5 };
