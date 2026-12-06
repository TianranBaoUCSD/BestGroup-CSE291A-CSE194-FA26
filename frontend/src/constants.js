// Shared configuration for the explorer.
// Metric keys must match backend/app/metrics_config.py.

export const YEAR_MIN = 2000;
export const YEAR_MAX = 2026;
export const YEAR_TICKS = [2000, 2005, 2010, 2015, 2020, 2026];

// Which metrics the app shows (legend dropdown + side-panel cards).
//
// A metric is either read straight from the API:
//   { key: 'median_home_value', label: 'Median home value', format: 'usd' }
// or derived as a percent of another metric (color range computed across all years):
//   { key: 'asian_pct', label: 'Asian alone', format: 'pct',
//     share: { count: 'asian_population', total: 'population' } }
// The count and total keys must be metrics the API returns for that dataset.
export const DATASETS = {
  housing: {
    label: 'Housing',
    palette: 'reds',
    defaultMetric: 'median_home_value',
    metrics: [
      { key: 'median_home_value', label: 'Median home value', format: 'usd' },
      { key: 'median_gross_rent', label: 'Typical Rent Price', format: 'usd' },
      { key: 'owner_occupied_pct', label: 'Homeownership rate', format: 'pct' },
      { key: 'vacancy_rate_pct', label: 'Vacancy rate', format: 'pct' },
    ],
  },
  demographics: {
    label: 'Demographics',
    palette: 'coffee',
    defaultMetric: 'population',
    metrics: [
      { key: 'population', label: 'Population', format: 'int' },
      { key: 'median_household_income', label: 'Median household income', format: 'usd' },
      { key: 'median_age', label: 'Median age', format: 'years' },
      { key: 'bachelors_pct', label: "Bachelor's degree or higher", format: 'pct' },
    ],
  },
};

// How far the map can be panned, as [[west, south], [east, north]] in degrees.
// The grey neighbouring counties (public/data/context.geojson) must cover this box:
// see CONTEXT_BBOX in backend/scripts/build_data.py.
export const PAN_BOUNDS = [
  [-124.6, 36.0],
  [-119.8, 39.8],
];
