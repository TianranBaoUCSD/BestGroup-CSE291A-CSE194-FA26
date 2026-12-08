# Bay View: Bay Area Housing & Demographics Explorer (CSE 194)

Dashboard to explore how housing prices and demographics changed across the nine Bay Area counties from 2000 to 2025 alongside the founding of headquarters and offices of major technology copanies.

```
cse194/
├── frontend/   React (Vite) + SVG map (d3-geo), year slider, Housing/Demographics switch
└── backend/    FastAPI + PostgreSQL service that serves metrics by county and year
```

## AI Use Disclosure: 
AI was used heavily in the development and deployment of this dashboard. AI was also used in the development of our documentation and README, but only for polishing our wording. 

## How to Setup and Run the Dashboard:
### Dependencies and Requirements: 
- Python 3.10+ (https://www.python.org/downloads/)
- Docker Desktop (https://www.docker.com/products/docker-desktop/)
- (If on Windows) Updated version of Windows Subsystem for Linux (WSL) to run Docker (https://learn.microsoft.com/en-us/windows/wsl/install)
- NodeJS and npm (https://nodejs.org/en/download)
- Ensure that Docker Desktop is installed and running before continuing past this point. 

### 1. Database and Backend Setup

#### Linux:
The following code block is for setups on Linux. If you are using Windows/PowerShell, please skip to the next code block. 
```bash
# The following commands will work on Linux, but not on Windows 
cp .env.example .env                 # the backend and Alembic reads DATABASE_URL from here, you can also point DATABASE_URL at any PostgreSQL
docker compose up -d db              # download and activate docker instance for the dashboard

cd backend
python3 -m venv .venv && source .venv/bin/activate #set up a virtual environment (this will only have to be done once on initial setup) and activate it 
pip install -r requirements-dev.txt  # download required dashboard packages to our virtual environment

#Note: the following three commands will take a decent amount of time to run - altogether somewhere around 10-15 minutes
alembic upgrade head                 # create the tables
python scripts/load_data.py          # load /data into them
python scripts/export_api.py         # write the snapshot into frontend/public/data/api
```
#### Windows:
The following code block is for setups on Windows. If you are using Linux, please run the previous code block instead of the following code block. 
```bash
# The following commands will work on Windows, but not on Linux
cp .env.example .env                 # the backend and Alembic reads DATABASE_URL from here, you can also point DATABASE_URL at any PostgreSQL
docker compose up -d db              # activate docker instance for the dashboard

cd backend
python -m venv .venv                 # set up a virtual environment (this will only have to be done once on initial setup)
.venv\Scripts\Activate.ps1           # activate the virtual environment

#if you get an error that blocks execution of the above line (... \.venv\Scripts\Activate.ps1 cannot be loaded because running scripts is disabled on this system.), run the following code and re-run the previous step (.venv\Scripts\Activate.ps1) 
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
#at this point, your terminal prompt should look something like (.venv) PS C:\\directory\\to\\this\\repo>

pip install -r requirements-dev.txt  # download required dashboard packages to our virtual environment
#Note: the following three commands will take a decent amount of time to run - altogether somewhere around 10-15 minutes
alembic upgrade head                 # create the tables
python scripts/load_data.py          # load /data into them
python scripts/export_api.py         # write the snapshot into frontend/public/data/api
```

**OPTIONAL: Only run the next two lines if you are updating data and recompiling!** The map's geometry is already in `frontend/public/data`. To rebuild it after updating information (needs internet; run from the project root):

```bash
python backend/scripts/build_data.py --skip-data   # county, road and city outlines (U.S. Census Bureau)
python backend/scripts/build_companies.py          # tech company HQs, offices + logos (SEC EDGAR, Wikidata, OpenStreetMap)
```

**2. Frontend** (Node 18+), **in a second terminal**.
Next, activate the frontend and start hosing it:
```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

## Web-Deployed Dashboard:
A web-deployed version of this dashboard can be found at https://bay-view.github.io/.

## Resource List/Bibliography:
### Data Sources:
1. US Census: American Community Survey https://www.census.gov/programs-surveys/acs.html
2. US Decennial Census https://www.census.gov/programs-surveys/decennial-census.html 
3. NHGIS Data Finder (source for ACS 1 2010-2019 & 2021 - 2024, ACS 5 2005-2009, 2010-2014, 2015-2019, 2020-2024, Census data for 2000 and 2020) https://data2.nhgis.org/main
4. Census Bureau Tables (source for ACS 1 2025 data) https://data.census.gov/table/
5. Zillow Research (Zillow home value index, Zillow Observed Rent Index) https://www.zillow.com/research/data/
6. Federal Housing and Finance Agency (house prices) https://www.fhfa.gov/data/hpi/datasets
7. SEC EDGAR (Finding tech company HQs through their filings) data.sec.gov
8. Wikipedia (https://www.wikipedia.org/) and Wikidata (https://www.wikidata.org/) for information about tech company founding and headquarters information
9. OpenStreetMap (locations of company HQs/offices) https://www.openstreetmap.org/
10. Google Maps Street View (to get a rough estimate of office openings without much documentation) https://www.google.com/streetview/

Additional sources used to determine tech company HQs/offices establishment years include local newspapers, company press releases, and local business listing websites (like Yellowpages). These sources can be found in the repo under backend/data/office_opened.json.

### Dashboard Tools: 
11. PostgreSQL (backend dataset setup + documentation) https://www.postgresql.org/ 
12. React (frontend UI setup software) https://react.dev 
13. Docker (sandboxing and backend setup) https://www.docker.com/
14. D3-geo (map visualization) https://d3js.org/d3-geo 

## Maintenence Note:
Last updated: 12/7/2026 

As of our most recent update, this dashboard will likely not be updated after the end of 2026.

Questions, concerns, comments? Please contact us at tibao@ucsd.edu.

## Limitations Note:

### Demographic Data Gaps/Limitations:

Due to gaps in the coverage of the 1 year American Community Survey (ACS), the demographic information displayed on the dashboard is currently a mix of ACS 1 year data, ACS 5 year data, and decennial Census data. The data makeup is listed below:
2000 (one datapoint): Census 2000
2005 - 2009 (one datapoint): ACS 5 year for 2005-2009
2010 - 2019 (ten datapoints):  ACS 1 year for 2010 - 2019
2020 (one datapoint): Census 2020
2021 - 2025 (five datapoints): ACS 1 year for 2021- 2019

### Tech Company Office Opening Year Data Limitations:
Due to there not being an existing dataset on the opening years of tech company datasets. We had to collect our own information. We have varying levels of certainty on opening years of smaller offices, sometimes relying on business listing websites like Yellowpages or Google Street View to look for placards that indicate companies moving in/out. A full list of sources and confidence levels can be found in the repo under backend/data/office_opened.json.

### Housing Price Metrics Limitations:
Zillow’s rent information only starts in 2015, and there are a few missing months for Napa County and San Francisco County. Zillow’s ZHVI index is more reflective of a typical home value as opposed to a true median price of houses in the county.

## Dedicated Contact Person:
Our dedicated contact person is Ben Bao, and he can be reached at tibao@ucsd.edu

# Additional Information:
Each company point keeps the records it came from in `properties.refs` (`sec:<CIK>`, `wd:<Q-id>`,
`osm:<type>/<id>`). Each company shows on the map from the year it opened: a headquarters from its
founding year (Wikidata), an office from the researched year in `backend/data/office_opened.json`
(with source and confidence). Offices with no year yet are hidden; `backend/data/office_opened_todo.txt`
lists them. A headquarters with no public street address sits at its city's center
(`approx: true`, drawn with a dashed ring).

The frontend reads static JSON from `frontend/public/data/api/`; it does not require a running API or database. Run the exporter after loading data and commit the generated files before building and deploying the site. See `backend/EXPORT.md` for details.

The map shows the nine counties, shaded by the metric picked in the legend
(red for Housing, brown for Demographics). Click a county to zoom in and see its
figures in the side panel.

The year slider only offers years the database has for the metric coloring the map
(worked out from the exported metrics at startup). Years with no data are skipped (a `//` mark
shows where), switching to a metric without the current year jumps to its earliest
year, and metrics with no data at all are hidden.

**Choosing metrics:** the list lives in `frontend/src/constants.js` (`DATASETS`).
A metric can also be a percent of another, e.g. a race group as a share of the
population; its color range is computed in the browser from every year:

```js
{ key: 'asian_pct', label: 'Asian alone', format: 'pct',
  share: { count: 'asian_population', total: 'population' } }
```

## Database (PostgreSQL)

The schema is defined with SQLAlchemy in `backend/app/db/models.py` and created by
Alembic migrations in `backend/migrations/`.

| Table | Holds |
| --- | --- |
| `regions` | each county (5-digit GEOID) and county subdivision (10-digit GEOID), with its parent county |
| `demographics` | population by race, one row per region and year |
| `housing_prices` | annual county values: Zillow ZHVI and ZORI, FHFA house price index |
| `housing_prices_monthly` | monthly county Zillow ZHVI and ZORI |

Subdivision rows are stored in `regions` and `demographics`, but the API doesn't serve them for now.

**Loading data:** `python scripts/load_data.py` replaces everything in these tables
from `data/BestGroup-CSE291A-CSE194-FA26`. It runs in one transaction and checks row
counts, race totals and known values, so a failed check changes nothing. Add
`--dry-run` to validate without saving. Demographics are read from `demographic_raw/`
because `demographic_processed/` has known errors, listed at the top of the script.

| Demographic source | Level | Stored year |
| --- | --- | --- |
| Census 2000 | subdivision, summed to county | 2000 |
| ACS 5-year 2005–2009 | subdivision, summed to county | 2009 |
| ACS 1-year | county | 2010–2019, 2021–2025 |
| ACS 5-year 2010–2014, 2015–2019, 2020–2024 | subdivision | 2014, 2019, 2024 |
| Census 2020 | subdivision, summed to county | 2020 |

**Starting over:** `docker compose down -v` deletes the local database. Then run
`docker compose up -d db`, `alembic upgrade head` and the loader again.

**Run the whole stack in Docker:** `docker compose up -d --build` (the API container
applies migrations on start). Load the data from your machine, because `/data` isn't
in the image.

**Managed Postgres in production:** set `DATABASE_URL` to the provider's connection
string (`postgresql+psycopg://…?sslmode=require`) and run `alembic upgrade head` once per deploy.

**Changing the schema:** edit `models.py`, then
`alembic revision --autogenerate -m "describe change"` and review the file it writes.

## API

All endpoints return county-level data only.

| Endpoint | What it returns |
| --- | --- |
| `GET /api/health` | status + which years have data |
| `GET /api/metadata` | datasets, metrics, year range |
| `GET /api/metrics?dataset=housing&year=2015` | every county's values for that dataset, from the latest year with data at or before the requested one, plus a color-scale domain per metric |
| `GET /api/series?geoid=06001&metric=median_home_value` | one county over time (404 for anything but a county GEOID) |

**What the metrics mean**

* `median_home_value` is Zillow's ZHVI, a typical home value rather than a true median price. An annual figure is the mean of the months available.
* `median_gross_rent` is Zillow's ZORI, a typical market rent rather than Census gross rent. It starts in 2015.
* `owner_occupied_pct`, `vacancy_rate_pct`, `median_household_income`, `median_age` and `bachelors_pct` have no source in `/data` yet, so they return no values.

**Tests** need a throwaway PostgreSQL database, because their tables are dropped and recreated:

```bash
cd backend
TEST_DATABASE_URL=postgresql+psycopg://bayarea:change-me@localhost:5432/bayarea_test pytest
```

Without `TEST_DATABASE_URL` the tests are skipped.

## Map heatmap

* **Housing** is shaded red (light → dark red = low → high).
* **Demographics** is shaded in cappuccino browns.
* Pick which metric drives the colors from the legend in the map's lower-left corner.
* The color scale is fixed across all years, so playing the timeline shows real change.
