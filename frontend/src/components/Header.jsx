import { PAGE_HASH } from '../hooks/usePage.js';
import ThemeMenu from './ThemeMenu.jsx';

const ICON = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
};

export default function Header({ page, theme, onThemeChange }) {
  const onResources = page === 'resources';
  return (
    <header className="header">
      <div className="header__titles">
        <p className="eyebrow">BAYview - Made with ❤️ by Ben, Amir, and Yuting - Explore Bay Area statistics as tech companies move in</p>
        <h1 className="header__title">Bay Area Housing &amp; Demographics Explorer</h1>
      </div>
      {!onResources && (
        <p className="header__intro">
          Choose a dataset and a year, then click a county to zoom in and see how it has changed.
        </p>
      )}
      <nav className="header__actions" aria-label="Site">
        {onResources ? (
          <a className="nav-btn" href={PAGE_HASH.explorer}>
            <svg {...ICON}>
              <path d="M19 12H5M11 6l-6 6 6 6" />
            </svg>
            Back to map
          </a>
        ) : (
          <a className="nav-btn" href={PAGE_HASH.resources}>
            <svg {...ICON}>
              <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z" />
              <path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z" />
            </svg>
            Resources
          </a>
        )}
        <ThemeMenu theme={theme} onChange={onThemeChange} />
      </nav>
    </header>
  );
}
