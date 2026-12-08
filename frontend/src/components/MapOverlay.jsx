import { useState } from 'react';

/** Google-Maps-style floating controls drawn on top of the map. */
export default function MapOverlay({
  countyOptions,
  onSearchPick,
  countyName,
  onGoBayArea,
  onRecenter,
  legend,
}) {
  const [query, setQuery] = useState('');
  const [notFound, setNotFound] = useState(false);

  const submit = (e) => {
    e.preventDefault();
    const q = query.trim().toLowerCase().replace(/\s+county$/, '');
    if (!q) return;
    const hit =
      countyOptions.find((o) => o.name.toLowerCase() === q) ??
      countyOptions.find((o) => o.name.toLowerCase().includes(q));
    setNotFound(!hit);
    if (hit) {
      onSearchPick(hit.geoid);
      setQuery(`${hit.name} County`);
    }
  };

  return (
    <>
      <div className="overlay overlay--top-left">
        <form className="search map-panel" role="search" onSubmit={submit}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--map-icon-soft)" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4.5 4.5" />
          </svg>
          <label htmlFor="map-search" className="sr-only">
            Search a county
          </label>
          <input
            id="map-search"
            type="search"
            list="map-search-options"
            placeholder="Search a county"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setNotFound(false);
            }}
          />
          <datalist id="map-search-options">
            {countyOptions.map((o) => (
              <option key={o.geoid} value={`${o.name} County`} />
            ))}
          </datalist>
        </form>
        {notFound && <p className="search__miss map-panel">No county matches “{query}”.</p>}

        {countyName && (
          <button
            type="button"
            className="chip map-panel chip--reset"
            onClick={() => {
              setQuery('');
              setNotFound(false);
              onGoBayArea();
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 12H5M11 6l-6 6 6 6" />
            </svg>
            Return to Universal View
          </button>
        )}
      </div>

      <div className="overlay overlay--recenter">
        <button type="button" className="icon-btn map-panel" onClick={onRecenter} aria-label="Recenter map">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--map-icon)" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="6" />
            <circle cx="12" cy="12" r="1.5" fill="var(--map-icon)" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
          </svg>
        </button>
      </div>

      <div className="overlay overlay--bottom-left">{legend}</div>
    </>
  );
}
