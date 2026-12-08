import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { rgb } from 'd3-color';
import { geoMercator, geoPath } from 'd3-geo';
import { interpolateRgb } from 'd3-interpolate';
import { select } from 'd3-selection';
import 'd3-transition'; // adds selection.transition(), used for the animated zooms
import { zoom as d3Zoom, zoomIdentity } from 'd3-zoom';
import { PAN_BOUNDS } from '../constants.js';
import { mapColors } from '../lib/colors.js';
import { formatValue } from '../lib/format.js';
import { mainPolygon, splitBorders } from '../lib/geo.js';
import { clusterCompanies, spreadApart, zoomToSeparate } from '../lib/clusters.js';
import { DETAIL_ZOOM, LINE_GAP, mapText, placeLabels } from '../lib/labels.js';

const MAX_ZOOM = 32; // close enough to tell apart the companies in one downtown block
const MAX_FIT_ZOOM = 8; // keeps San Francisco from filling the map past the boundaries' detail
// Room kept clear around a fitted view for the floating search bar, legend and zoom buttons.
// On narrow maps the search bar, place chips and legend span the counties, so clear them all.
const padFor = (width) =>
  width < 600 ? { top: 112, right: 64, bottom: 120, left: 36 } : { top: 72, right: 64, bottom: 36, left: 36 };
// Zoom factors at which more detail appears (1 is the whole Bay Area).
const SHOW = { casings: 2, highways: 2, places: 2.5 };
const DIM = 0.6; // how far the other counties fade toward the land color while one is selected

// The map is drawn as two pictures, each for the whole area it can be panned over at one zoom: the
// map itself, and its labels with the company markers. Each is its own GPU layer, moved and scaled to
// the live view without being drawn again (see paint). A pan never draws anything again; a zoom draws
// them again, crisp, once it ends. Zoomed further than this from where they were drawn, the labels
// would look stretched, so they fade out until then.
const STALE_LABEL_ZOOM = 1.3;
// During one long zoom the map is drawn again on the way, before its picture gets too blurry (zoomed
// in this much) or too fine (zoomed out to a quarter).
const REDRAW_ZOOM = 2;
// After a zoom by hand, wait this long for the next one (the next wheel notch) before drawing again.
const SETTLE_MS = 200;

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** True if light text reads better than dark text on this fill (WCAG relative luminance). */
function isDark(fill) {
  const lin = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const { r, g, b } = rgb(fill);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) < 0.21;
}

/** A value outside React state, so changing it re-renders only the components that read it. */
function createStore() {
  let value = null;
  const listeners = new Set();
  return {
    get: () => value,
    set(next) {
      if (next === value) return;
      value = next;
      listeners.forEach((fn) => fn());
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** The outline of the county under the pointer; re-renders only when that county changes. */
function HoverOutline({ tips, shapes, countyId }) {
  const geoid = useSyncExternalStore(tips.subscribe, () => tips.get()?.geoid ?? null);
  const shape = geoid && geoid !== countyId && shapes.counties.find((c) => c.geoid === geoid);
  return shape ? <path className="map-outline map-outline--hover" d={shape.d} /> : null;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const TIP_NAMES = 6; // companies named in a bubble's tooltip

/** A bubble's companies by name, best known first, a company with several offices once ("Google ×3"). */
function namesOf(companies) {
  const counts = new Map();
  for (const c of companies) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
}

/** Tooltip at the pointer, for a county ({ geoid }), a company ({ company, nudged }) or a bubble ({ cluster }). */
function MapTip({ tips, shapes, width, metric, valueOf }) {
  const tip = useSyncExternalStore(tips.subscribe, tips.get);
  const county = tip?.geoid && shapes?.counties.find((c) => c.geoid === tip.geoid);
  if (!county && !tip?.company && !tip?.cluster) return null;
  const company = tip.company;
  const cluster = tip.cluster;
  const names = cluster && namesOf(cluster.companies);
  return (
    <div
      className={`map-tip map-panel${tip.y < 70 ? ' map-tip--below' : ''}`}
      style={{ left: Math.min(Math.max(tip.x, 130), width - 130), top: tip.y }}
      aria-hidden="true"
    >
      {county ? (
        <>
          <strong>{county.feature.properties.name} County</strong>
          <br />
          {metric.label}: {formatValue(valueOf(tip.geoid), metric.format)}
        </>
      ) : cluster ? (
        <>
          <strong>{plural(cluster.companies.length, 'tech company', 'tech companies')}</strong>
          <br />
          <span className="map-tip__meta">
            {[
              ['hq', 'headquarters', 'headquarters'],
              ['office', 'office'],
            ]
              .map(([kind, one, many]) => [cluster.companies.filter((c) => (c.kind ?? 'hq') === kind).length, one, many])
              .filter(([n]) => n > 0)
              .map(([n, one, many]) => plural(n, one, many))
              .join(' · ')}
          </span>
          <span className="map-tip__more">
            {names.slice(0, TIP_NAMES).join(', ')}
            {names.length > TIP_NAMES ? `, and ${names.length - TIP_NAMES} more` : ''}
            <em>Click to zoom in on them</em>
          </span>
        </>
      ) : (
        <>
          <strong>{company.name}</strong>
          <br />
          {company.kind === 'office' ? 'Office' : 'Headquarters'}
          {company.city ? ` · ${company.city}` : ''}
          {company.opened != null && ` · ${company.opened_basis === 'founded' ? 'founded' : 'opened'} ${company.opened}`}
          <br />
          <span className="map-tip__meta">
            {company.public ? company.ticker : company.parent ? `Part of ${company.parent}` : 'Private company'}
            {company.approx ? (
              <>
                <br />
                Street address not public: shown at the city center
              </>
            ) : (
              tip.nudged && (
                <>
                  <br />
                  Moved a little to make room for a neighbor
                </>
              )
            )}
            <br />
            Source: {company.source}
          </span>
        </>
      )}
    </div>
  );
}

/**
 * The labels layer's contents: re-rendered only when the labels or the fills under them change, not
 * when the map is drawn again or moved. `on` holds the current event handlers.
 */
const MapLabels = memo(function MapLabels({ labels, fills, on }) {
  const labelClass = (l) =>
    [
      `map-label map-label--${l.kind}`,
      l.muted && 'is-muted',
      l.strong && 'is-strong',
      l.major && 'is-major',
      l.landmark && 'is-landmark',
      l.geoid && fills[l.geoid] && (fills[l.geoid].dark ? 'on-dark' : 'on-light'),
    ]
      .filter(Boolean)
      .join(' ');
  return labels.map((l) =>
    l.kind === 'cluster' ? (
      <g
        key={l.key}
        className="hq-cluster"
        transform={`translate(${l.x} ${l.y})`}
        onPointerEnter={(e) => on.current.pointerTip({ cluster: l }, e)}
        onPointerMove={(e) => on.current.pointerTip({ cluster: l }, e)}
        onPointerLeave={() => on.current.hideTip()}
        onClick={() => on.current.openCluster(l)}
      >
        <circle className="hq-cluster__halo" r={l.r + 3.5} />
        <circle className="hq-cluster__disc" r={l.r} />
        <text dy="0.36em" textAnchor="middle" style={{ fontSize: l.members.length > 99 ? 10.5 : 12 }}>
          {l.members.length}+
        </text>
      </g>
    ) : l.kind === 'hq' ? (
      <g
        key={l.key}
        className={['hq', `hq--${l.company.kind ?? 'hq'}`, l.company.approx && 'hq--approx'].filter(Boolean).join(' ')}
        transform={`translate(${l.x} ${l.y})`}
        onPointerEnter={(e) => on.current.pointerTip({ company: l.company, nudged: l.nudged }, e)}
        onPointerMove={(e) => on.current.pointerTip({ company: l.company, nudged: l.nudged }, e)}
        onPointerLeave={() => on.current.hideTip()}
      >
        <circle className="hq__shadow" r={l.r} cy="1.2" />
        <circle className="hq__badge" r={l.r} />
        {l.company.icon ? (
          <image href={`${import.meta.env.BASE_URL}${l.company.icon}`} x={-l.r * 0.64} y={-l.r * 0.64} width={l.r * 1.28} height={l.r * 1.28} />
        ) : (
          <text className="hq__initials" dy="0.35em" textAnchor="middle" style={{ fontSize: l.r * 0.82 }}>
            {l.initials}
          </text>
        )}
      </g>
    ) : l.kind === 'shield' ? (
      <g key={l.key} className={`map-shield map-shield--${l.type}`}>
        <rect x={l.x - l.w / 2} y={l.y - l.h / 2} width={l.w} height={l.h} rx={l.type === 'SR' ? l.h / 2 : 3} />
        <text x={l.x} y={l.y} dy="0.35em" textAnchor="middle">
          {l.text}
        </text>
      </g>
    ) : (
      <g key={l.key} className={labelClass(l)}>
        {l.dot && <circle cx={l.dot[0]} cy={l.dot[1]} r={l.major ? 3.2 : 2.5} />}
        <text
          x={l.x}
          y={l.y}
          dy={l.lines ? undefined : '0.35em'}
          textAnchor={l.anchor}
          transform={l.angle ? `rotate(${l.angle} ${l.x} ${l.y})` : undefined}
        >
          {l.lines
            ? l.lines.map((line, i) => (
                // Lines stacked and centred on y.
                <tspan key={line} x={l.x} dy={`${i ? LINE_GAP : 0.35 - (LINE_GAP * (l.lines.length - 1)) / 2}em`}>
                  {line}
                </tspan>
              ))
            : l.text}
        </text>
      </g>
    ),
  );
});

function useElementSize(ref) {
  const [size, setSize] = useState(null);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((s) => (s?.width === width && s?.height === height ? s : { width, height }));
    });
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/**
 * The nine counties drawn as SVG, each shaded by its value for `metric` (the heatmap),
 * over a backdrop of the neighbouring counties, with highways and city outlines on top.
 * Drag or scroll to pan and zoom.
 * values: { "06001": { median_home_value: 950000, … } } from GET /api/metrics.
 * companies: HQs and offices (companies.geojson); one shows from the year it opened (or was founded) on.
 * fitTarget: { geoid } flies to that county, { geoid: null } back to the whole Bay Area.
 */
export default function BayMap({
  counties,
  context,
  roads,
  places,
  companies,
  year,
  values,
  metric,
  colorScale,
  countyId,
  onPickCounty,
  fitTarget,
  theme,
  children,
}) {
  const wrapRef = useRef(null);
  const stageRef = useRef(null); // takes the pan/zoom gestures for both layers
  const size = useElementSize(wrapRef);
  // The zooms the two pictures are drawn at: `baseK` the map, `labelK` its labels and the company
  // markers. `view` is the live pan and zoom, which the pictures are fitted to (see paint).
  const [baseK, setBaseK] = useState(1);
  const [labelK, setLabelK] = useState(1);
  const view = useRef(zoomIdentity);
  const drawn = useRef({ base: 1, labels: 1 }); // the zooms of the pictures now on screen
  const asked = useRef({ base: 1, labels: 1 }); // the zooms last asked for (drawn at the next render)
  const baseRef = useRef(null);
  const labelsRef = useRef(null);
  const [tips] = useState(createStore); // tooltip: { geoid }, { company } or { cluster }, with x, y in map pixels

  // Fitted so that the identity transform frames all nine counties.
  const projection = useMemo(() => {
    if (!size || !counties) return null;
    const pad = padFor(size.width);
    return geoMercator().fitExtent(
      [
        [pad.left, pad.top],
        [size.width - pad.right, size.height - pad.bottom],
      ],
      counties,
    );
  }, [size, counties]);

  const borders = useMemo(() => counties && splitBorders(counties), [counties]);
  // Every city/place border once (neighbouring places share theirs), so the dashes line up.
  const placeBorders = useMemo(() => {
    if (!places) return null;
    const { inner, outer } = splitBorders(places);
    return { type: 'MultiLineString', coordinates: [...inner.coordinates, ...outer.coordinates] };
  }, [places]);
  // Route-shield spots, interstates first so they win when shields would collide.
  const shields = useMemo(() => {
    const rank = { I: 0, US: 1, SR: 2 };
    return (roads?.features ?? [])
      .filter((f) => f.properties.shield)
      .map((f) => ({ route: f.properties.shield, at: f.geometry.coordinates }))
      .sort((a, b) => rank[a.route.split('-')[0]] - rank[b.route.split('-')[0]]);
  }, [roads]);

  const shapes = useMemo(() => {
    if (!projection) return null;
    const path = geoPath(projection).digits(2);
    const roadsOf = (cls) =>
      roads && path({ type: 'FeatureCollection', features: roads.features.filter((f) => f.properties.class === cls) });
    return {
      path,
      counties: [...counties.features]
        .sort((a, b) => a.properties.name.localeCompare(b.properties.name)) // keyboard tab order
        .map((f) => ({ feature: f, geoid: f.properties.geoid, d: path(f) })),
      // How wide each county is at zoom 1, to tell whether its name fits inside.
      countyWidths: Object.fromEntries(
        counties.features.map((f) => {
          const [[x0], [x1]] = path.bounds(mainPolygon(f));
          return [f.properties.geoid, x1 - x0];
        }),
      ),
      context: context ? path(context) : null,
      inner: path(borders.inner),
      outer: path(borders.outer),
      freeways: roadsOf('freeway'),
      highways: roadsOf('highway'),
      places: placeBorders && path(placeBorders),
    };
  }, [projection, counties, context, borders, roads, placeBorders]);

  // The area the map can be panned over, at zoom 1 ([x0, y0, x1, y1]): the pictures cover all of it.
  const world = useMemo(() => {
    if (!projection) return null;
    const [[west, south], [east, north]] = PAN_BOUNDS;
    const [x0, y0] = projection([west, north]);
    const [x1, y1] = projection([east, south]);
    return [Math.min(x0, 0), Math.min(y0, 0), Math.max(x1, size.width), Math.max(y1, size.height)];
  }, [projection, size]);

  // ---- Pan and zoom ---------------------------------------------------------
  const zoomer = useMemo(() => d3Zoom().scaleExtent([1, MAX_ZOOM]).clickDistance(4), []);
  const gesturing = useRef(false); // the user is dragging or scrolling the map

  // Fit both pictures to the live view: a CSS transform on each one's GPU layer, so nothing is drawn,
  // laid out or re-rendered. Runs on every pan/zoom event.
  const paint = useCallback(() => {
    const t = view.current;
    const fit = (el, k) => el && (el.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.k / k})`);
    fit(baseRef.current, drawn.current.base);
    fit(labelsRef.current, drawn.current.labels);
    const s = t.k / drawn.current.labels;
    labelsRef.current?.classList.toggle('is-stale', Math.max(s, 1 / s) > STALE_LABEL_ZOOM);
  }, []);

  // Draw a picture again at zoom k (on the next render), unless that's the zoom it's at already.
  const redraw = useCallback((layer, k) => {
    if (asked.current[layer] === k) return;
    asked.current[layer] = k;
    (layer === 'base' ? setBaseK : setLabelK)(k);
  }, []);

  useEffect(() => {
    const svg = select(stageRef.current);
    let settle;
    let byHand = false;
    zoomer
      .on('start', (event) => {
        clearTimeout(settle);
        byHand = Boolean(event.sourceEvent);
        gesturing.current = byHand;
        if (byHand) tips.set(null);
      })
      .on('zoom', (event) => {
        view.current = event.transform;
        paint();
        const s = event.transform.k / asked.current.base;
        if (s >= REDRAW_ZOOM || s <= 1 / (2 * REDRAW_ZOOM)) redraw('base', event.transform.k);
      })
      .on('end', () => {
        gesturing.current = false;
        // Drawn again only if the zoom changed: after a pan both pictures stay as they are.
        const draw = () => {
          redraw('base', view.current.k);
          redraw('labels', view.current.k);
        };
        if (byHand) settle = setTimeout(draw, SETTLE_MS);
        else draw();
      });
    svg.call(zoomer).on('dblclick.zoom', null); // a click picks a county; don't zoom on double-click too
    return () => {
      clearTimeout(settle);
      svg.on('.zoom', null);
    };
  }, [zoomer, paint, redraw, tips]);

  const latest = useRef({});
  latest.current = { shapes, size };
  const lastTarget = useRef(null);

  const fitTo = useCallback(
    (geoid, animate) => {
      const { shapes, size } = latest.current;
      if (!shapes) return;
      const county = geoid && shapes.counties.find((c) => c.geoid === geoid);
      let target = zoomIdentity;
      if (county) {
        const [[x0, y0], [x1, y1]] = shapes.path.bounds(mainPolygon(county.feature));
        const pad = padFor(size.width);
        const w = size.width - pad.left - pad.right;
        const h = size.height - pad.top - pad.bottom;
        const k = Math.max(1, Math.min(MAX_FIT_ZOOM, w / (x1 - x0), h / (y1 - y0)));
        target = zoomIdentity
          .translate(pad.left + (w - k * (x1 - x0)) / 2 - k * x0, pad.top + (h - k * (y1 - y0)) / 2 - k * y0)
          .scale(k);
      }
      const svg = select(stageRef.current).interrupt();
      if (animate && !prefersReducedMotion()) svg.transition().duration(750).call(zoomer.transform, target);
      else svg.call(zoomer.transform, target);
    },
    [zoomer],
  );

  // Every new fitTarget object flies, even back to the county already shown (the recenter button).
  useEffect(() => {
    if (!fitTarget) return;
    lastTarget.current = fitTarget.geoid ?? null;
    fitTo(lastTarget.current, true);
  }, [fitTarget, fitTo]);

  // A resize refits the projection: update the pan limits and re-frame the current view.
  useEffect(() => {
    if (!world) return;
    zoomer
      .extent([
        [0, 0],
        [size.width, size.height],
      ])
      .translateExtent([
        [world[0], world[1]],
        [world[2], world[3]],
      ]);
    fitTo(lastTarget.current, false);
  }, [world, size, zoomer, fitTo]);

  // Fly to a bubble's center, in far enough that every one of its companies gets its own logo (none
  // left in a smaller bubble), even if that leaves some of them off screen.
  const openCluster = (l) => {
    tips.set(null);
    const z = zoomToSeparate(points, l.members, view.current.k, MAX_ZOOM);
    const pad = padFor(size.width);
    const cx = pad.left + (size.width - pad.left - pad.right) / 2;
    const cy = pad.top + (size.height - pad.top - pad.bottom) / 2;
    const target = zoomer.constrain()(
      zoomIdentity.translate(cx - z * l.center[0], cy - z * l.center[1]).scale(z),
      [
        [0, 0],
        [size.width, size.height],
      ],
      zoomer.translateExtent(),
    );
    const svg = select(stageRef.current).interrupt();
    if (prefersReducedMotion()) svg.call(zoomer.transform, target);
    else svg.transition().duration(Math.min(1400, 550 + 180 * Math.log2(z / view.current.k))).call(zoomer.transform, target);
  };

  const zoomBy = (factor) => {
    const svg = select(stageRef.current).interrupt();
    if (prefersReducedMotion()) svg.call(zoomer.scaleBy, factor);
    else svg.transition().duration(250).call(zoomer.scaleBy, factor);
  };

  // ---- Drawing ----------------------------------------------------------------
  const valueOf = (geoid) => values?.[geoid]?.[metric.key];
  // Each county's fill, and whether labels on it need light text: worked out once per change of
  // data or selection, not per label.
  const fills = useMemo(() => {
    const { land, noData } = mapColors(); // this theme's
    const out = {};
    for (const f of counties?.features ?? []) {
      const geoid = f.properties.geoid;
      const v = values?.[geoid]?.[metric.key];
      const color = v == null || !colorScale ? noData : colorScale(v);
      const fill = countyId && geoid !== countyId ? interpolateRgb(color, land)(DIM) : color;
      out[geoid] = { fill, dark: isDark(fill) };
    }
    return out;
  }, [counties, values, metric, colorScale, countyId, theme]); // theme: mapColors() changes with it

  // Only the companies open by the selected year. One with no known opening year can't be placed
  // on the timeline, so it stays hidden.
  const openCompanies = useMemo(
    () =>
      companies && {
        ...companies,
        features: companies.features.filter((f) => f.properties.opened != null && f.properties.opened <= year),
      },
    [companies, year],
  );

  // The companies shown, at zoom 1 (two at the same spot moved apart, so that fully zoomed in each has
  // its own logo), and their markers at the current zoom: re-clustered only when the zoom changes (a
  // pan moves them all alike).
  const points = useMemo(
    () =>
      projection && openCompanies
        ? spreadApart(
            openCompanies.features.map((f) => {
              const [x, y] = projection(f.geometry.coordinates);
              return { x, y, at: f.geometry.coordinates, company: f.properties };
            }),
            MAX_ZOOM,
          )
        : [],
    [projection, openCompanies],
  );
  const markers = useMemo(() => clusterCompanies(points, labelK), [points, labelK]);

  // From DETAIL_ZOOM on, the map's own labels (route numbers, city and place names…) are the ones
  // placed at DETAIL_ZOOM, carried along: not worked out again at each zoom. Placed without the
  // company markers, so they don't change with the year either; a marker hides the ones it covers.
  const detailed = labelK >= DETAIL_ZOOM;
  const frozen = useMemo(() => {
    if (!detailed || !world) return null;
    const k = DETAIL_ZOOM;
    const bounds = world.map((v) => v * k);
    const all = placeLabels({ projection, k, bounds, countyId, counties, countyWidths: shapes.countyWidths, places, shields, points: [], markers: [] });
    return { k, labels: mapText(all) };
  }, [detailed, world, projection, countyId, counties, shapes, places, shields]);

  const labels = useMemo(
    () =>
      world
        ? placeLabels({
            projection,
            k: labelK,
            bounds: world.map((v) => v * labelK),
            countyId,
            counties,
            countyWidths: shapes.countyWidths,
            places,
            shields,
            points,
            markers,
            frozen,
          })
        : [],
    [world, projection, labelK, countyId, counties, shapes, places, shields, points, markers, frozen],
  );

  // After each render, the pictures on screen are drawn at baseK and labelK: fit them to the live
  // view, which may have moved on since they were asked for.
  useLayoutEffect(() => {
    drawn.current = { base: baseK, labels: labelK };
    paint();
  }, [baseK, labelK, labels, shapes, world, paint]);

  // Tooltip at the pointer, for a county, a company or a bubble. It lives in a store, so moving the
  // pointer re-renders only the tooltip, not the map.
  const pointerTip = (what, e) => {
    if (gesturing.current) return;
    const r = wrapRef.current.getBoundingClientRect();
    tips.set({ ...what, x: e.clientX - r.left - wrapRef.current.clientLeft, y: e.clientY - r.top - wrapRef.current.clientTop });
  };
  const hideTip = () => tips.set(null);
  // Keyboard focus shows the tooltip at the county's centre (mouse users already have one).
  const focusTip = (county, e) => {
    if (!e.target.matches(':focus-visible')) return;
    const [x, y] = view.current.apply(shapes.path.centroid(mainPolygon(county.feature)));
    tips.set({ geoid: county.geoid, x, y });
  };
  const pick = (geoid) => {
    tips.set(null); // the map is about to fly away from under the pointer
    onPickCounty(geoid);
  };
  const on = useRef({});
  on.current = { pointerTip, hideTip, openCluster };

  const selected = countyId && shapes?.counties.find((c) => c.geoid === countyId);

  // The map's detail by the zoom it's drawn at; nothing changes from 4x on.
  const k = baseK;
  const zoomClass = k < SHOW.casings ? 'zoom-far' : k < 4 ? 'zoom-mid' : 'zoom-near';
  // Each picture covers the whole pannable area at its zoom; inside it, a point p (at zoom 1) is at k·p.
  const box = (kk) => ({
    style: { left: world[0] * kk, top: world[1] * kk },
    width: (world[2] - world[0]) * kk,
    height: (world[3] - world[1]) * kk,
  });

  return (
    <section ref={wrapRef} className="map-wrap" aria-label="Map of Bay Area counties">
      <div ref={stageRef} className="map-stage">
        {/* Moved and scaled to the live view by paint(); drawn again only when a zoom ends. */}
        <div ref={baseRef} className="map-world">
          {shapes && world && (
            <svg className={`map ${zoomClass}`} {...box(baseK)}>
              <g transform={`translate(${-world[0] * baseK},${-world[1] * baseK}) scale(${baseK})`}>
                {shapes.counties.map((c) => {
                  const name = c.feature.properties.name;
                  return (
                    <path
                      key={c.geoid}
                      className="county"
                      d={c.d}
                      style={{ fill: fills[c.geoid]?.fill }}
                      tabIndex={0}
                      role="button"
                      aria-pressed={c.geoid === countyId}
                      aria-label={`${name} County, ${metric.label}: ${formatValue(valueOf(c.geoid), metric.format)}`}
                      onClick={() => pick(c.geoid)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          pick(c.geoid);
                        }
                      }}
                      onPointerEnter={(e) => pointerTip({ geoid: c.geoid }, e)}
                      onPointerMove={(e) => pointerTip({ geoid: c.geoid }, e)}
                      onPointerLeave={hideTip}
                      onFocus={(e) => focusTip(c, e)}
                      onBlur={hideTip}
                    />
                  );
                })}
                {k >= SHOW.places && shapes.places && (
                  <>
                    <path className="map-places-halo" d={shapes.places} />
                    <path className="map-places" d={shapes.places} />
                  </>
                )}
                {k >= SHOW.highways && shapes.highways && (
                  <>
                    <path className="map-casing map-casing--highway" d={shapes.highways} />
                    <path className="map-road map-road--highway" d={shapes.highways} />
                  </>
                )}
                {shapes.freeways && (
                  <>
                    {k >= SHOW.casings && <path className="map-casing map-casing--freeway" d={shapes.freeways} />}
                    <path className="map-road map-road--freeway" d={shapes.freeways} />
                  </>
                )}
                {/* The grey neighbours go over the roads, trimming them neatly at the region's edge. */}
                {shapes.context && <path className="map-context" d={shapes.context} />}
                <path className="map-borders" d={shapes.inner} />
                <path className="map-coast" d={shapes.outer} />
                <HoverOutline tips={tips} shapes={shapes} countyId={countyId} />
                {selected && <path className="map-outline map-outline--selected" d={selected.d} />}
              </g>
            </svg>
          )}
        </div>
        <div ref={labelsRef} className="map-world map-world--labels" aria-hidden="true">
          {shapes && world && (
            <svg className="map-labels" {...box(labelK)}>
              <g transform={`translate(${-world[0] * labelK} ${-world[1] * labelK})`}>
                <MapLabels labels={labels} fills={fills} on={on} />
              </g>
            </svg>
          )}
        </div>
      </div>

      {size && (
        <MapTip tips={tips} shapes={shapes} width={size.width} metric={metric} valueOf={valueOf} />
      )}

      <div className="zoom-ctl map-panel">
        <button type="button" onClick={() => zoomBy(2)} disabled={labelK >= MAX_ZOOM} aria-label="Zoom in">
          <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        <button type="button" onClick={() => zoomBy(0.5)} disabled={labelK <= 1} aria-label="Zoom out">
          <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M5 12h14" />
          </svg>
        </button>
      </div>
      <p className="map-credit">Data: U.S. Census Bureau · SEC EDGAR · Wikidata · © OpenStreetMap contributors</p>

      {children}
    </section>
  );
}
