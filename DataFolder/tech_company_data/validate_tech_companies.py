import csv
from pathlib import Path
from urllib.parse import urlparse

CODES = dict(zip(['Alameda','Contra Costa','Marin','Napa','San Francisco','San Mateo','Santa Clara','Solano','Sonoma'], ['06001','06013','06041','06055','06075','06081','06085','06095','06097']))
rows = list(csv.DictReader(Path(__file__).with_name('tech_companies.csv').open()))
seen = set()
for i, r in enumerate(rows, 2):
    key = (r['company_name'].casefold(), r['city'].casefold(), r['address'].casefold())
    assert all(key) and key not in seen, (i, 'missing or duplicate location')
    seen.add(key)
    assert CODES.get(r['county']) == r['geoid'], (i, 'county mismatch')
    assert r['opening_year'].strip(), (i, 'missing opening year')
    for field in ('opening_year','closing_year','observed_year'):
        assert not r[field] or 1800 <= int(r[field]) <= 2025, (i, field)
    assert not (r['opening_year'] and r['closing_year']) or int(r['opening_year']) <= int(r['closing_year']), i
    assert not (r['opening_year'] and r['observed_year']) or int(r['opening_year']) <= int(r['observed_year']), i
    assert bool(r['latitude']) == bool(r['longitude']), i
    if r['latitude']:
        assert 36 <= float(r['latitude']) <= 39 and -124 <= float(r['longitude']) <= -121, i
    assert urlparse(r['source_url']).scheme in ('https','http'), i
print(f'Passed structural checks: {len(rows)} rows; {sum(not r["opening_year"] for r in rows)} missing opening years; {sum(not r["latitude"] for r in rows)} missing coordinates.')
