"""Tech companies in the nine Bay Area counties, for the map's company layer: every company's
headquarters, plus the Bay Area offices of well-known tech companies (Amazon in East Palo Alto,
IBM in San Jose, Google in San Francisco).

Writes:
  frontend/public/data/companies.geojson   one point per headquarters or office, most prominent first
  frontend/public/logos/<domain>.png       each company's favicon

Sources, each with one job:
  * SEC EDGAR (data.sec.gov): every exchange-listed company, at the business address it files.
  * Wikidata: private companies and start-ups headquartered here, the tech companies based
    elsewhere whose offices we look for, and every company's display name, other names, website,
    owner and how well known it is (number of Wikipedia articles).
  * OpenStreetMap: where offices are. The exact office of companies Wikidata only places in a
    city, the Bay Area offices of every well-known tech company, and offices for the few SEC
    filers that list only a P.O. box or an address the Census geocoder can't place.
Addresses become coordinates through the U.S. Census geocoder. Icons come from Google's
favicon service, the same icons siliconvalleymap.org shows. A headquarters with no known street
address is put at its city's center and marked approximate ("approx": true).

Every feature lists the records it came from ("refs"): "sec:<CIK>", "wd:<Q-id>" or
"osm:<node|way|relation>/<id>". REF_URLS says which page each one is.

Every download is cached in backend/data/cache/, so re-runs are quick and polite; delete that
folder to refresh. Run from the project root (needs internet the first time):
    python backend/scripts/build_companies.py
"""

from __future__ import annotations

import csv
import datetime as dt
import hashlib
import io
import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_data import GEO_OUT, ROOT, PointInPolygons, bbox_of  # noqa: E402

CACHE = ROOT / "backend" / "data" / "cache"
LOGOS = ROOT / "frontend" / "public" / "logos"
OPENED_FILE = ROOT / "backend" / "data" / "office_opened.json"
OPENED_TODO = ROOT / "backend" / "data" / "office_opened_todo.txt"
USER_AGENT = "bay-area-map-build/1.0 (data script)"
BBOX = (-123.6, 36.85, -121.2, 38.9)  # west, south, east, north: generous box around the nine counties
REF_URLS = {
    "sec": "https://www.sec.gov/edgar/browse/?CIK={}",
    "wd": "https://www.wikidata.org/wiki/{}",
    "osm": "https://www.openstreetmap.org/{}",
}

MIN_SITELINKS = 1  # a private company needs a Wikipedia article (in any language)
WORLD_MIN_SITELINKS = 20  # tech companies based outside the Bay Area: how well known, to look for their offices
OFFICE_MIN_FAME = 10  # Bay Area companies this well known get their other offices mapped too
HQ_CAMPUS_KM = 2.0  # a company's buildings this close to its headquarters are part of that campus
SITE_KM = 1.0  # a company's buildings this close together are one site
MAX_SITES_PER_CITY = 2  # a company's biggest sites in each city
MAX_SITES = 8  # and in all
# Only well-known companies make the map: this many Wikipedia articles (an office needs a better
# known company), or a listed company with at least this much stock in public hands (US$).
MIN_FAME = {"hq": 10, "approx": 13, "office": 25}
MIN_FLOAT = 10e9
# Order on the map (which logos win when they'd overlap): Wikipedia coverage, offices and
# approximate headquarters counting for less than a headquarters at its address.
WEIGHT = {"hq": 1.0, "approx": 0.8, "office": 0.5}

# SEC industry (SIC) codes counted as tech: computers, electronics and semiconductors (incl. chip
# equipment, batteries, lidar, robotics), EVs and aircraft, telecom, e-commerce, software and
# internet services, streaming, ed-tech, and fintech (consumer credit, brokers, finance services;
# in the Bay Area, the listed companies under those codes that aren't funds are fintechs).
# Others (e.g. Airbnb, filed as "services to dwellings") count if Wikidata describes them as tech.
TECH_SIC = (
    {str(c) for c in range(3570, 3580)}
    | {str(c) for c in range(3600, 3700)}
    | {"3559", "3569", "3711", "3714", "3721", "3760", "3825", "3827", "3861", "5961", "7841", "8200"}
    | {str(c) for c in range(4810, 4900)}
    | {str(c) for c in range(7370, 7380)}
    | {"7389", "6141", "6199", "6211"}
)
NOT_A_COMPANY = re.compile(r"\b(ETF|Trust|Fund|Acquisition|Bancorp|Capital|BDC|Liquidation)\b", re.I)

# Wikidata wording (instance-of + industry).
TECH_WORDS = re.compile(
    r"software|internet|technolog|computer|semiconductor|electronic|e-commerce|online|social (media|network)"
    r"|video game|artificial intelligence|machine learning|cloud|fintech|financial technology|payment"
    r"|telecom|website|web service|data|cyber|network|robot|autonomous|search engine|streaming|saas|platform"
    r"|mobile|hardware|startup|start-up|unicorn|aerospace|electric vehicle|self-driving|quantum|crypto|blockchain",
    re.I,
)
# Stricter, for companies based elsewhere: their industry itself must be tech ("automobile"
# contains "mobile", and big conglomerates list everything from biotech to retail).
WORLD_TECH = re.compile(
    r"\bsoftware|\binternet\b|information technology|information and communications|\bcomputer|semiconductor"
    r"|^electronics( industry)?$|consumer electronics|electronic components|e-commerce|online (shopping|marketplace|service|video)"
    r"|cloud|artificial intelligence|video game|^telecommunications?( industry)?$|mobile phone|social (media|networking)"
    r"|search engine|streaming|computer security|cyber|robotics|fintech|payment processing|networking hardware"
    r"|^technology( industry| company)?$|internet of things|data (processing|analytics|management)|electric vehicle"
    r"|autonomous|self-driving|aerospace|battery",  # battery: Tesla; not "automotive" (carmakers' local offices)
    re.I,
)
# A Wikidata item that is a business at all ("information technology" itself has an industry).
BUSINESS_TYPES = re.compile(
    r"business|company|enterprise|corporation|conglomerate|subsidiary|manufacturer|developer|publisher|firm"
    r"|startup|organi[sz]ation|operator|provider|brand|website|keiretsu|chaebol|zaibatsu|cooperative",
    re.I,
)
# A homepage that is a parked domain, a registrar's placeholder or a bare server page.
PARKED = re.compile(
    r"domain (name )?(is|may be) for sale|buy this domain|this domain (has been|is) (registered|parked|for sale)"
    r"|parked (free|domain)|domain parking|sedoparking|hugedomains|dan\.com|afternic|bodis|parkingcrew"
    r"|this web ?page is parked|future home of something quite cool|domain (has )?expired|welcome to nginx"
    r"|apache2? (ubuntu |debian )?default page|it works!|index of /|account suspended|coming soon</title>",
    re.I,
)
COMPANY_WORDS = re.compile(
    r"business|company|enterprise|corporation|startup|start-up|subsidiary|developer|manufacturer|studio|firm|unicorn", re.I
)
LIFE_SCIENCES = re.compile(r"biotech|pharma|therapeutic|medic|health|diagnostic|genom|clinical|life science", re.I)
# Not a tech company: a type whose head noun is one of these ("hotel" is out, "hotel booking
# website" isn't), or a type with one of the NOT_TYPE_ANY words, unless the entry is also typed as a
# tech company (GitHub is a "data library" and a "technology company").
NOT_TYPE_HEAD = re.compile(
    r"\b(school|university|college|museum|church|hospital|team|club|band|label|agency|association|party"
    r"|newspaper|magazine|station|restaurant|winery|brewery|hotel|bank|foundation|consortium|government|institute)$",
    re.I,
)
NOT_TYPE_ANY = re.compile(
    r"non-?profit|501\(c\)|charit|librar|venture capital|investment|standards|political|pornograph|adult|erotic"
    r"|rail|transit|public transport",
    re.I,
)
TECH_COMPANY_TYPE = re.compile(
    r"(technology|software|internet|computer|electronics|semiconductor|video game) (company|developer|manufacturer)", re.I
)
GENERIC_WORDS = {
    "group", "international", "technologies", "technology", "software", "holdings", "holding", "platforms",
    "computer", "motors", "networks", "communications", "systems", "labs", "company", "the", "financial",
}

# OpenStreetMap features that can be a company's office: an office (of these kinds) or an office,
# commercial or industrial building, and nothing that's really a shop, depot, data center or venue.
OFFICE_TAGS = {"company", "it", "research", "yes", "engineering", "engineer"}  # not "telecommunication": mostly phone exchanges
OFFICE_BUILDINGS = {"office", "commercial", "industrial", "yes"}
NOT_OFFICE_KEYS = (
    "amenity", "shop", "tourism", "leisure", "sport", "railway", "public_transport", "aeroway", "healthcare",
    "telecom", "power", "craft", "club", "historic", "emergency", "military", "place", "highway",
)
NOT_OFFICE_NAME = re.compile(
    r"\b(store|supercharger|charging|locker|delivery|fulfil+ment|sort cent|warehouse|distribution|parking|garage"
    r"|data ?cent(er|re)|cafe|café|caff[eè]|shuttle|arena|stadium|transit|station|theat(er|re)|pavilion|showroom"
    r"|outlet|kiosk|retail|museum|visitor|repair|service cent(er|re)|association|society|union|council|church|school"
    r"|club|trading|realty|insurance|dental|clinic|salon)\b",
    re.I,
)
EXCHANGES = {
    "New York Stock Exchange": "NYSE", "NASDAQ": "Nasdaq", "Tokyo Stock Exchange": "TSE", "Korea Exchange": "KRX",
    "London Stock Exchange": "LSE", "Hong Kong Stock Exchange": "HKEX", "Shanghai Stock Exchange": "SSE",
    "Shenzhen Stock Exchange": "SZSE", "Taiwan Stock Exchange": "TWSE", "Frankfurt Stock Exchange": "FWB",
    "Euronext Paris": "Euronext", "Toronto Stock Exchange": "TSX", "National Stock Exchange of India": "NSE",
}
# Phone and cable carriers: a building named after one is usually an exchange, not an office.
CARRIER = re.compile(r"telecommunication|mobile network operator|internet service provider|cable television|telephone company", re.I)
# What follows a company's name on a building of its own: "IBM Almaden Research Center", "Oracle Building 12".
BUILDINGISH = re.compile(r"\d|\b(building|bldg|campus|research|labs?|laborator(y|ies)|cent(er|re)|offices?|hq|headquarters|tower)\b")
# Media and consumer brands that only look like tech in Wikidata's wording.
NOT_TECH = re.compile(r"\bfilm|animation|anime|manga|comic|record label|e-cigarette|vap(e|ing)|tobacco|nicotine|juul|review aggregat", re.I)
# A Wikidata description saying the company no longer exists.
GONE = re.compile(r"\b(former|defunct|dissolved|bankrupt|closed|was an?)\b", re.I)
# Company names that are also everyday words: an office named "Block 12" or "Square One" isn't theirs.
COMMON_WORDS = {
    "block", "square", "box", "x", "target", "zoom", "visa", "chime", "ripple", "plaid", "nest", "ring", "wish", "king",
    "sigma", "proton", "pioneer", "sharp", "opera", "dice", "bell", "lotus", "axiom", "planet", "quanta", "pandora", "canon",
}


# ----------------------------------------------------------------------------- fetching
def fetch(url: str, *, data: bytes | None = None, headers: dict | None = None, timeout: int = 180) -> bytes:
    req = urllib.request.Request(url, data=data, headers={"User-Agent": USER_AGENT, **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def cached(name: str, get, *, binary: bool = False):
    """Return the cached result of get() under CACHE/name, calling it only the first time."""
    path = CACHE / name
    if path.exists():
        return path.read_bytes() if binary else json.loads(path.read_text())
    value = get()
    path.parent.mkdir(parents=True, exist_ok=True)
    if binary:
        path.write_bytes(value)
    else:
        path.write_text(json.dumps(value))
    return value


def digest(value) -> str:
    """Short fingerprint of a query's input, so its cache is redone when the input changes."""
    return hashlib.sha1(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()[:10]


def short_exchange(name: str | None) -> str | None:
    return EXCHANGES.get(name, name) if name else None


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9.-]+", "-", text.lower()).strip("-")[:80] or hashlib.sha1(text.encode()).hexdigest()[:12]


def sparql(query: str) -> list[dict]:
    body = urllib.parse.urlencode({"query": query}).encode()
    for attempt in range(4):  # the public endpoint times out now and then under load
        try:
            raw = fetch(
                "https://query.wikidata.org/sparql",
                data=body,
                headers={"Accept": "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded"},
                timeout=300,
            )
            break
        except urllib.error.HTTPError as err:
            if err.code < 500 or attempt == 3:
                raise
            time.sleep(20 * (attempt + 1))
    return [{k: v["value"] for k, v in row.items()} for row in json.loads(raw)["results"]["bindings"]]


def sparql_by_item(name: str, qids, make_query, size: int = 150) -> dict[str, dict]:
    """One row per Wikidata item, asked for in batches and cached item by item under
    CACHE/wikidata/<name>.json, so a later run only asks about items it hasn't seen."""
    path = CACHE / "wikidata" / f"{name}.json"
    known = json.loads(path.read_text()) if path.exists() else {}
    todo = sorted(set(qids) - set(known))
    for i in range(0, len(todo), size):
        batch = todo[i : i + size]
        rows = {r["company"].rsplit("/", 1)[-1]: r for r in sparql(make_query(" ".join(f"wd:{q}" for q in batch)))}
        known.update({q: rows.get(q) for q in batch})
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(known))
    return {q: known[q] for q in qids if known.get(q)}


def overpass(query: str) -> list[dict]:
    raw = fetch("https://overpass-api.de/api/interpreter", data=urllib.parse.urlencode({"data": query}).encode(), timeout=600)
    return json.loads(raw)["elements"]


def nominatim(params: dict) -> list[dict]:
    key = hashlib.sha1(json.dumps(params, sort_keys=True).encode()).hexdigest()[:16]

    def get():
        time.sleep(1.1)  # Nominatim usage policy: at most one request per second
        url = "https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode({**params, "format": "jsonv2", "limit": 1})
        return json.loads(fetch(url))

    return cached(f"nominatim/{key}.json", get)


def census_geocode(addresses: dict[str, tuple[str, str, str, str]]) -> dict[str, list[float]]:
    """Batch-geocode {id: (street, city, state, zip)} with the Census geocoder -> {id: [lon, lat]}."""
    if not addresses:
        return {}
    rows = io.StringIO()
    csv.writer(rows).writerows([k, *v] for k, v in addresses.items())
    boundary = uuid.uuid4().hex
    body = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="benchmark"\r\n\r\nPublic_AR_Current\r\n'
        f'--{boundary}\r\nContent-Disposition: form-data; name="addressFile"; filename="a.csv"\r\n'
        f"Content-Type: text/csv\r\n\r\n{rows.getvalue()}\r\n--{boundary}--\r\n"
    ).encode()
    raw = fetch(
        "https://geocoding.geo.census.gov/geocoder/locations/addressbatch",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        timeout=600,
    ).decode()
    out = {}
    for row in csv.reader(io.StringIO(raw)):
        if len(row) > 5 and row[2] in ("Match", "Tie") and row[5]:
            out[row[0]] = [float(v) for v in row[5].split(",")]
    return out


def site_alive(domain: str, name: str) -> bool:
    """Whether the company's website still answers as that company. No answer at all, or a
    redirect to some other company's site (pacbell.com -> att.com, fireeye.com -> trellix.com),
    means the company is gone. Error pages count as an answer: bots are often refused (403)."""

    def get():
        for url in (f"https://{domain}/", f"https://www.{domain}/", f"http://{domain}/"):
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; " + USER_AGENT + ")"})
            try:
                with urllib.request.urlopen(req, timeout=20) as resp:
                    return {"status": resp.status, "final": resp.geturl()}
            except urllib.error.HTTPError as err:
                return {"status": err.code, "final": err.geturl()}
            except Exception:  # no such host, refused, timed out, broken certificate: try the next form
                continue
        return {"status": 0, "final": None}

    r = cached(f"alive/{slug(domain)}.json", get)
    if r["status"] in (0, 404, 410) or not r["final"]:
        return False
    landed = registered(urllib.parse.urlparse(r["final"]).netloc)
    first_word = (norm(name).split() or [""])[0]
    return landed == registered(domain) or (len(first_word) >= 4 and first_word in landed)


def site_parked(domain: str) -> bool:
    """Whether the homepage is a parked domain or placeholder (a company that's gone, whose
    domain still answers)."""

    def get():
        req = urllib.request.Request(f"https://{domain}/", headers={"User-Agent": "Mozilla/5.0 (compatible; " + USER_AGENT + ")"})
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                body = resp.read(300_000).decode("utf-8", "replace")
        except Exception:
            return {"parked": False}  # refused or blocked: site_alive already judged it
        return {"parked": bool(PARKED.search(body)) or len(body.strip()) < 200}

    return cached(f"parked/{slug(domain)}.json", get)["parked"]


def registered(host: str) -> str:
    """'investor.example.co.uk' -> 'example.co.uk', 'www.example.com' -> 'example.com'."""
    parts = host.lower().split(":")[0].split(".")
    keep = 3 if len(parts) > 2 and parts[-2] in ("co", "com", "org", "net", "ac") and len(parts[-1]) == 2 else 2
    return ".".join(parts[-keep:])


# ----------------------------------------------------------------------------- text and geometry
LEGAL_SUFFIX = re.compile(r"[,.]?\s+(inc|incorporated|corp|corporation|co|company|llc|ltd|limited|plc|holdings?|s\.a)\.?$", re.I)
NUM_WORDS = {"ONE": "1", "TWO": "2", "THREE": "3", "FOUR": "4", "FIVE": "5", "SIX": "6", "SEVEN": "7", "EIGHT": "8", "NINE": "9", "TEN": "10"}


def clean_name(name: str) -> str:
    """'LAM RESEARCH CORP' -> 'Lam Research', 'Airbnb, Inc.' -> 'Airbnb', 'Lumentum (United States)' -> 'Lumentum'."""
    name = re.sub(r"\s*/[A-Z]{2}/?$", "", name.strip())
    name = re.sub(r"\s*\((United States|USA|US|company|American company|corporation)\)$", "", name, flags=re.I)
    while (shorter := LEGAL_SUFFIX.sub("", name)) != name:
        name = shorter
    if name.isupper() and len(name) > 4:
        name = " ".join(w if len(w) <= 3 and w.isalpha() and w not in {"THE", "AND"} else w.capitalize() for w in name.split())
    return name.strip(" ,.")


def norm(name: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9]+", " ", clean_name(name).lower()).split())


def core(name: str) -> str:
    """Name without generic tails or spaces: 'Lucid Group' and 'Lucid Motors' -> 'lucid'."""
    words = norm(name).split()
    while len(words) > 1 and words[-1] in GENERIC_WORDS:
        words.pop()
    return "".join(words)


def domain_of(url: str | None) -> str | None:
    if not url:
        return None
    host = urllib.parse.urlparse(url if "//" in url else f"https://{url}").netloc.lower()
    return host.removeprefix("www.") or None


def point(wkt: str | None) -> tuple[float, float] | None:
    m = re.match(r"Point\(([-\d.eE]+) ([-\d.eE]+)\)", wkt or "")
    return (float(m.group(1)), float(m.group(2))) if m else None


def km(a, b) -> float:
    kx = math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((a[0] - b[0]) * kx, a[1] - b[1]) * 111.2


def clean_street(street: str) -> str:
    """Drop suite/floor details the geocoder chokes on: '900 Main St, Suite 12' -> '900 MAIN ST'."""
    s = re.split(r",|\s(?:SUITE|STE\.?|UNIT|BLDG\.?|BUILDING|FLOOR|FL\.?)\s|\s#|\s\d+(?:ST|ND|RD|TH)\s+FL", street.upper().strip())[0]
    first, _, rest = s.partition(" ")
    return (NUM_WORDS.get(first, first) + " " + rest).strip(" .")


def excluded_kind(types: str) -> bool:
    ts = [t.strip() for t in types.split("|") if t.strip()]
    if any(NOT_TYPE_HEAD.search(t) for t in ts):
        return True
    return any(NOT_TYPE_ANY.search(t) for t in ts) and not any(TECH_COMPANY_TYPE.search(t) for t in ts)


def kinds(row: dict | None) -> str:
    """What Wikidata says the item is: its types, industries and one-line description."""
    return f"{row.get('types', '')}|{row.get('industries', '')}|{row.get('desc', '')}" if row else ""


def clusters(items: list[dict], apart_km: float) -> list[list[dict]]:
    """Group items (dicts with "at") so that any two closer than apart_km share a group."""
    groups: list[list[dict]] = []
    for it in items:
        near = [g for g in groups if any(km(it["at"], o["at"]) < apart_km for o in g)]
        groups = [g for g in groups if all(g is not n for n in near)] + [[it, *(o for g in near for o in g)]]
    return groups


class Towns:
    """Which city or census-designated place a point is in (frontend/public/data/places.geojson)."""

    def __init__(self):
        feats = json.loads((GEO_OUT / "places.geojson").read_text())["features"]
        self.towns = [(f["properties"]["name"], bbox_of([f]), PointInPolygons([f])) for f in feats]

    def at(self, p) -> str | None:
        x, y = p
        return next((n for n, (w, s, e, nn), poly in self.towns if w <= x <= e and s <= y <= nn and p in poly), None)


# ----------------------------------------------------------------------------- Wikidata
def wikidata_bay() -> list[dict]:
    """Organisations whose current headquarters is in (or at a building in) the Bay Area box."""
    west, south, east, north = BBOX
    query = f"""
SELECT ?company (SAMPLE(?name) AS ?label) (SAMPLE(?sl) AS ?sitelinks)
  (SAMPLE(?hqName) AS ?hq) (SAMPLE(?hqCoord) AS ?hqPoint) (SAMPLE(?pop) AS ?hqPop)
  (SAMPLE(?qualCoord) AS ?qcoord) (SAMPLE(?coord) AS ?ccoord) (SAMPLE(?qualStreet) AS ?qstreet) (SAMPLE(?street) AS ?cstreet)
  (SAMPLE(?website) AS ?site) (SAMPLE(?cik) AS ?CIK) (SAMPLE(?parentName) AS ?parent) (SAMPLE(?ownerName) AS ?owner)
  (SAMPLE(?exName) AS ?exchange) (SAMPLE(?tick) AS ?ticker)
  (SAMPLE(?description) AS ?desc)
  (GROUP_CONCAT(DISTINCT ?typeName; separator="|") AS ?types) (GROUP_CONCAT(DISTINCT ?indName; separator="|") AS ?industries)
WHERE {{
  SERVICE wikibase:box {{
    ?hqItem wdt:P625 ?hqCoord .
    bd:serviceParam wikibase:cornerSouthWest "Point({west} {south})"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerNorthEast "Point({east} {north})"^^geo:wktLiteral .
  }}
  ?company p:P159 ?st . ?st ps:P159 ?hqItem .
  FILTER NOT EXISTS {{ ?st pq:P582 [] }}
  FILTER NOT EXISTS {{ ?st wikibase:rank wikibase:DeprecatedRank }}
  ?company wikibase:sitelinks ?sl . FILTER(?sl >= {MIN_SITELINKS})
  FILTER NOT EXISTS {{ ?company wdt:P576 [] }}
  ?company rdfs:label ?name . FILTER(LANG(?name) = "en")
  ?hqItem rdfs:label ?hqName . FILTER(LANG(?hqName) = "en")
  OPTIONAL {{ ?hqItem wdt:P1082 ?pop }}
  OPTIONAL {{ ?st pq:P625 ?qualCoord }}
  OPTIONAL {{ ?st pq:P6375 ?qualStreet }}
  OPTIONAL {{ ?company wdt:P625 ?coord }}
  OPTIONAL {{ ?company wdt:P6375 ?street }}
  OPTIONAL {{ ?company wdt:P856 ?website }}
  OPTIONAL {{ ?company wdt:P5531 ?cik }}
  OPTIONAL {{ ?company wdt:P749 ?par . ?par rdfs:label ?parentName . FILTER(LANG(?parentName) = "en") }}
  OPTIONAL {{ ?company wdt:P127 ?own . ?own rdfs:label ?ownerName . FILTER(LANG(?ownerName) = "en") }}
  OPTIONAL {{ ?company schema:description ?description . FILTER(LANG(?description) = "en") }}
  OPTIONAL {{
    ?company p:P414 ?listing . ?listing ps:P414 ?ex . FILTER NOT EXISTS {{ ?listing pq:P582 [] }}
    ?ex rdfs:label ?exName . FILTER(LANG(?exName) = "en")
    OPTIONAL {{ ?listing pq:P249 ?tick }}
  }}
  OPTIONAL {{ ?company wdt:P31 ?t . ?t rdfs:label ?typeName . FILTER(LANG(?typeName) = "en") }}
  OPTIONAL {{ ?company wdt:P452 ?i . ?i rdfs:label ?indName . FILTER(LANG(?indName) = "en") }}
}}
GROUP BY ?company"""
    rows = cached("wikidata/bay_v3.json", lambda: sparql(query))
    for r in rows:
        r["qid"] = r["company"].rsplit("/", 1)[-1]
        r["hq_at"] = point(r.get("hqPoint"))
        r["settlement"] = bool(r.get("hqPop"))
        # Where Wikidata itself puts the headquarters, if more exact than a city.
        r["exact_at"] = point(r.get("qcoord")) or point(r.get("ccoord")) or (None if r["settlement"] else r["hq_at"])
    return rows


def wikidata_by_cik(names: dict[int, str]) -> dict[int, dict]:
    """Wikidata's entry for each SEC company {cik: SEC name}, wherever Wikidata says it is headquartered."""
    values = " ".join(f'"{c:010d}"' for c in sorted(names))
    query = f"""
SELECT ?company ?cik (SAMPLE(?name) AS ?label) (SAMPLE(?sl) AS ?sitelinks) (SAMPLE(?website) AS ?site)
  (GROUP_CONCAT(DISTINCT ?typeName; separator="|") AS ?types) (GROUP_CONCAT(DISTINCT ?indName; separator="|") AS ?industries)
WHERE {{
  VALUES ?cik {{ {values} }}
  ?company wdt:P5531 ?cik ; wikibase:sitelinks ?sl .
  FILTER NOT EXISTS {{ ?company wdt:P576 [] }}  # not the dissolved predecessor sharing the number
  OPTIONAL {{ ?company rdfs:label ?name . FILTER(LANG(?name) = "en") }}
  OPTIONAL {{ ?company wdt:P856 ?website }}
  OPTIONAL {{ ?company wdt:P31 ?t . ?t rdfs:label ?typeName . FILTER(LANG(?typeName) = "en") }}
  OPTIONAL {{ ?company wdt:P452 ?i . ?i rdfs:label ?indName . FILTER(LANG(?indName) = "en") }}
}}
GROUP BY ?company ?cik"""
    return best_by(cached(f"wikidata/by_cik_{digest(sorted(names))}.json", lambda: sparql(query)), lambda r: int(r["cik"]), names)


def wikidata_by_ticker(names: dict[str, str]) -> dict[str, dict]:
    """Wikidata's entry for each Nasdaq/NYSE ticker {ticker: SEC name}; many entries have a ticker but no SEC number."""
    values = " ".join(f'"{t}"' for t in sorted(names))
    query = f"""
SELECT ?company ?tick (SAMPLE(?name) AS ?label) (SAMPLE(?sl) AS ?sitelinks) (SAMPLE(?website) AS ?site)
  (GROUP_CONCAT(DISTINCT ?typeName; separator="|") AS ?types) (GROUP_CONCAT(DISTINCT ?indName; separator="|") AS ?industries)
WHERE {{
  VALUES ?tick {{ {values} }}
  ?company p:P414 ?listing . ?listing pq:P249 ?tick ; ps:P414 ?ex .
  FILTER(?ex IN (wd:Q82059, wd:Q13677))  # Nasdaq, New York Stock Exchange
  ?company wikibase:sitelinks ?sl .
  FILTER NOT EXISTS {{ ?company wdt:P576 [] }}
  OPTIONAL {{ ?company rdfs:label ?name . FILTER(LANG(?name) = "en") }}
  OPTIONAL {{ ?company wdt:P856 ?website }}
  OPTIONAL {{ ?company wdt:P31 ?t . ?t rdfs:label ?typeName . FILTER(LANG(?typeName) = "en") }}
  OPTIONAL {{ ?company wdt:P452 ?i . ?i rdfs:label ?indName . FILTER(LANG(?indName) = "en") }}
}}
GROUP BY ?company ?tick"""
    return best_by(cached(f"wikidata/by_ticker_{digest(sorted(names))}.json", lambda: sparql(query)), lambda r: r["tick"], names)


def wikidata_namesake_fame(qids) -> dict[str, int]:
    """How well known each company's namesake product or service is: the SEC number usually sits
    on a thin "Pinterest, Inc." entry, while the Wikipedia articles are on "Pinterest" itself
    (owned, operated or developed by it, and named with the same first word)."""

    def query(values: str) -> str:
        return f"""
SELECT ?company (MAX(?sl) AS ?fame) WHERE {{
  VALUES ?company {{ {values} }}
  ?company rdfs:label ?cl . FILTER(LANG(?cl) = "en")
  {{ ?x wdt:P127|wdt:P137|wdt:P178|wdt:P176|wdt:P749 ?company }} UNION {{ ?company wdt:P1830|wdt:P1056 ?x }}
  ?x rdfs:label ?xl . FILTER(LANG(?xl) = "en")
  FILTER(STRSTARTS(LCASE(?xl), LCASE(STRBEFORE(CONCAT(?cl, " "), " "))))
  ?x wikibase:sitelinks ?sl .
}}
GROUP BY ?company"""

    return {q: int(r["fame"]) for q, r in sparql_by_item("namesake_fame", qids, query, size=200).items()}


def best_by(rows: list[dict], key, names: dict) -> dict:
    """One row per key. Several entries can share an SEC number or ticker (HP Inc. and the old
    Hewlett-Packard): prefer the one named like the SEC filing, then the best known."""
    best: dict = {}
    rank = lambda r: (core(r.get("label", "")) == core(names.get(key(r), "")), int(r["sitelinks"]))
    for r in rows:
        r["qid"] = r["company"].rsplit("/", 1)[-1]
        k = key(r)
        if k not in best or rank(r) > rank(best[k]):
            best[k] = r
    return best


def wikidata_world() -> list[dict]:
    """Well-known companies anywhere with a tech industry: the ones whose Bay Area offices we map."""
    query = f"""
SELECT ?company (SAMPLE(?sl) AS ?sitelinks) (GROUP_CONCAT(DISTINCT ?indName; separator="|") AS ?industries) WHERE {{
  ?company wdt:P452 ?i ; wikibase:sitelinks ?sl . FILTER(?sl >= {WORLD_MIN_SITELINKS})
  FILTER NOT EXISTS {{ ?company wdt:P576 [] }}
  ?i rdfs:label ?indName . FILTER(LANG(?indName) = "en")
}}
GROUP BY ?company"""
    rows = cached("wikidata/world.json", lambda: sparql(query))
    return [r["company"].rsplit("/", 1)[-1] for r in rows if any(WORLD_TECH.search(i) for i in r["industries"].split("|"))]


def wikidata_details(qids) -> dict[str, dict]:
    """Name, website, listing, owner, type and industry of each item."""

    def query(values: str) -> str:
        return f"""
SELECT ?company (SAMPLE(?name) AS ?label) (SAMPLE(?sl) AS ?sitelinks) (SAMPLE(?website) AS ?site) (SAMPLE(?end) AS ?dissolved)
  (SAMPLE(?description) AS ?desc)
  (SAMPLE(?par) AS ?parentId) (SAMPLE(?parentName) AS ?parent) (SAMPLE(?own) AS ?ownerId) (SAMPLE(?ownerName) AS ?owner)
  (SAMPLE(?exName) AS ?exchange) (SAMPLE(?tick) AS ?ticker)
  (GROUP_CONCAT(DISTINCT ?typeName; separator="|") AS ?types) (GROUP_CONCAT(DISTINCT ?indName; separator="|") AS ?industries)
WHERE {{
  VALUES ?company {{ {values} }}
  ?company wikibase:sitelinks ?sl .
  OPTIONAL {{ ?company rdfs:label ?name . FILTER(LANG(?name) = "en") }}
  OPTIONAL {{ ?company wdt:P856 ?website }}
  OPTIONAL {{ ?company wdt:P576 ?end }}
  OPTIONAL {{ ?company schema:description ?description . FILTER(LANG(?description) = "en") }}
  OPTIONAL {{ ?company wdt:P749 ?par . ?par rdfs:label ?parentName . FILTER(LANG(?parentName) = "en") }}
  OPTIONAL {{ ?company wdt:P127 ?own . ?own rdfs:label ?ownerName . FILTER(LANG(?ownerName) = "en") }}
  OPTIONAL {{
    ?company p:P414 ?listing . ?listing ps:P414 ?ex . FILTER NOT EXISTS {{ ?listing pq:P582 [] }}
    ?ex rdfs:label ?exName . FILTER(LANG(?exName) = "en")
    OPTIONAL {{ ?listing pq:P249 ?tick }}
  }}
  OPTIONAL {{ ?company wdt:P31 ?t . ?t rdfs:label ?typeName . FILTER(LANG(?typeName) = "en") }}
  OPTIONAL {{ ?company wdt:P452 ?i . ?i rdfs:label ?indName . FILTER(LANG(?indName) = "en") }}
}}
GROUP BY ?company"""

    return sparql_by_item("details_v2", qids, query)


def wikidata_founded(qids) -> dict[str, int]:
    """Year each company was founded (Wikidata P571), {Q-id: year}."""

    def query(values: str) -> str:
        return f"""
SELECT ?company (MIN(?inc) AS ?founded) WHERE {{
  VALUES ?company {{ {values} }}
  OPTIONAL {{ ?company wdt:P571 ?inc }}
}} GROUP BY ?company"""

    out = {}
    for q, r in sparql_by_item("founded", qids, query, size=200).items():
        m = re.match(r"(\d{4})-", r.get("founded", ""))
        if m:
            out[q] = int(m.group(1))
    return out


def wikidata_aliases(qids) -> dict[str, list[str]]:
    """Other English names of each item ("Facebook" for Meta Platforms)."""

    def query(values: str) -> str:
        return f"""
SELECT ?company (GROUP_CONCAT(DISTINCT ?alias; separator="|") AS ?aliases) WHERE {{
  VALUES ?company {{ {values} }}
  ?company skos:altLabel ?alias . FILTER(LANG(?alias) = "en")
}}
GROUP BY ?company"""

    return {q: r["aliases"].split("|") for q, r in sparql_by_item("aliases", qids, query, size=300).items()}


# ----------------------------------------------------------------------------- OpenStreetMap
class Offices:
    """Named offices, company buildings and anything tagged with a Wikidata id in the box."""

    EXTRA = re.compile(r"^(hq|headquarters|campus|office|offices|inc|corporate|global|world|main)?\s*((building|bldg|hq|mpk|sfo|sf)?\s*[a-z]?\d*[a-z]?)?$")
    NAME_TAGS = ("name", "operator", "brand", "official_name", "alt_name", "short_name", "loc_name")

    def __init__(self):
        west, south, east, north = BBOX
        box = f"({south},{west},{north},{east})"
        query = f"""
[out:json][timeout:300];
(
  nwr["office"]["name"]{box};
  nwr["office"]["operator"]{box};
  nwr["office"]["brand"]{box};
  nwr["building"]["name"]["building"!~"house|residential|apartments|school|church|garage|shed|hut|cabin|farm|barn|university|college|hospital"]{box};
  nwr["building"~"^(office|commercial|industrial)$"]["operator"]{box};
  nwr["wikidata"]["name"]{box};
  nwr["operator:wikidata"]{box};
  nwr["brand:wikidata"]["office"]{box};
);
out center tags;"""
        self.all = []
        self.by_qid: dict[str, list] = {}
        for e in cached("osm/offices_v2.json", lambda: overpass(query)):
            c = e.get("center") or ({"lon": e["lon"], "lat": e["lat"]} if "lon" in e else None)
            if not c:
                continue
            t = e["tags"]
            o = {
                "tags": t,
                "at": (c["lon"], c["lat"]),
                "name": norm(t.get("name", "")),
                "ref": f"osm:{e['type']}/{e['id']}",
                "qid_tags": [(k, q.strip()) for k in ("wikidata", "operator:wikidata", "brand:wikidata") for q in t.get(k, "").split(";") if q.strip()],
                "office_like": self.office_like(t),
            }
            o["qids"] = [q for _, q in o["qid_tags"]]
            self.all.append(o)
            for q in o["qids"]:
                self.by_qid.setdefault(q, []).append(o)

    @staticmethod
    def office_like(t: dict) -> bool:
        """Could be a company's office (not a shop, depot, data center, venue or bus stop)."""
        if any(k in t for k in NOT_OFFICE_KEYS) or any(NOT_OFFICE_NAME.search(t.get(k, "")) for k in Offices.NAME_TAGS):
            return False
        if "office" in t:
            return t["office"] in OFFICE_TAGS
        return t.get("building") in OFFICE_BUILDINGS or (t.get("landuse") in ("commercial", "industrial") and "building" not in t)

    def find(self, qid: str | None, name: str, near, radius: float) -> dict | None:
        """This company's office: tagged with its Wikidata id, or named after it, within
        `radius` km of `near`. Offices beat other buildings; then the nearest wins."""
        tagged = [o for o in self.by_qid.get(qid or "", []) if km(o["at"], near) <= radius]
        if tagged:
            return min(tagged, key=lambda o: ("office" not in o["tags"], km(o["at"], near)))
        want = norm(name)
        if len(want) < 3:
            return None
        named = [
            o
            for o in self.all
            if (o["name"] == want or (o["name"].startswith(want + " ") and self.EXTRA.match(o["name"][len(want) + 1 :])))
            and km(o["at"], near) <= radius
        ]
        return min(named, key=lambda o: (o["name"] != want, "office" not in o["tags"], km(o["at"], near)), default=None)


def osm_website(o: dict | None) -> str | None:
    if not o:
        return None
    t = o["tags"]
    return t.get("website") or t.get("contact:website") or t.get("brand:website")


class CompanyIndex:
    """Recognises which company an OpenStreetMap feature belongs to: by the Wikidata id it's
    tagged with (or that item's owner), else by a name, operator or brand that is the company's
    name or one of its other names, alone or followed by more ("Amazon Lab126 SJC3",
    "Oracle Santa Clara Building 12", "IBM Almaden Research Center")."""

    def __init__(self, companies: list[dict], details: dict[str, dict]):
        self.by_qid = {c["qid"]: c for c in companies}
        self.details = details
        self.keys: dict[str, list[tuple]] = defaultdict(list)  # name -> [(is its main name, fame, company, spelling)]
        for c in companies:
            for i, name in enumerate([c["name"], *c.get("aliases", [])]):
                key = norm(name)
                if len(key) >= 2 and not key.isdigit():
                    self.keys[key].append((i == 0, c["fame"], c, clean_name(name)))

    def match(self, o: dict) -> dict | None:
        """The company this feature is an office of, if the evidence is good enough: a Wikidata
        tag, or the feature's own name; a building merely operated by the company (an AT&T
        exchange) or named like it ("Pioneer Hall") must also be tagged as an office."""
        t = o["tags"]
        an_office = "office" in t or t.get("building") in ("office", "commercial") or "landuse" in t  # landuse: a campus
        for key, q in o["qid_tags"]:
            if key != "wikidata" and not an_office:
                continue  # operated by or branded as the company, but not an office (a phone exchange)
            if q in self.by_qid:
                return self.by_qid[q]
            d = self.details.get(q) or {}
            for owner in (d.get("parentId"), d.get("ownerId")):
                if owner and owner.rsplit("/", 1)[-1] in self.by_qid:
                    return self.by_qid[owner.rsplit("/", 1)[-1]]
        best = None
        for tag in Offices.NAME_TAGS:
            raw = o["tags"].get(tag, "")
            text = norm(raw)
            words = text.split()
            # Every leading run of words, longest first: "amazon web services" before "amazon".
            for n in range(len(words), 0, -1):
                key = " ".join(words[:n])
                if key not in self.keys:
                    continue
                if n < len(words):  # a prefix: only for distinctive names, on an office
                    short = len(key) < 4 and not (len(key) >= 3 and raw.startswith(key.upper() + " "))
                    if short or key in COMMON_WORDS or not (an_office or BUILDINGISH.search(" ".join(words[n:]))):
                        continue
                elif tag in ("operator", "brand") and not an_office:
                    continue
                cand = max(self.keys[key], key=lambda k: (k[0], k[1]))
                # "Dice" (a job site) isn't "DICE" (a game studio): short or everyday names must match exactly.
                if (len(key) <= 4 or key in COMMON_WORDS) and n == len(words) and clean_name(raw) not in {k[3] for k in self.keys[key]}:
                    continue
                if cand[2].get("carrier") and "office" not in t:
                    continue
                if key in COMMON_WORDS and cand[2].get("kind") != "hq":
                    continue  # an office just called "Proton": only a Wikidata tag can say which Proton
                score = (tag == "name", n, cand[0], cand[1])
                if not best or score > best[0]:
                    best = (score, cand[2])
                break
        return best[1] if best else None


# ----------------------------------------------------------------------------- public companies (SEC)
def recent_float_frames() -> list[dict]:
    """Every SEC filer's latest public float, with its home state (one request per quarter)."""
    today = dt.date.today()
    rows: dict[int, dict] = {}
    for back in range(8, 0, -1):  # the last eight calendar quarters, oldest first
        y, q = divmod(today.year * 4 + (today.month - 1) // 3 - back, 4)
        period = f"CY{y}Q{q + 1}I"
        try:
            data = cached(
                f"sec/frame_{period}.json",
                lambda p=period: json.loads(fetch(f"https://data.sec.gov/api/xbrl/frames/dei/EntityPublicFloat/USD/{p}.json")),
            )
        except urllib.error.HTTPError:
            continue  # quarter not published yet
        for r in data["data"]:
            rows[r["cik"]] = r
    return list(rows.values())


def sec_filers() -> list[dict]:
    """Exchange-listed companies whose business address is in California, with that address."""
    california = [r for r in recent_float_frames() if r.get("loc") == "US-CA"]
    print(f"  SEC: {len(california)} public companies based in California")
    out = []
    for r in california:
        def get(cik=r["cik"]):
            time.sleep(0.12)  # SEC fair-access limit: 10 requests per second
            return json.loads(fetch(f"https://data.sec.gov/submissions/CIK{cik:010d}.json"))

        d = cached(f"sec/submissions/{r['cik']}.json", get)
        listed = [e for e in d.get("exchanges") or [] if e and e != "OTC"]
        if not listed or d.get("sic") == "6770" or NOT_A_COMPANY.search(d["name"]):
            continue  # delisted or over-the-counter, a blank-check shell, or a fund/trust/bank
        a = d["addresses"]["business"]
        street = a.get("street1") or ""
        if not re.match(r"\d|ONE|TWO|THREE|FOUR|FIVE|P\.?\s?O\.? BOX", street.upper()) and a.get("street2"):
            street = a["street2"]  # street1 is "C/O ..." or the company's name
        out.append({
            "cik": r["cik"],
            "sec_name": d["name"],
            "sic": d.get("sic") or "",
            "symbol": (d.get("tickers") or [None])[0],
            "ticker": f"{listed[0]}: {d['tickers'][0]}" if d.get("tickers") else listed[0],
            "website": d.get("website") or None,
            "float": r["val"],
            "city": (a.get("city") or "").strip().title(),
            "address": (clean_street(street), (a.get("city") or "").strip(), a.get("stateOrCountry") or "", (a.get("zipCode") or "")[:5]),
            "po_box": bool(re.match(r"P\.?\s?O\.? BOX", street.upper())),
        })
    return out


def city_center(city: str) -> tuple[float, float] | None:
    hit = nominatim({"city": city, "state": "CA", "countrycodes": "us"})
    return (float(hit[0]["lon"]), float(hit[0]["lat"])) if hit else None


def locate_filers(filers: list[dict], bay: list[dict], offices: Offices, by_cik: dict) -> None:
    """Set f['at'] for each SEC filer: its geocoded street address, else where Wikidata or
    OpenStreetMap has its office (P.O. boxes, new streets like 1 Apple Park Way), else the
    center of its city (f['approx'])."""
    addresses = {str(f["cik"]): f["address"] for f in filers if not f["po_box"]}
    spots = cached(f"sec/geocoded_{digest(addresses)}.json", lambda: census_geocode(addresses))
    for f in filers:
        f["at"], f["approx"], f["located_by"] = None, False, f"sec:{f['cik']}"
        if str(f["cik"]) in spots:
            f["at"] = tuple(spots[str(f["cik"])])
            continue
        street, city, state, zipcode = f["address"]
        if not f["po_box"]:
            hit = nominatim({"street": street, "city": city, "state": state, "postalcode": zipcode, "countrycodes": "us"})
            if hit:
                f["at"] = (float(hit[0]["lon"]), float(hit[0]["lat"]))
                continue
        center = city_center(city)
        if not center:
            continue
        wd = by_cik.get(f["cik"])
        row = next((r for r in bay if (wd and r["qid"] == wd["qid"]) or same_company(r, f["sec_name"], center)), None)
        if row and row["exact_at"] and km(row["exact_at"], center) < 15:
            f["at"], f["located_by"] = row["exact_at"], f"wd:{row['qid']}"
            continue
        office = offices.find(wd["qid"] if wd else None, clean_name(f["sec_name"]), center, 10)
        if office:
            f["at"], f["located_by"] = office["at"], office["ref"]
        else:
            f["at"], f["approx"] = center, True


def same_company(row: dict, name: str, at) -> bool:
    """A Wikidata row and a company named `name` at `at` are the same company: same core name,
    headquartered within 30 km (Wikidata's location is sometimes a previous one nearby)."""
    return len(core(name)) >= 3 and core(row["label"]) == core(name) and km(row["exact_at"] or row["hq_at"], at) < 30


# ----------------------------------------------------------------------------- assembling
def is_tech(f: dict, wd: dict | None) -> bool:
    if f["sic"] in TECH_SIC:
        return True
    if not wd or excluded_kind(wd.get("types", "")) or LIFE_SCIENCES.search(kinds(wd)):
        return False
    return bool(TECH_WORDS.search(kinds(wd)))


def public_hqs(filers: list[dict], bay: list[dict], offices: Offices, by_cik: dict, by_ticker: dict) -> list[dict]:
    companies = []
    for f in filers:
        # Wikidata's entry: by SEC number, else ticker, else name near the same place.
        wd = (
            by_cik.get(f["cik"])
            or by_ticker.get(f["symbol"])
            or next((r for r in bay if same_company(r, f["sec_name"], f["at"])), None)
        )
        f["qid"] = wd["qid"] if wd else None
        if not is_tech(f, wd):
            continue
        office = offices.find(f["qid"], clean_name(f["sec_name"]), f["at"], 1)
        # A second Wikidata entry for the same company often has the website ("PayPal" vs "PayPal Holdings").
        twin = next((r for r in bay if r.get("site") and same_company(r, f["sec_name"], f["at"])), None)
        refs = [f"sec:{f['cik']}"] + ([f"wd:{f['qid']}"] if f["qid"] else []) + ([f["located_by"]] if f["located_by"].startswith("osm") else [])
        companies.append({
            "name": clean_name(wd["label"] if wd and wd.get("label") else f["sec_name"]),
            "qid": f["qid"],
            "domain": domain_of(wd.get("site") if wd else None)
            or domain_of(twin and twin["site"])
            or domain_of(osm_website(office))
            or domain_of(f["website"]),
            "city": f["city"],
            "at": f["at"],
            "kind": "hq",
            "approx": f["approx"],
            "public": True,
            "ticker": f["ticker"],
            "fame": max(
                [int(wd["sitelinks"]) if wd else 0]
                + [int(r["sitelinks"]) for r in [by_ticker.get(f["symbol"])] if r]
                + [int(r["sitelinks"]) for r in bay if same_company(r, f["sec_name"], f["at"])]
            ),
            "float": f["float"],
            "source": "SEC EDGAR" if f["located_by"].startswith("sec") else "Wikidata" if f["located_by"].startswith("wd") else "OpenStreetMap",
            "refs": refs,
        })
    return companies


def private_hqs(bay: list[dict], filers: list[dict], offices: Offices, region) -> tuple[list[dict], dict]:
    """Companies Wikidata has headquartered here that aren't SEC filers: at their OpenStreetMap
    office, Wikidata's own coordinates or street address, else their city's center."""
    sec_qids = {f["qid"] for f in filers if f.get("qid")}
    sec_ciks = {f["cik"] for f in filers}
    streets, candidates = {}, []
    for r in bay:
        types, words = r.get("types", ""), kinds(r)
        if not TECH_WORDS.search(words) or excluded_kind(types) or LIFE_SCIENCES.search(words):
            continue
        if NOT_TYPE_ANY.search(r.get("desc", "")) or GONE.search(r.get("desc", "")) or NOT_TECH.search(words):
            continue  # "venture capital firm", "former American software company"
        if r["qid"] in sec_qids or (r.get("CIK") and int(r["CIK"]) in sec_ciks):
            continue  # an SEC filer (tech or not) covers it
        if any(same_company(r, f["sec_name"], f["at"]) for f in filers):
            continue
        # Services (YouTube, LinkedIn) and acquired public companies count only where OpenStreetMap
        # shows an office of theirs: that leaves out websites and products with no office of their own.
        office_only = not COMPANY_WORDS.search(types) or bool(r.get("CIK") and r.get("parent"))
        office = offices.find(r["qid"], r["label"], r["hq_at"], 8 if r["settlement"] else 1.5)
        owner = r.get("parent") or (r.get("owner") if not r.get("exchange") else None)
        c = {
            "name": clean_name(r["label"]),
            "qid": r["qid"],
            # The owning company, unless that's just its own legal entity ("Crunchyroll, LLC").
            "parent": clean_name(owner) if owner and core(owner) != core(r["label"]) else None,
            "domain": domain_of(r.get("site")) or domain_of(osm_website(office)),
            "city": r["hq"] if r["settlement"] else (office or {}).get("tags", {}).get("addr:city"),
            "at": office["at"] if office else None,
            "kind": "hq",
            "approx": False,
            "source": "OpenStreetMap" if office else None,
            "refs": [f"wd:{r['qid']}"] + ([office["ref"]] if office else []),
            "public": bool(r.get("exchange")),
            "ticker": f"{short_exchange(r['exchange'])}: {r['ticker']}" if r.get("exchange") and r.get("ticker") else short_exchange(r.get("exchange")),
            "fame": int(r["sitelinks"]),
            "float": 0,
            "near": r["hq_at"],
            "settlement": r["settlement"],
            "office_only": office_only,
        }
        if not office and not office_only:
            if r["exact_at"]:
                c["at"], c["source"] = r["exact_at"], "Wikidata"
            elif r.get("qstreet") or r.get("cstreet"):
                streets[r["qid"]] = (clean_street((r.get("qstreet") or r["cstreet"]).split(",")[0]), r["hq"], "CA", "")
        candidates.append(c)
    street_spots = cached(f"wikidata/streets_{digest(streets)}.json", lambda: census_geocode(streets))

    # Wikidata and OpenStreetMap both keep companies long after they close: check each still exists.
    alive = websites_alive({(c["domain"], c["name"]) for c in candidates if c["domain"]})
    with ThreadPoolExecutor(16) as pool:
        live = sorted({c["domain"] for c in candidates if c["domain"] and alive[(c["domain"], c["name"])]})
        parked = dict(zip(live, pool.map(site_parked, live)))
    placed, report = [], defaultdict(list)
    for c in candidates:
        if not c["at"] and c["qid"] in street_spots:
            c["at"], c["source"] = tuple(street_spots[c["qid"]]), "Wikidata"
        if c["at"] and (c["at"] not in region or km(c["at"], c["near"]) > 15):
            c["at"] = None  # an old address somewhere else
        if not c["at"]:
            if c["office_only"] or not c["settlement"] or c["near"] not in region:
                report["no office (a product or acquired brand)" if c["office_only"] else "not in the nine counties"].append(c)
                continue
            c["at"], c["approx"], c["source"] = c["near"], True, "Wikidata"
        listed = bool(c["ticker"])
        if not listed and (not (c["domain"] and alive[(c["domain"], c["name"])]) or parked.get(c["domain"])):
            report["defunct (website gone, parked or now another company's)" if c["domain"] else "no website to check"].append(c)
            continue
        # A brand or acquired company that lives on its owner's website (Aldon -> rocketsoftware.com,
        # Google Voice -> google.com) is part of the owner now, not a company with its own HQ.
        # A website on someone else's domain (Opsware -> www8.hp.com, Epiphany -> infor.com): the
        # company was bought. Allowed only for listed or well-known companies (Carta -> esharesinc.com).
        host = (c["domain"] or "").replace(".", " ").replace("-", " ")
        tokens = [w for w in norm(c["name"]).split() if len(w) >= 3 and w not in GENERIC_WORDS] or norm(c["name"]).split()
        named = any(w in host.replace(" ", "") for w in tokens) or "".join(w[0] for w in norm(c["name"]).split()) in host.split()
        if c["domain"] and not named and not listed and (c["fame"] <= 1 or c["domain"].count(".") > 1):
            report["defunct (website gone, parked or now another company's)"].append(c)
            continue
        owner = set(norm(c["parent"] or "").split()) - GENERIC_WORDS
        own = [w for w in norm(c["name"]).split() if w not in owner and w not in GENERIC_WORDS and len(w) >= 3]
        site = registered(c["domain"] or "")
        if site and any(len(w) >= 3 and w in site for w in owner) and own and not any(w in site for w in own):
            report["absorbed (its website is its owner's)"].append(c)
            continue
        placed.append(c)
    return placed, report


def websites_alive(pairs: set[tuple[str, str]]) -> dict[tuple[str, str], bool]:
    pairs = sorted(pairs)
    with ThreadPoolExecutor(16) as pool:
        return dict(zip(pairs, pool.map(lambda p: site_alive(*p), pairs)))


def dedupe(companies: list[dict]) -> list[dict]:
    """One headquarters per company: the same website or name nearby (anywhere in the region
    for one placed only at its city's center). Exact places beat approximate, then fame."""
    companies = sorted(companies, key=lambda c: (c["approx"], -c["fame"], -c["float"]))
    kept: list[dict] = []
    for c in companies:
        twin = next(
            (
                k
                for k in kept
                if km(c["at"], k["at"]) < (40 if c["approx"] or k["approx"] else 2)
                and ((c["domain"] and c["domain"] == k["domain"]) or core(c["name"]) == core(k["name"]))
            ),
            None,
        )
        if twin:
            twin["domain"] = twin["domain"] or c["domain"]
            twin["refs"] += [r for r in c["refs"] if r not in twin["refs"]]
        else:
            kept.append(c)
    return kept


def office_sites(hqs: list[dict], offices: Offices, region, towns: Towns) -> list[dict]:
    """The Bay Area offices of well-known tech companies, one marker per site (a campus or a
    cluster of buildings), leaving out each company's headquarters campus. A headquarters placed
    only at its city's center moves to the company's site in that city, if OpenStreetMap has one."""
    world = set(wikidata_world())
    office_qids = {q for o in offices.all if o["office_like"] for q in o["qids"]}
    details = wikidata_details(world | office_qids)
    aliases = wikidata_aliases(world | {h["qid"] for h in hqs if h["qid"] and h["fame"] >= OFFICE_MIN_FAME})

    # Who to look for: Bay Area companies that are well known, and tech companies based elsewhere.
    entries: dict[str, dict] = {}
    for h in hqs:
        if h["qid"] and h["fame"] >= OFFICE_MIN_FAME and h["qid"] not in entries:
            entries[h["qid"]] = {**h, "aliases": aliases.get(h["qid"], [])}
    for q in world - set(entries):
        d = details.get(q)
        if not d or d.get("dissolved") or not d.get("label") or excluded_kind(d.get("types", "")):
            continue
        if not BUSINESS_TYPES.search(d.get("types", "")):
            continue  # a field or concept ("information technology"), not a company
        owner = d.get("parent") or (d.get("owner") if not d.get("exchange") else None)
        entries[q] = {
            "name": clean_name(d["label"]),
            "qid": q,
            "aliases": aliases.get(q, []),
            "domain": domain_of(d.get("site")),
            "public": bool(d.get("exchange")),
            "ticker": f"{short_exchange(d['exchange'])}: {d['ticker']}" if d.get("exchange") and d.get("ticker") else short_exchange(d.get("exchange")),
            "parent": clean_name(owner) if owner and core(owner) != core(d["label"]) else None,
            "fame": int(d["sitelinks"]),
            "float": 0,
            "carrier": bool(CARRIER.search(kinds(d))),
        }
    index = CompanyIndex(list(entries.values()), details)

    found: dict[str, list[dict]] = defaultdict(list)
    for o in offices.all:
        if o["office_like"] and o["at"] in region and (c := index.match(o)):
            found[c["qid"]].append(o)

    by_company = defaultdict(list)  # this company's headquarters (by Wikidata id or name)
    for h in hqs:
        by_company[h["qid"] or core(h["name"])].append(h)
        by_company[core(h["name"])].append(h)
    sites = []
    for qid, objs in found.items():
        c = entries[qid]
        own = {id(h): h for h in by_company[qid] + by_company[core(c["name"])]}.values()
        groups = []
        for g in sorted(clusters(objs, SITE_KM), key=len, reverse=True):
            cx = sum(o["at"][0] for o in g) / len(g)
            cy = sum(o["at"][1] for o in g) / len(g)
            spot = min(g, key=lambda o: ("office" not in o["tags"], km(o["at"], (cx, cy))))
            approx_hq = next((h for h in own if h["approx"] and km(h["at"], spot["at"]) < 10), None)
            if approx_hq:  # its headquarters city: that's where the headquarters actually is
                approx_hq.update(at=spot["at"], approx=False, source="OpenStreetMap", refs=approx_hq["refs"] + [spot["ref"]])
                continue
            if any(km(h["at"], spot["at"]) < HQ_CAMPUS_KM for h in own):
                continue
            town = towns.at(spot["at"])
            if town and any(towns.at(h["at"]) == town and km(h["at"], spot["at"]) < 3 for h in own):
                continue
            named = {core(o["tags"].get("name", "")) for o in g} - {""}
            if any(core(h["name"]) in named and km(h["at"], spot["at"]) < 1 for h in hqs):
                continue
            groups.append((g, spot))
        per_city = Counter()
        for g, spot in groups:
            city = towns.at(spot["at"]) or spot["tags"].get("addr:city", "").strip(" ,") or None
            if per_city[city] >= MAX_SITES_PER_CITY or per_city.total() >= MAX_SITES:
                continue
            per_city[city] += 1
            sites.append({
                **{k: c.get(k) for k in ("name", "qid", "domain", "public", "ticker", "parent", "fame")},
                "float": 0,
                "city": city,
                "at": spot["at"],
                "kind": "office",
                "approx": False,
                "source": "OpenStreetMap",
                "refs": [spot["ref"], f"wd:{qid}"],
                "buildings": len(g),
                "evidence": [o["tags"].get("name") or o["tags"].get("operator") or o["tags"].get("brand") for o in g][:4],
            })
    return sites


def add_opening_years(everything: list[dict]) -> None:
    """Set c["opened"] (year), c["opened_basis"], c["opened_src"], c["opened_conf"]: the researched
    year in backend/data/office_opened.json if the office is listed there, else (headquarters only)
    the year the company was founded. Offices with no researched year stay undated."""
    researched = {k: v for k, v in json.loads(OPENED_FILE.read_text()).items() if not k.startswith("_")}
    founded = wikidata_founded({r[3:] for c in everything for r in c["refs"] if r.startswith("wd:")})
    for c in everything:
        hit = next((researched[r] for r in c["refs"] if r in researched), None)
        if hit:
            c.update(opened=hit["year"], opened_basis=hit.get("basis", "opened"), opened_src=hit["source"], opened_conf=hit["confidence"])
        elif c["kind"] == "hq" and (year := next((founded[r[3:]] for r in c["refs"] if r[3:] in founded), None)):
            c.update(opened=year, opened_basis="founded", opened_src=REF_URLS["wd"].format(next(r[3:] for r in c["refs"] if r[3:] in founded)))


def favicon(domain: str | None, default_png: bytes) -> str | None:
    """Save the company's favicon as logos/<domain>.png; None if Google has no real icon for it."""
    if not domain:
        return None
    name = slug(domain)
    # Google sometimes knows the icon only under the www. host (synopsys.com vs www.synopsys.com).
    for host in (domain, f"www.{domain}"):
        try:
            png = cached(
                f"favicons/{slug(host)}.png",
                lambda h=host: fetch(f"https://www.google.com/s2/favicons?domain={urllib.parse.quote(h)}&sz=64"),
                binary=True,
            )
        except urllib.error.HTTPError:
            continue  # Google answers 404 (with its globe icon) when it has no favicon
        if png != default_png and len(png) >= 100:
            (LOGOS / f"{name}.png").write_bytes(png)
            return f"logos/{name}.png"
    return None


def main() -> None:
    counties = json.loads((GEO_OUT / "counties.geojson").read_text())["features"]
    region = PointInPolygons(counties)
    towns = Towns()
    bay = wikidata_bay()
    offices = Offices()

    print("Public companies (SEC EDGAR)")
    filers = sec_filers()
    by_cik = wikidata_by_cik({f["cik"]: f["sec_name"] for f in filers})
    locate_filers(filers, bay, offices, by_cik)
    filers = [f for f in filers if f["at"] and f["at"] in region]
    by_ticker = wikidata_by_ticker({f["symbol"]: f["sec_name"] for f in filers if f["symbol"]})
    print(f"  {len(filers)} of them headquartered in the nine counties")
    public = public_hqs(filers, bay, offices, by_cik, by_ticker)
    namesakes = wikidata_namesake_fame({c["qid"] for c in public if c["qid"]})
    for c in public:
        c["fame"] = max(c["fame"], namesakes.get(c["qid"], 0))
    print(f"  {len(public)} are tech companies ({sum(c['approx'] for c in public)} at their city's center)")

    print("Private companies (Wikidata, located with OpenStreetMap)")
    private, report = private_hqs(bay, filers, offices, region)
    print(f"  {len(private)} placed ({sum(c['approx'] for c in private)} at their city's center)")
    for why, cs in report.items():
        print(f"  left out, {why}: {len(cs)}, best known: " + ", ".join(c["name"] for c in sorted(cs, key=lambda c: -c["fame"])[:15]))

    hqs = dedupe(public + private)
    for h in hqs:  # the city or town each one is in, by the map's own outlines
        h["city"] = towns.at(h["at"]) or h["city"]
    print("Offices (OpenStreetMap)")
    sites = office_sites(hqs, offices, region, towns)
    (CACHE / "offices_review.txt").write_text(
        "\n".join(f"{s['name']:32} {s['city'] or '?':22} {s['refs'][0]:24} {s['evidence']}" for s in sites)
    )
    print(f"  {len(sites)} offices of {len({s['qid'] for s in sites})} companies; "
          f"{sum(h['approx'] for h in hqs)} headquarters still at their city's center")

    # Only companies people know: enough Wikipedia coverage, or a big listed company.
    known = lambda c: c["float"] >= MIN_FLOAT or (
        c["fame"] >= MIN_FAME["approx" if c["approx"] else c["kind"]] and not (c["approx"] and c.get("parent"))
    )  # a subsidiary with no address of its own (a game studio inside a publisher) isn't shown
    print(f"  keeping the well known: {sum(map(known, hqs))} of {len(hqs)} headquarters, {sum(map(known, sites))} of {len(sites)} offices")
    hqs, sites = [c for c in hqs if known(c)], [c for c in sites if known(c)]
    add_opening_years(hqs + sites)
    undated = [c for c in hqs + sites if "opened" not in c]
    OPENED_TODO.write_text(
        "# Companies on the map with no opening year yet: hidden until they have one.\n"
        "# Add each to office_opened.json as  \"<ref>\": {\"company\": ..., \"year\": ..., \"confidence\": ..., \"source\": url, \"note\": ...}\n"
        "# then run build_companies.py again.\n\n"
        + "\n".join(
            f"{c['kind']:6} {c['name']:32} {c.get('city') or '?':22} {next((r for r in c['refs'] if r.startswith('osm:')), c['refs'][0])}"
            for c in sorted(undated, key=lambda c: (c["kind"], c["name"]))
        )
        + "\n"
    )
    print(f"  {len(undated)} of {len(hqs + sites)} have no opening year yet (see {OPENED_TODO.relative_to(ROOT)})")
    everything = sorted(hqs + sites, key=lambda c: (-c["fame"] * WEIGHT["approx" if c["approx"] else c["kind"]], -c["float"]))

    print("Icons")
    try:  # what Google sends for a site with no icon, to recognise it below
        default_png = cached("favicons/_default.png", lambda: fetch("https://www.google.com/s2/favicons?domain=nonexistent.invalid&sz=64"), binary=True)
    except urllib.error.HTTPError as err:
        default_png = err.read()
    LOGOS.mkdir(parents=True, exist_ok=True)
    for old in LOGOS.glob("*.png"):
        old.unlink()
    domains = sorted({c["domain"] for c in everything if c["domain"]})
    with ThreadPoolExecutor(8) as pool:
        icons = dict(zip(domains, pool.map(lambda d: favicon(d, default_png), domains)))

    feats = []
    for rank, c in enumerate(everything):
        props = {"name": c["name"], "rank": rank, "kind": c["kind"], "public": c["public"], "source": c["source"]}
        if c["approx"]:
            props["approx"] = True
        for key in ("city", "ticker", "parent", "domain"):
            if c.get(key):
                props[key] = c[key]
        if icon := icons.get(c["domain"]):
            props["icon"] = icon
        if "opened" in c:
            props.update(opened=c["opened"], opened_basis=c["opened_basis"], opened_src=c["opened_src"])
            if "opened_conf" in c:
                props["opened_conf"] = c["opened_conf"]
        props["refs"] = c["refs"]
        feats.append({
            "type": "Feature",
            "properties": props,
            "geometry": {"type": "Point", "coordinates": [round(c["at"][0], 5), round(c["at"][1], 5)]},
        })
    path = GEO_OUT / "companies.geojson"
    path.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")))
    n_hq = sum(f["properties"]["kind"] == "hq" for f in feats)
    print(f"  wrote {path.relative_to(ROOT)}: {n_hq} headquarters ({sum(f['properties'].get('approx', False) for f in feats)} approximate) "
          f"and {len(feats) - n_hq} offices; {sum('icon' in f['properties'] for f in feats)} with icons")


if __name__ == "__main__":
    main()
