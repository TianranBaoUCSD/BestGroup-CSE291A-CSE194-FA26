const SOURCES = [
  {
    name: 'American Community Survey',
    category: 'Demographics',
    description: 'U.S. Census Bureau survey data used for county demographics.',
    href: 'https://www.census.gov/programs-surveys/acs.html',
    label: 'census.gov',
  },
  {
    name: 'U.S. Decennial Census',
    category: 'Demographics',
    description: 'Census data for 2000 and 2020.',
    href: 'https://www.census.gov/programs-surveys/decennial-census.html',
    label: 'census.gov',
  },
  {
    name: 'NHGIS Data Finder',
    category: 'Demographics',
    description:
      'Source for ACS 1-year data (2010–2019 and 2021–2024), ACS 5-year data (2005–2009, 2010–2014, 2015–2019, and 2020–2024), and Census data for 2000 and 2020.',
    href: 'https://data2.nhgis.org/main',
    label: 'data2.nhgis.org',
  },
  {
    name: 'Census Bureau Tables',
    category: 'Demographics',
    description: 'Source for 2025 ACS 1-year data.',
    href: 'https://data.census.gov/table/',
    label: 'data.census.gov',
  },
  {
    name: 'Zillow Research Data',
    category: 'Housing',
    description: 'Zillow Home Value Index (ZHVI) and Zillow Observed Rent Index (ZORI).',
    href: 'https://www.zillow.com/research/data/',
    label: 'zillow.com/research/data',
  },
  {
    name: 'Federal Housing Finance Agency',
    category: 'Housing',
    description: 'House price index datasets.',
    href: 'https://www.fhfa.gov/data/hpi/datasets',
    label: 'fhfa.gov',
  },
  {
    name: 'SEC EDGAR',
    category: 'Company locations',
    description: 'Company filings used to research technology company headquarters.',
    href: 'https://data.sec.gov/',
    label: 'data.sec.gov',
  },
  {
    name: 'Wikipedia and Wikidata',
    category: 'Company locations',
    description: 'Technology company founding and headquarters information.',
    href: 'https://www.wikipedia.org/',
    label: 'wikipedia.org',
    relatedHref: 'https://www.wikidata.org/',
    relatedLabel: 'wikidata.org',
  },
  {
    name: 'OpenStreetMap',
    category: 'Company locations',
    description: 'Locations of company headquarters and offices.',
    href: 'https://www.openstreetmap.org/',
    label: 'openstreetmap.org',
  },
  {
    name: 'Google Maps Street View',
    category: 'Company locations',
    description: 'Street View imagery used for rough estimates of office opening dates.',
    href: 'https://www.google.com/streetview/',
    label: 'google.com/streetview',
  },
];

export default function ResourcesPage() {
  return (
    <main className="resources">
      <header className="resources__intro">
        <p className="eyebrow">DATA &amp; METHODOLOGY</p>
        <h2 className="resources__title">Data sources</h2>
        <p>
          The sources below inform the housing, demographic, and technology-company information shown on
          the map.
        </p>
      </header>

      <section className="resources__grid" aria-label="Data sources">
        {SOURCES.map((source, index) => (
          <article className="card resources__card" key={source.name}>
            <div className="resources__card-top">
              <span className="resources__number">{String(index + 1).padStart(2, '0')}</span>
              <span className="resources__category">{source.category}</span>
            </div>
            <h3>{source.name}</h3>
            <p>{source.description}</p>
            <div className="resources__links">
              <a href={source.href} target="_blank" rel="noopener noreferrer">
                {source.label}
                <span aria-hidden="true"> ↗</span>
              </a>
              {source.relatedHref && (
                <a href={source.relatedHref} target="_blank" rel="noopener noreferrer">
                  {source.relatedLabel}
                  <span aria-hidden="true"> ↗</span>
                </a>
              )}
            </div>
          </article>
        ))}
      </section>

      <aside className="resources__note">
        <h3>Additional research</h3>
        <p>
          Office opening dates also draw on local newspapers, company press releases, and local business
          listings such as Yellowpages. These references are collected in{' '}
          <code>backend/data/office_opened.json</code>.
        </p>
      </aside>
    </main>
  );
}
