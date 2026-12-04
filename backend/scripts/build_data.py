"""Download official Census boundaries and data for the nine Bay Area counties.

Writes:
  frontend/public/data/counties.geojson      county outlines (Census cartographic boundaries)
  frontend/public/data/context.geojson       neighbouring counties, simplified (map backdrop)
  frontend/public/data/roads.geojson         freeways and state highways, with route-shield spots
  frontend/public/data/places.geojson        city and CDP outlines (e.g. Stanford), with label spots
  frontend/public/data/subdivisions.geojson  county subdivisions (Census "CCDs")
  backend/data/metrics.csv                   housing + demographic metrics by GEOID and year

The API no longer reads metrics.csv: it queries PostgreSQL, loaded by scripts/load_data.py.
Only the boundary files are still used, so run this with --skip-data.

Run from the project root (needs internet):
    python backend/scripts/build_data.py
    python backend/scripts/build_data.py --skip-geo      # data only
    python backend/scripts/build_data.py --years 2015 2020 2023

A free Census API key (https://api.census.gov/data/key_signup.html) raises rate
limits: export CENSUS_API_KEY=... before running. It works without one for light use.

Data coverage notes:
  * ACS 5-year estimates exist for county subdivisions from 2009 onward. "2015"
    means the 2011–2015 five-year estimate.
  * 2000 comes from the Decennial Census (SF1/SF3). Subdivision codes changed
    after 2000, so some 2000 values may not line up with today's boundaries.
  * 2001–2008 have no subdivision-level data; the API serves the nearest year.
  * Dollar values are nominal (not adjusted for inflation).
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import os
import re
import sys
import urllib.parse
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path

try:
    import shapefile  # pyshp
except ImportError:  # pragma: no cover
    shapefile = None

ROOT = Path(__file__).resolve().parents[2]
GEO_OUT = ROOT / "frontend" / "public" / "data"
CSV_OUT = ROOT / "backend" / "data" / "metrics.csv"

STATE = "06"
COUNTIES = {
    "001": "Alameda",
    "013": "Contra Costa",
    "041": "Marin",
    "055": "Napa",
    "075": "San Francisco",
    "081": "San Mateo",
    "085": "Santa Clara",
    "095": "Solano",
    "097": "Sonoma",
}
GEO_VINTAGE = 2023
COUSUB_URL = f"https://www2.census.gov/geo/tiger/GENZ{GEO_VINTAGE}/shp/cb_{GEO_VINTAGE}_{STATE}_cousub_500k.zip"
COUNTY_URL = f"https://www2.census.gov/geo/tiger/GENZ{GEO_VINTAGE}/shp/cb_{GEO_VINTAGE}_us_county_500k.zip"

# Neighbouring counties (any state) touching this box are drawn as grey backdrop on the map.
# It must cover everything the map can pan to; see PAN_BOUNDS in frontend/src/constants.js.
CONTEXT_BBOX = (-124.8, 35.9, -119.6, 40.0)  # west, south, east, north
CONTEXT_TOLERANCE = 0.002  # degrees (~200 m): backdrop only, so it can be coarser

# Highways (TIGER/Line primary + secondary roads) and city/place outlines drawn over the counties.
ROADS_URL = f"https://www2.census.gov/geo/tiger/TIGER{GEO_VINTAGE}/PRISECROADS/tl_{GEO_VINTAGE}_{STATE}_prisecroads.zip"
PLACE_URL = f"https://www2.census.gov/geo/tiger/GENZ{GEO_VINTAGE}/shp/cb_{GEO_VINTAGE}_{STATE}_place_500k.zip"
ROAD_TOLERANCE = 0.0002  # degrees (~20 m)
PLACE_TOLERANCE = 0.0005  # ~50 m
SHIELD_SPACING = 0.08  # degrees between candidate route-shield spots along a highway
ROUTE_RE = re.compile(r"^(?:I-|US Hwy|State (?:Rte|Hwy)) ?(\d+)$")  # "I- 280", "US Hwy 101", "State Rte 92"
ROUTE_PREFIX = {"I": "I-", "U": "US-", "S": "SR-"}

ACS_YEARS = list(range(2009, 2025))  # 5-year ACS; extend when new releases come out
ACS_VARS = [
    "B25077_001E",  # median home value
    "B25064_001E",  # median gross rent
    "B25003_001E", "B25003_002E",  # occupied units, owner-occupied
    "B25002_001E", "B25002_003E",  # housing units, vacant
    "B01003_001E",  # total population
    "B19013_001E",  # median household income
    "B01002_001E",  # median age
    "B15003_001E", "B15003_022E", "B15003_023E", "B15003_024E", "B15003_025E",  # education (2012+)
]


# ----------------------------------------------------------------------------- helpers
def http_get(url: str, timeout: int = 120) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "cse194-bay-area-explorer"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def census_api(dataset: str, year: int, variables: list[str], for_: str, in_: str | None) -> list[dict]:
    params = {"get": ",".join(["NAME", *variables]), "for": for_}
    if in_:
        params["in"] = in_
    if key := os.environ.get("CENSUS_API_KEY"):
        params["key"] = key
    url = f"https://api.census.gov/data/{year}/{dataset}?{urllib.parse.urlencode(params)}"
    rows = json.loads(http_get(url))
    header, *body = rows
    return [dict(zip(header, r)) for r in body]


def num(row: dict, var: str) -> float | None:
    try:
        v = float(row.get(var))
    except (TypeError, ValueError):
        return None
    return None if v < 0 else v  # Census uses large negative sentinels for "no estimate"


def pct(part: float | None, whole: float | None) -> float | None:
    return round(100 * part / whole, 2) if part is not None and whole else None


def geoid_of(row: dict) -> str:
    if "county subdivision" in row:
        return row["state"] + row["county"] + row["county subdivision"]
    return row["state"] + row["county"]


def round_coords(obj):
    if isinstance(obj, float):
        return round(obj, 5)
    if isinstance(obj, (list, tuple)):
        return [round_coords(x) for x in obj]
    return obj


# ----------------------------------------------------------------------------- boundaries
def read_zipped_shapefile(url: str):
    if shapefile is None:
        sys.exit("pyshp is missing: pip install -r backend/requirements.txt")
    print(f"  downloading {url}")
    z = zipfile.ZipFile(io.BytesIO(http_get(url, timeout=300)))
    name = next(n[:-4] for n in z.namelist() if n.endswith(".shp"))
    reader = shapefile.Reader(
        shp=io.BytesIO(z.read(name + ".shp")),
        shx=io.BytesIO(z.read(name + ".shx")),
        dbf=io.BytesIO(z.read(name + ".dbf")),
    )
    fields = [f[0] for f in reader.fields[1:]]
    for sr in reader.iterShapeRecords():
        yield dict(zip(fields, sr.record)), sr.shape.__geo_interface__


def polygons(geom: dict) -> list:
    """A Polygon or MultiPolygon's coordinates as a list of polygons (each a list of rings)."""
    return [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]


def bbox_intersects(geom: dict, box: tuple[float, float, float, float]) -> bool:
    xs = [p[0] for poly in polygons(geom) for p in poly[0]]
    ys = [p[1] for poly in polygons(geom) for p in poly[0]]
    west, south, east, north = box
    return min(xs) <= east and max(xs) >= west and min(ys) <= north and max(ys) >= south


def bbox_of(features: list[dict], margin: float = 0.0) -> tuple[float, float, float, float]:
    """(west, south, east, north) of the features' outer rings."""
    pts = [p for f in features for poly in polygons(f["geometry"]) for p in poly[0]]
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return min(xs) - margin, min(ys) - margin, max(xs) + margin, max(ys) + margin


def douglas_peucker(pts: list[tuple], tol: float) -> list[tuple]:
    """Simplify an open polyline, always keeping both ends."""
    def dist(p, a, b):
        dx, dy = b[0] - a[0], b[1] - a[1]
        if dx == dy == 0:
            return ((p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2) ** 0.5
        return abs(dy * (p[0] - a[0]) - dx * (p[1] - a[1])) / (dx * dx + dy * dy) ** 0.5

    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        dmax, imax = 0.0, -1
        for i in range(a + 1, b):
            d = dist(pts[i], pts[a], pts[b])
            if d > dmax:
                dmax, imax = d, i
        if dmax > tol:
            keep[imax] = True
            stack += [(a, imax), (imax, b)]
    return [p for p, k in zip(pts, keep) if k]


def simplify_shared(features: list[dict], fixed: set[tuple], tol: float) -> None:
    """Douglas–Peucker every ring of `features` in place without opening gaps between neighbours.

    A vertex stays put if it is in `fixed` or if the set of rings using it changes there
    (the end of a shared border). Only the runs between those vertices are simplified, and a
    shared run is the same list of points in both rings, so both sides simplify identically.
    """
    rings = [ring for f in features for poly in polygons(f["geometry"]) for ring in poly]
    owners: dict[tuple, set[int]] = defaultdict(set)
    for i, ring in enumerate(rings):
        for p in ring:
            owners[tuple(p)].add(i)

    def simplify_ring(ring):
        pts = [tuple(p) for p in ring[:-1]]  # drop the closing point
        n = len(pts)
        pinned = [
            i for i, p in enumerate(pts)
            if p in fixed or owners[p] != owners[pts[i - 1]] or owners[p] != owners[pts[(i + 1) % n]]
        ]
        if not pinned:  # an island, or a coast-only ring
            far = max(range(n), key=lambda i: (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2)
            pinned = [0, far] if far else [0]
        out = []
        for a, b in zip(pinned, pinned[1:] + [pinned[0] + n]):
            out += douglas_peucker([pts[i % n] for i in range(a, b + 1)], tol)[:-1]
        out.append(out[0])
        return out if len(out) >= 4 else None

    for f in features:
        polys = []
        for poly in polygons(f["geometry"]):
            outer, *holes = [simplify_ring(r) for r in poly]
            if outer:  # tiny islands collapse to nothing; drop them
                polys.append([outer, *(h for h in holes if h)])
        f["geometry"] = (
            {"type": "Polygon", "coordinates": polys[0]}
            if len(polys) == 1
            else {"type": "MultiPolygon", "coordinates": polys}
        )


class PointInPolygons:
    """Point-in-polygon test against many non-overlapping polygons at once.

    Even-odd ray casting over every ring together: a border shared by two polygons is
    crossed twice (out of one, into the other), so the answer is "inside any of them".
    Edges are bucketed by latitude so each test only looks at a few dozen of them.
    """

    BAND = 0.01

    def __init__(self, features: list[dict]):
        self.bands: dict[int, list[tuple]] = defaultdict(list)
        for f in features:
            for poly in polygons(f["geometry"]):
                for ring in poly:
                    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
                        for b in range(int(min(y1, y2) // self.BAND), int(max(y1, y2) // self.BAND) + 1):
                            self.bands[b].append((x1, y1, x2, y2))

    def __contains__(self, point) -> bool:
        x, y = point
        inside = False
        for x1, y1, x2, y2 in self.bands.get(int(y // self.BAND), ()):
            if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
                inside = not inside
        return inside


def ring_area(ring) -> float:
    return sum(ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1] for i in range(len(ring) - 1)) / 2


def label_point(geom: dict) -> list[float]:
    """Roughly the point inside a polygon farthest from its edge: where its name fits best."""
    ring = max((poly[0] for poly in polygons(geom)), key=lambda r: abs(ring_area(r)))
    kx = math.cos(math.radians(ring[0][1]))  # degrees of longitude are shorter
    inside = PointInPolygons([{"geometry": {"type": "Polygon", "coordinates": [ring]}}])

    def clearance(x, y):
        best = math.inf
        for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
            dx, dy = (x2 - x1) * kx, y2 - y1
            px, py = (x - x1) * kx, y - y1
            t = max(0.0, min(1.0, (px * dx + py * dy) / (dx * dx + dy * dy or 1)))
            best = min(best, math.hypot(px - t * dx, py - t * dy))
        return best

    xs, ys = [p[0] for p in ring], [p[1] for p in ring]
    x0, y0, w, h = min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)
    best = (-1.0, (x0 + w / 2, y0 + h / 2))
    for _ in range(2):  # a coarse grid over the polygon, then a finer one around the winner
        n = 12
        for i in range(n + 1):
            for j in range(n + 1):
                p = (x0 + w * i / n, y0 + h * j / n)
                if p in inside and (c := clearance(*p)) > best[0]:
                    best = (c, p)
        cx, cy = best[1]
        w, h = w / 4, h / 4
        x0, y0 = cx - w / 2, cy - h / 2
    return [round(best[1][0], 5), round(best[1][1], 5)]


def write_geojson(fname: str, feats: list[dict]) -> None:
    path = GEO_OUT / fname
    path.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")))
    print(f"  wrote {path.relative_to(ROOT)} ({len(feats)} features, {path.stat().st_size // 1024} KB)")


def build_counties() -> tuple[list[dict], list[dict]]:
    """The nine counties at full detail, plus a simplified ring of neighbours drawn as backdrop."""
    GEO_OUT.mkdir(parents=True, exist_ok=True)

    counties, context = [], []
    for props, geom in read_zipped_shapefile(COUNTY_URL):
        geom = {"type": geom["type"], "coordinates": round_coords(geom["coordinates"])}
        if props["STATEFP"] == STATE and props["COUNTYFP"] in COUNTIES:
            counties.append({
                "type": "Feature",
                "properties": {"geoid": props["GEOID"], "name": COUNTIES[props["COUNTYFP"]]},
                "geometry": geom,
            })
        elif bbox_intersects(geom, CONTEXT_BBOX):
            context.append({
                "type": "Feature",
                "properties": {"geoid": props["GEOID"], "name": props["NAME"], "state": props["STUSPS"]},
                "geometry": geom,
            })

    # Borders shared with the nine counties stay at full detail so the two files meet exactly.
    bay_vertices = {tuple(p) for f in counties for poly in polygons(f["geometry"]) for ring in poly for p in ring}
    simplify_shared(context, fixed=bay_vertices, tol=CONTEXT_TOLERANCE)

    write_geojson("counties.geojson", counties)
    write_geojson("context.geojson", context)
    return counties, context


def build_roads(counties: list[dict], context: list[dict]) -> None:
    """Freeways and state highways in the nine counties, bridges included, plus route-shield spots.

    The map draws the grey neighbouring counties on top of the roads, so roads only need to
    reach a little past the region's edge; everything deeper inside a neighbour is dropped.
    """
    region = PointInPolygons(counties)
    neighbours = PointInPolygons(context)
    west, south, east, north = bbox_of(counties, margin=0.05)

    cell = 0.02
    open_cell: dict[tuple[int, int], bool] = {}  # cell centre is in the region or on the water

    def keep(p) -> bool:
        cx, cy = int(p[0] // cell), int(p[1] // cell)
        for c in ((cx + dx, cy + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)):
            if c not in open_cell:
                open_cell[c] = ((c[0] + 0.5) * cell, (c[1] + 0.5) * cell) not in neighbours
            if open_cell[c]:
                return True
        return False

    lines: dict[tuple, list] = defaultdict(list)  # (class, route) -> simplified lines
    route_points: dict[str, list] = defaultdict(list)
    for props, geom in read_zipped_shapefile(ROADS_URL):
        mtfcc, rttyp = props["MTFCC"], props["RTTYP"]
        if mtfcc == "S1100":
            cls = "freeway"
        elif mtfcc == "S1200" and rttyp in ROUTE_PREFIX:
            cls = "highway"
        else:
            continue
        parts = [geom["coordinates"]] if geom["type"] == "LineString" else geom["coordinates"]
        m = ROUTE_RE.match(props["FULLNAME"]) if rttyp in ROUTE_PREFIX else None
        route = ROUTE_PREFIX[rttyp] + m.group(1) if m else None
        for part in parts:
            if not any(west <= x <= east and south <= y <= north for x, y in part):
                continue
            run = []
            for p in part:
                if keep(p):
                    run.append(tuple(p))
                    continue
                if len(run) > 1:
                    lines[cls, route].append(douglas_peucker(run, ROAD_TOLERANCE))
                run = []
            if len(run) > 1:
                lines[cls, route].append(douglas_peucker(run, ROAD_TOLERANCE))
            if route:
                route_points[route] += part

    feats = [
        {
            "type": "Feature",
            "properties": {"class": cls, "route": route},
            "geometry": {"type": "MultiLineString", "coordinates": round_coords(ls)},
        }
        for (cls, route), ls in sorted(lines.items(), key=lambda kv: (kv[0][0], kv[0][1] or ""))
    ]
    # Shield spots: the vertex nearest the centre of each grid cell the route passes through.
    for route, pts in sorted(route_points.items()):
        best: dict[tuple[int, int], tuple] = {}
        for x, y in pts:
            c = (int(x // SHIELD_SPACING), int(y // SHIELD_SPACING))
            d = (x - (c[0] + 0.5) * SHIELD_SPACING) ** 2 + (y - (c[1] + 0.5) * SHIELD_SPACING) ** 2
            if c not in best or d < best[c][0]:
                best[c] = (d, (x, y))
        for _, p in sorted(best.values(), key=lambda v: (v[1][1], v[1][0])):
            if p in region:
                feats.append({
                    "type": "Feature",
                    "properties": {"shield": route},
                    "geometry": {"type": "Point", "coordinates": round_coords(p)},
                })
    write_geojson("roads.geojson", feats)


def build_places(counties: list[dict]) -> None:
    """City and CDP outlines (Stanford is a CDP) in the nine counties, with a spot for each name."""
    region = PointInPolygons(counties)
    box = bbox_of(counties)
    feats = []
    for props, geom in read_zipped_shapefile(PLACE_URL):
        if not bbox_intersects(geom, box):
            continue
        geom = {"type": geom["type"], "coordinates": round_coords(geom["coordinates"])}
        at = label_point(geom)
        if at not in region:
            continue
        feats.append({
            "type": "Feature",
            "properties": {
                "name": props["NAME"],
                "kind": "cdp" if props["LSAD"] == "57" else "city",  # 25 city, 43 town, 57 CDP
                "label": at,
            },
            "geometry": geom,
        })
    simplify_shared(feats, fixed=set(), tol=PLACE_TOLERANCE)
    write_geojson("places.geojson", feats)


def build_subdivisions() -> None:
    GEO_OUT.mkdir(parents=True, exist_ok=True)

    subs = []
    for props, geom in read_zipped_shapefile(COUSUB_URL):
        if props["COUNTYFP"] in COUNTIES:
            subs.append({
                "type": "Feature",
                "properties": {
                    "geoid": props["GEOID"],
                    "name": props["NAME"],
                    "county": COUNTIES[props["COUNTYFP"]],
                    "county_geoid": STATE + props["COUNTYFP"],
                    "approximate": False,
                },
                "geometry": {"type": geom["type"], "coordinates": round_coords(geom["coordinates"])},
            })
    write_geojson("subdivisions.geojson", subs)


def build_geo() -> None:
    counties, context = build_counties()
    build_roads(counties, context)
    build_places(counties)
    build_subdivisions()


# ----------------------------------------------------------------------------- metrics
def acs_metrics(row: dict) -> dict[str, float | None]:
    edu = [num(row, v) for v in ("B15003_022E", "B15003_023E", "B15003_024E", "B15003_025E")]
    return {
        "median_home_value": num(row, "B25077_001E"),
        "median_gross_rent": num(row, "B25064_001E"),
        "owner_occupied_pct": pct(num(row, "B25003_002E"), num(row, "B25003_001E")),
        "vacancy_rate_pct": pct(num(row, "B25002_003E"), num(row, "B25002_001E")),
        "population": num(row, "B01003_001E"),
        "median_household_income": num(row, "B19013_001E"),
        "median_age": num(row, "B01002_001E"),
        "bachelors_pct": pct(sum(edu), num(row, "B15003_001E")) if None not in edu else None,
    }


def fetch_acs(year: int) -> list[tuple[str, int, str, float]]:
    # B15003 starts in 2012; ask only for variables that exist that year.
    variables = [v for v in ACS_VARS if year >= 2012 or not v.startswith("B15003")]
    county_list = ",".join(COUNTIES)
    rows = census_api("acs/acs5", year, variables, f"county:{county_list}", f"state:{STATE}")
    for code in COUNTIES:
        rows += census_api("acs/acs5", year, variables, "county subdivision:*", f"state:{STATE} county:{code}")
    out = []
    for r in rows:
        for metric, value in acs_metrics(r).items():
            if value is not None:
                out.append((geoid_of(r), year, metric, value))
    return out


def fetch_2000() -> list[tuple[str, int, str, float]]:
    """Decennial 2000 (best effort: variable names follow the 2000 SF1/SF3 tables)."""
    sf1_vars = ["P001001", "P013001", "H003001", "H003003", "H004001", "H004002"]
    sf3_vars = ["H085001", "H063001", "P053001"]
    county_list = ",".join(COUNTIES)
    merged: dict[str, dict] = {}
    for dataset, variables in (("dec/sf1", sf1_vars), ("dec/sf3", sf3_vars)):
        rows = census_api(dataset, 2000, variables, f"county:{county_list}", f"state:{STATE}")
        for code in COUNTIES:
            rows += census_api(dataset, 2000, variables, "county subdivision:*", f"state:{STATE} county:{code}")
        for r in rows:
            merged.setdefault(geoid_of(r), {}).update(r)
    out = []
    for geoid, r in merged.items():
        metrics = {
            "population": num(r, "P001001"),
            "median_age": num(r, "P013001"),
            "vacancy_rate_pct": pct(num(r, "H003003"), num(r, "H003001")),
            "owner_occupied_pct": pct(num(r, "H004002"), num(r, "H004001")),
            "median_home_value": num(r, "H085001"),
            "median_gross_rent": num(r, "H063001"),
            "median_household_income": num(r, "P053001"),
        }
        out += [(geoid, 2000, m, v) for m, v in metrics.items() if v is not None]
    return out


def build_metrics(years: list[int], include_2000: bool) -> None:
    records: list[tuple[str, int, str, float]] = []
    if include_2000:
        try:
            print("  Decennial 2000 …")
            records += fetch_2000()
        except Exception as exc:  # keep going; 2000 is a bonus
            print(f"    skipped 2000: {exc}")
    for year in years:
        try:
            print(f"  ACS 5-year {year} …")
            records += fetch_acs(year)
        except Exception as exc:
            print(f"    skipped {year}: {exc}")

    CSV_OUT.parent.mkdir(parents=True, exist_ok=True)
    with CSV_OUT.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["geoid", "year", "metric", "value"])
        w.writerows(sorted(records))
    print(f"  wrote {CSV_OUT.relative_to(ROOT)} ({len(records)} rows)")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--skip-geo", action="store_true", help="don't re-download boundaries")
    ap.add_argument("--skip-data", action="store_true", help="don't download metrics")
    ap.add_argument("--years", type=int, nargs="*", default=ACS_YEARS, help="ACS 5-year end years")
    ap.add_argument("--no-2000", action="store_true", help="skip the Decennial 2000 pull")
    args = ap.parse_args()

    if not args.skip_geo:
        print("Boundaries")
        build_geo()
    if not args.skip_data:
        print("Metrics")
        build_metrics(args.years, include_2000=not args.no_2000)
    print("Done.")


if __name__ == "__main__":
    main()
