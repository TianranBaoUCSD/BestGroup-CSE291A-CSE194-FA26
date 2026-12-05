import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { rgb } from 'd3-color';
import { geoMercator, geoPath } from 'd3-geo';
import { interpolateRgb } from 'd3-interpolate';
import { select } from 'd3-selection';
import 'd3-transition'; // adds selection.transition(), used for the animated zooms
import { zoom as d3Zoom, zoomIdentity } from 'd3-zoom';
import { PAN_BOUNDS } from '../constants.js';
import { NO_DATA_COLOR } from '../lib/colors.js';
import { formatValue } from '../lib/format.js';
import { mainPolygon, splitBorders } from '../lib/geo.js';
import { clusterCompanies, spreadApart, zoomToSeparate } from '../lib/clusters.js';
import { LINE_GAP, placeLabels } from '../lib/labels.js';

const MAX_ZOOM = 32; // close enough to tell apart the companies in one downtown block
const MAX_FIT_ZOOM = 8; // keeps San Francisco from filling the map past the boundaries' detail
// Room kept clear around a fitted view for the floating search bar, legend and zoom buttons.
// On narrow maps the search bar, place chips and legend span the counties, so clear them all.
const padFor = (width) =>
  width < 600 ? { top: 112, right: 64, bottom: 120, left: 36 } : { top: 72, right: 64, bottom: 36, left: 36 };
// Zoom factors at which more detail appears (1 is the whole Bay Area).
const SHOW = { casings: 2, highways: 2, places: 2.5 };
const LAND = '#ECE5DA'; // same as --map-land in styles.css
const DIM = 0.6; // how far the other counties fade toward LAND while one is selected

// While a pan or zoom is under way nothing is re-rendered: the map layer is moved with an SVG
// transform and the labels layer, as a picture, with a CSS one; labels and logos are placed again
// only once the gesture ends. Zoomed further than this from where they were placed, the labels
// would look stretched, so they fade out until then.
const STALE_LABEL_ZOOM = 1.3;

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** True if light text reads better than dark text on this fill (WCAG relative luminance). */
function isDark(fill) {
  const lin = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const { r, g, b } = rgb(fill);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) < 0.21;
}

/** Boxes of the controls floating over the map, so labels aren't placed underneath them. */
function overlayBoxes(wrap) {
  const r = wrap.getBoundingClientRect();
  const dx = r.left + wrap.clientLeft;
  const dy = r.top + wrap.clientTop;
  return [...wrap.querySelectorAll('.map-panel:not(.map-tip), .chip, .map-credit')].map((el) => {
    const b = el.getBoundingClientRect();
    return [b.left - dx, b.top - dy, b.right - dx, b.bottom - dy];
  });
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
  children,
}) {
  const wrapRef = useRef(null);
  const stageRef = useRef(null); // takes the pan/zoom gestures for both layers
  const size = useElementSize(wrapRef);
  // `transform` is the view the labels are placed for: it changes once a pan or zoom ends.
  // `view` follows the gesture itself and moves the drawn layers directly (see paint).
  const [transform, setTransform] = useState(zoomIdentity);
  const view = useRef(zoomIdentity);
  const placedAt = useRef(zoomIdentity); // the view the labels on screen were placed for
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

  // ---- Pan and zoom ---------------------------------------------------------
  const zoomer = useMemo(() => d3Zoom().scaleExtent([1, MAX_ZOOM]).clickDistance(4), []);
  const gesturing = useRef(false); // the user is dragging or scrolling the map

  // Move the drawn map to the live view, and the labels layer with it (its labels were placed for an
  // earlier view), without re-rendering anything. Runs on every pan/zoom event. The labels layer
  // moves by CSS transform on its own compositing layer: no SVG text is laid out again.
  const paint = useCallback(() => {
    const t = view.current;
    const p = placedAt.current;
    baseRef.current?.setAttribute('transform', `translate(${t.x},${t.y}) scale(${t.k})`);
    const layer = labelsRef.current;
    if (!layer) return;
    const s = t.k / p.k;
    layer.style.transform = `translate(${t.x - p.x * s}px, ${t.y - p.y * s}px) scale(${s})`;
    layer.classList.toggle('is-stale', Math.max(s, 1 / s) > STALE_LABEL_ZOOM);
  }, []);

  useEffect(() => {
    const svg = select(stageRef.current);
    zoomer
      .on('start', (event) => {
        gesturing.current = Boolean(event.sourceEvent);
        if (gesturing.current) tips.set(null);
      })
      .on('zoom', (event) => {
        view.current = event.transform;
        paint();
      })
      .on('end', () => {
        gesturing.current = false;
        // Place the labels for where the gesture left the map (once, not on every event).
        const t = view.current;
        setTransform((c) => (c.k === t.k && c.x === t.x && c.y === t.y ? c : t));
      });
    svg.call(zoomer).on('dblclick.zoom', null); // a click picks a county; don't zoom on double-click too
    return () => svg.on('.zoom', null);
  }, [zoomer, paint, tips]);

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
    if (!projection) return;
    const [[west, south], [east, north]] = PAN_BOUNDS;
    const [x0, y0] = projection([west, north]);
    const [x1, y1] = projection([east, south]);
    zoomer
      .extent([
        [0, 0],
        [size.width, size.height],
      ])
      .translateExtent([
        [Math.min(x0, 0), Math.min(y0, 0)],
        [Math.max(x1, size.width), Math.max(y1, size.height)],
      ]);
    fitTo(lastTarget.current, false);
  }, [projection, size, zoomer, fitTo]);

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
    const out = {};
    for (const f of counties?.features ?? []) {
      const geoid = f.properties.geoid;
      const v = values?.[geoid]?.[metric.key];
      const color = v == null || !colorScale ? NO_DATA_COLOR : colorScale(v);
      const fill = countyId && geoid !== countyId ? interpolateRgb(color, LAND)(DIM) : color;
      out[geoid] = { fill, dark: isDark(fill) };
    }
    return out;
  }, [counties, values, metric, colorScale, countyId]);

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
  const markers = useMemo(() => clusterCompanies(points, transform.k), [points, transform.k]);

  const labels = useMemo(
    () =>
      projection
        ? placeLabels({
            projection,
            transform,
            width: size.width,
            height: size.height,
            countyId,
            counties,
            countyWidths: shapes.countyWidths,
            places,
            shields,
            points,
            markers,
            obstacles: overlayBoxes(wrapRef.current),
          })
        : [],
    [projection, transform, size, countyId, counties, shapes, places, shields, points, markers],
  );

  // After each render, the label layer holds labels placed for `transform`: line it up with the
  // live view (which may have moved on since) and lay the map at that view.
  useLayoutEffect(() => {
    placedAt.current = transform;
    paint();
  }, [labels, transform, shapes, paint]);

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

  const selected = countyId && shapes?.counties.find((c) => c.geoid === countyId);

  const k = transform.k;
  const zoomClass = k < SHOW.casings ? 'zoom-far' : k < 4 ? 'zoom-mid' : 'zoom-near';
  const labelClass = (l) =>
    [
      `map-label map-label--${l.kind}`,
      l.muted && 'is-muted',
      l.strong && 'is-strong',
      l.major && 'is-major',
      l.landmark && 'is-landmark',
      l.geoid && fills[l.geoid]?.dark && 'on-dark',
    ]
      .filter(Boolean)
      .join(' ');

  return (
    <section ref={wrapRef} className="map-wrap" aria-label="Map of Bay Area counties">
      <div ref={stageRef} className="map-stage">
        <svg className={`map ${zoomClass}`} width={size?.width} height={size?.height}>
          {shapes && (
            /* Its transform is set by paint(), so a pan or zoom doesn't re-render it. */
            <g ref={baseRef}>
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
          )}
        </svg>
        <svg ref={labelsRef} className="map-labels" width={size?.width} height={size?.height} aria-hidden="true">
          {shapes && (
            <>
              {labels.map((l) =>
                l.kind === 'cluster' ? (
                  <g
                    key={l.key}
                    className="hq-cluster"
                    transform={`translate(${l.x} ${l.y})`}
                    onPointerEnter={(e) => pointerTip({ cluster: l }, e)}
                    onPointerMove={(e) => pointerTip({ cluster: l }, e)}
                    onPointerLeave={hideTip}
                    onClick={() => openCluster(l)}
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
                    onPointerEnter={(e) => pointerTip({ company: l.company, nudged: l.nudged }, e)}
                    onPointerMove={(e) => pointerTip({ company: l.company, nudged: l.nudged }, e)}
                    onPointerLeave={hideTip}
                  >
                    <circle className="hq__shadow" r={l.r} cy="1.2" />
                    <circle className="hq__badge" r={l.r} />
                    {l.company.icon ? (
                      <image
                        href={`${import.meta.env.BASE_URL}${l.company.icon}`}
                        x={-l.r * 0.64}
                        y={-l.r * 0.64}
                        width={l.r * 1.28}
                        height={l.r * 1.28}
                      />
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
              )}
            </>
          )}
        </svg>
      </div>

      {size && (
        <MapTip tips={tips} shapes={shapes} width={size.width} metric={metric} valueOf={valueOf} />
      )}

      <div className="zoom-ctl map-panel">
        <button type="button" onClick={() => zoomBy(2)} disabled={transform.k >= MAX_ZOOM} aria-label="Zoom in">
          <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        <button type="button" onClick={() => zoomBy(0.5)} disabled={transform.k <= 1} aria-label="Zoom out">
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
