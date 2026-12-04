import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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

const moreWidth = (n) => 9 + 6 * String(n).length; // the "+N" pill on a logo with companies counted on it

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
  const svgRef = useRef(null);
  const size = useElementSize(wrapRef);
  const [transform, setTransform] = useState(zoomIdentity);
  const [tip, setTip] = useState(null); // { geoid, x, y } in map pixels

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

  useEffect(() => {
    const svg = select(svgRef.current);
    zoomer
      .on('start', (event) => {
        gesturing.current = Boolean(event.sourceEvent);
        if (gesturing.current) setTip(null);
      })
      .on('zoom', (event) => setTransform(event.transform))
      .on('end', () => {
        gesturing.current = false;
      });
    svg.call(zoomer).on('dblclick.zoom', null); // a click picks a county; don't zoom on double-click too
    return () => svg.on('.zoom', null);
  }, [zoomer]);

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
      const svg = select(svgRef.current).interrupt();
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

  // Fly in on a logo and the companies counted on it, so they spread out (at most 4x per click).
  const zoomToCompanies = (points) => {
    const pts = points.map((p) => projection(p));
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const pad = padFor(size.width);
    const w = size.width - pad.left - pad.right;
    const h = size.height - pad.top - pad.bottom;
    const fit = 0.7 * Math.min(w / Math.max(x1 - x0, 1e-6), h / Math.max(y1 - y0, 1e-6));
    const k = Math.min(MAX_ZOOM, transform.k * 4, Math.max(transform.k * 1.5, fit));
    const target = zoomIdentity
      .translate(pad.left + w / 2 - (k * (x0 + x1)) / 2, pad.top + h / 2 - (k * (y0 + y1)) / 2)
      .scale(k);
    setTip(null);
    const svg = select(svgRef.current).interrupt();
    if (prefersReducedMotion()) svg.call(zoomer.transform, target);
    else svg.transition().duration(600).call(zoomer.transform, target);
  };

  const zoomBy = (factor) => {
    const svg = select(svgRef.current).interrupt();
    if (prefersReducedMotion()) svg.call(zoomer.scaleBy, factor);
    else svg.transition().duration(250).call(zoomer.scaleBy, factor);
  };

  // ---- Drawing ----------------------------------------------------------------
  const valueOf = (geoid) => values?.[geoid]?.[metric.key];
  const fillFor = (geoid) => {
    const v = valueOf(geoid);
    const color = v == null || !colorScale ? NO_DATA_COLOR : colorScale(v);
    return countyId && geoid !== countyId ? interpolateRgb(color, LAND)(DIM) : color;
  };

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
            companies: openCompanies,
            obstacles: overlayBoxes(wrapRef.current),
          })
        : [],
    [projection, transform, size, countyId, counties, shapes, places, shields, openCompanies],
  );

  // Tooltip at the pointer, for a county ({ geoid }) or a company HQ ({ company }).
  const pointerTip = (what, e) => {
    if (gesturing.current) return;
    const r = wrapRef.current.getBoundingClientRect();
    setTip({ ...what, x: e.clientX - r.left - wrapRef.current.clientLeft, y: e.clientY - r.top - wrapRef.current.clientTop });
  };
  // Keyboard focus shows the tooltip at the county's centre (mouse users already have one).
  const focusTip = (county, e) => {
    if (!e.target.matches(':focus-visible')) return;
    const [x, y] = transform.apply(shapes.path.centroid(mainPolygon(county.feature)));
    setTip({ geoid: county.geoid, x, y });
  };
  const pick = (geoid) => {
    setTip(null); // the map is about to fly away from under the pointer
    onPickCounty(geoid);
  };

  const shapeOf = (geoid) => shapes?.counties.find((c) => c.geoid === geoid);
  const selected = countyId && shapeOf(countyId);
  const hovered = tip?.geoid && tip.geoid !== countyId && shapeOf(tip.geoid);
  const tipCounty = tip?.geoid && shapeOf(tip.geoid);

  const k = transform.k;
  const zoomClass = k < SHOW.casings ? 'zoom-far' : k < 4 ? 'zoom-mid' : 'zoom-near';
  const labelClass = (l) =>
    [
      `map-label map-label--${l.kind}`,
      l.muted && 'is-muted',
      l.strong && 'is-strong',
      l.major && 'is-major',
      l.landmark && 'is-landmark',
      l.geoid && isDark(fillFor(l.geoid)) && 'on-dark',
    ]
      .filter(Boolean)
      .join(' ');

  return (
    <section ref={wrapRef} className="map-wrap" aria-label="Map of Bay Area counties">
      <svg ref={svgRef} className={`map ${zoomClass}`} width={size?.width} height={size?.height}>
        {shapes && (
          <>
            <g transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}>
              {shapes.counties.map((c) => {
                const name = c.feature.properties.name;
                return (
                  <path
                    key={c.geoid}
                    className="county"
                    d={c.d}
                    style={{ fill: fillFor(c.geoid) }}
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
                    onPointerLeave={() => setTip(null)}
                    onFocus={(e) => focusTip(c, e)}
                    onBlur={() => setTip(null)}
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
              {hovered && <path className="map-outline map-outline--hover" d={hovered.d} />}
              {selected && <path className="map-outline map-outline--selected" d={selected.d} />}
            </g>
            <g aria-hidden="true">
              {labels
                .filter((l) => l.moved)
                .map((l) => (
                  <g key={`leader:${l.key}`} className="hq-leader">
                    <line x1={l.ax} y1={l.ay} x2={l.x} y2={l.y} />
                    <circle cx={l.ax} cy={l.ay} r="2" />
                  </g>
                ))}
              {labels.map((l) =>
                l.kind === 'hq' ? (
                  <g
                    key={l.key}
                    className={[
                      'hq',
                      `hq--${l.company.kind ?? 'hq'}`,
                      l.company.approx && 'hq--approx',
                      l.hidden.length > 0 && k < MAX_ZOOM && 'hq--zoomable',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    transform={`translate(${l.x} ${l.y})`}
                    onPointerEnter={(e) => pointerTip({ company: l.company, hidden: l.hidden }, e)}
                    onPointerMove={(e) => pointerTip({ company: l.company, hidden: l.hidden }, e)}
                    onPointerLeave={() => setTip(null)}
                    onClick={() => l.hidden.length > 0 && k < MAX_ZOOM && zoomToCompanies([l.at, ...l.hidden.map((h) => h.at)])}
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
                    {l.hidden.length > 0 && (
                      <g className="hq__more" transform={`translate(${l.r * 0.72} ${-l.r * 0.72})`}>
                        <rect x={-1} y={-6.5} width={moreWidth(l.hidden.length)} height={13} rx={6.5} />
                        <text x={moreWidth(l.hidden.length) / 2 - 1} dy="0.35em" textAnchor="middle">
                          +{l.hidden.length}
                        </text>
                      </g>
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
            </g>
          </>
        )}
      </svg>

      {(tipCounty || tip?.company) && (
        <div
          className={`map-tip map-panel${tip.y < 70 ? ' map-tip--below' : ''}`}
          style={{ left: Math.min(Math.max(tip.x, 130), size.width - 130), top: tip.y }}
          aria-hidden="true"
        >
          {tipCounty ? (
            <>
              <strong>{tipCounty.feature.properties.name} County</strong>
              <br />
              {metric.label}: {formatValue(valueOf(tip.geoid), metric.format)}
            </>
          ) : (
            <>
              <strong>{tip.company.name}</strong>
              <br />
              {tip.company.kind === 'office' ? 'Office' : 'Headquarters'}
              {tip.company.city ? ` · ${tip.company.city}` : ''}
              {tip.company.opened != null && ` · ${tip.company.opened_basis === 'founded' ? 'founded' : 'opened'} ${tip.company.opened}`}
              <br />
              <span className="map-tip__meta">
                {tip.company.public ? tip.company.ticker : tip.company.parent ? `Part of ${tip.company.parent}` : 'Private company'}
                {tip.company.approx && (
                  <>
                    <br />
                    Street address not public: shown at the city center
                  </>
                )}
                <br />
                Source: {tip.company.source}
              </span>
              {tip.hidden?.length > 0 && (
                <span className="map-tip__more">
                  +{tip.hidden.length} more here: {tip.hidden.slice(0, 5).map((h) => h.name).join(', ')}
                  {tip.hidden.length > 5 ? ', …' : ''}
                  {k < MAX_ZOOM && <em>Click to zoom in</em>}
                </span>
              )}
            </>
          )}
        </div>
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
