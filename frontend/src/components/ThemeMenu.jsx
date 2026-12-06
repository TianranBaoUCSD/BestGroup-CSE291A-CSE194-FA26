import { useEffect, useRef, useState } from 'react';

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

const THEMES = [
  {
    key: 'light',
    label: 'Light',
    icon: (
      <svg {...ICON}>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
    ),
  },
  {
    key: 'dark',
    label: 'Dark',
    icon: (
      <svg {...ICON}>
        <path d="M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a6.8 6.8 0 0 0 10.7 10.7z" />
      </svg>
    ),
  },
  {
    key: 'contrast',
    label: 'High contrast',
    icon: (
      <svg {...ICON}>
        <path d="M6 7h12a3 3 0 0 1 3 3v2.5a3.5 3.5 0 0 1-3.5 3.5h-2.3a1.5 1.5 0 0 1-1.2-.6l-.8-1a1.5 1.5 0 0 0-2.4 0l-.8 1a1.5 1.5 0 0 1-1.2.6H6.5A3.5 3.5 0 0 1 3 12.5V10a3 3 0 0 1 3-3z" />
        <path d="M3 11H1M21 11h2" />
      </svg>
    ),
  },
];

/**
 * Light / dark / high-contrast picker. For now it only records the choice (shown on the button and
 * checked in the menu); no theme is applied to the page yet.
 */
export default function ThemeMenu() {
  const [theme, setTheme] = useState('light');
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const itemRefs = useRef([]);

  const current = THEMES.find((t) => t.key === theme);

  // While open: the checked option has focus, and a press anywhere outside closes the menu.
  useEffect(() => {
    if (!open) return undefined;
    itemRefs.current[THEMES.findIndex((t) => t.key === theme)]?.focus();
    const onPointerDown = (e) => {
      if (!rootRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, theme]);

  const closeAndRefocus = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const onTriggerKeyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
    }
  };

  const onMenuKeyDown = (e) => {
    const items = itemRefs.current;
    const i = items.indexOf(document.activeElement);
    const next = { ArrowDown: i + 1, ArrowUp: (i < 0 ? items.length : i) - 1, Home: 0, End: items.length - 1 }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeAndRefocus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div className="theme-menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="theme-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'theme-menu-list' : undefined}
        aria-label={`Color theme: ${current.label}`}
        title="Color theme"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onTriggerKeyDown}
      >
        {current.icon}
        <svg className="theme-menu__chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <ul id="theme-menu-list" className="theme-menu__list" role="menu" aria-label="Color theme" onKeyDown={onMenuKeyDown}>
          {THEMES.map((t, i) => (
            <li key={t.key} role="none">
              <button
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                type="button"
                className="theme-menu__item"
                role="menuitemradio"
                aria-checked={t.key === theme}
                tabIndex={-1}
                onClick={() => {
                  setTheme(t.key);
                  closeAndRefocus();
                }}
              >
                {t.icon}
                <span>{t.label}</span>
                {t.key === theme && (
                  <svg className="theme-menu__check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m5 12.5 4.5 4.5L19 7.5" />
                  </svg>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
