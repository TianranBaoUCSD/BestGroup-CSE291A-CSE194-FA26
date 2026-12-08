import { useCallback, useEffect, useMemo, useState } from 'react';
import Header from './components/Header.jsx';
import ControlBar from './components/ControlBar.jsx';
import BayMap from './components/BayMap.jsx';
import MapOverlay from './components/MapOverlay.jsx';
import Legend from './components/Legend.jsx';
import DetailsPanel from './components/DetailsPanel.jsx';
import ResourcesPage from './components/ResourcesPage.jsx';
import { DATASETS, YEAR_MIN } from './constants.js';
import { useAvailableYears } from './hooks/useAvailableYears.js';
import { useGeoData } from './hooks/useGeoData.js';
import { useMetrics } from './hooks/useMetrics.js';
import { usePage } from './hooks/usePage.js';
import { useTheme } from './hooks/useTheme.js';
import { usePlayback } from './hooks/usePlayback.js';
import { useShareDomains } from './hooks/useShareDomains.js';
import { makeColorScale } from './lib/colors.js';
import { deriveValues } from './lib/metrics.js';
import { pickYear } from './lib/years.js';

function DisclosureFooter() {
  return (
    <footer className="disclosure">
      AI was used heavily in the development and deployment of this dashboard. AI was also used in the
      development of our documentation and README, but only for polishing our wording.
    </footer>
  );
}

export default function App() {
  const page = usePage();
  const [theme, setTheme] = useTheme();
  const [year, setYear] = useState(YEAR_MIN);
  const [dataset, setDataset] = useState('housing');
  const [colorMetric, setColorMetric] = useState({
    housing: DATASETS.housing.defaultMetric,
    demographics: DATASETS.demographics.defaultMetric,
  });
  const [countyId, setCountyId] = useState(null);
  const [fitTarget, setFitTarget] = useState(null);

  const geo = useGeoData();
  const metrics = useMetrics(dataset, year);

  const def = DATASETS[dataset];
  const available = useAvailableYears(dataset, def.metrics);
  const yearsReady = available.status === 'ok';

  // Metrics with no years of data are hidden once we know which years exist.
  const visibleMetrics = useMemo(
    () => (yearsReady ? def.metrics.filter((m) => available.years[m.key]?.length > 0) : def.metrics),
    [yearsReady, available.years, def.metrics],
  );
  const metric = visibleMetrics.find((m) => m.key === colorMetric[dataset]) ?? visibleMetrics[0] ?? def.metrics[0];

  // The slider only offers the years the map's metric has data for.
  const years = useMemo(
    () => (yearsReady ? (available.years[metric.key] ?? []) : []),
    [yearsReady, available.years, metric.key],
  );
  useEffect(() => {
    setYear((y) => pickYear(y, years)); // not available for this metric -> its earliest year
  }, [years]);

  const { playing, toggle: togglePlay, stop } = usePlayback(year, setYear, years);
  useEffect(() => {
    if (page !== 'explorer') stop(); // don't keep stepping years behind another page
  }, [page, stop]);
  const shareRanges = useShareDomains(dataset, def.metrics);

  // values: { "06001": { metric: value } }, with percent-of-population metrics added.
  const values = useMemo(() => deriveValues(metrics.data?.values ?? null, def.metrics), [metrics.data, def.metrics]);
  const domain = metric.share ? (shareRanges[metric.key] ?? null) : (metrics.data?.domains?.[metric.key] ?? null);
  const colorScale = useMemo(() => makeColorScale(def.palette, domain), [def.palette, domain]);
  const hasValues = Boolean(values && Object.values(values).some((v) => v[metric.key] != null));

  // ---- Counties -------------------------------------------------------------
  const countyFeatures = useMemo(() => geo.counties?.features ?? [], [geo.counties]);
  const county = countyFeatures.find((f) => f.properties.geoid === countyId) ?? null;
  const countyOptions = useMemo(
    () =>
      countyFeatures
        .map((f) => ({ geoid: f.properties.geoid, name: f.properties.name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [countyFeatures],
  );

  // The side panel's figure boxes: only those with a figure this year for the selected county or,
  // with none selected, for at least one county (e.g. no rent box before 2015, or for Napa in 2015).
  // Before any figures arrive, every box shows, empty.
  const panelMetrics = useMemo(() => {
    const rows = countyId ? [values?.[countyId] ?? {}] : Object.values(values ?? {});
    const known = visibleMetrics.filter((m) => rows.some((r) => r[m.key] != null && !Number.isNaN(r[m.key])));
    return known.length ? known : visibleMetrics;
  }, [countyId, values, visibleMetrics]);

  // fitTarget: a new object each time, so asking for the same view again still moves the map.
  const pickCounty = useCallback((geoid) => {
    setCountyId(geoid);
    setFitTarget({ geoid });
  }, []);

  const goBayArea = () => {
    setCountyId(null);
    setFitTarget({ geoid: null });
  };

  const recenter = () => setFitTarget({ geoid: countyId });

  // App stays mounted, so the map keeps its state while viewing resources.
  if (page === 'resources') {
    return (
      <div className="page">
        <div className="container">
          <Header page={page} theme={theme} onThemeChange={setTheme} />
          <ResourcesPage />
          <DisclosureFooter />
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="container">
        <Header page={page} theme={theme} onThemeChange={setTheme} />

        <ControlBar
          dataset={dataset}
          onDatasetChange={setDataset}
          year={year}
          years={years}
          yearsReady={yearsReady}
          onYearChange={(y) => {
            stop();
            setYear(y);
          }}
          playing={playing}
          onTogglePlay={togglePlay}
        />

        {geo.error && <p className="error">Could not load the county map: {geo.error}</p>}

        <div className="main">
          <BayMap
            counties={geo.counties}
            context={geo.context}
            roads={geo.roads}
            places={geo.places}
            companies={geo.companies}
            year={year}
            values={values}
            metric={metric}
            colorScale={colorScale}
            countyId={countyId}
            onPickCounty={pickCounty}
            fitTarget={fitTarget}
            theme={theme}
          >
            <MapOverlay
              countyOptions={countyOptions}
              onSearchPick={pickCounty}
              countyName={county?.properties.name ?? null}
              onGoBayArea={goBayArea}
              onRecenter={recenter}
              legend={
                <Legend
                  dataset={dataset}
                  metrics={visibleMetrics}
                  metric={metric}
                  onMetricChange={(key) => setColorMetric((m) => ({ ...m, [dataset]: key }))}
                  domain={domain}
                  hasValues={hasValues}
                  year={year}
                  dataYear={metrics.data?.data_year ?? null}
                  status={metrics.status}
                />
              }
            />
          </BayMap>

          <DetailsPanel
            dataset={dataset}
            metrics={panelMetrics}
            year={year}
            dataYear={metrics.data?.data_year ?? null}
            status={metrics.status}
            countyValues={countyId ? values?.[countyId] : null}
            countyName={county?.properties.name ?? null}
            counties={countyOptions.map((c) => ({ ...c, active: c.geoid === countyId, onClick: () => pickCounty(c.geoid) }))}
            onBack={goBayArea}
          />
        </div>
        <DisclosureFooter />
      </div>
    </div>
  );
}
