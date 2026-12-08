import { useCallback, useState } from 'react';

export const THEMES = ['light', 'dark', 'contrast'];
const STORAGE_KEY = 'bayview-theme'; // also read by the inline script in index.html

const appliedTheme = () => {
  const t = document.documentElement.dataset.theme;
  return THEMES.includes(t) ? t : 'light';
};

/**
 * The color theme, set as <html data-theme="..."> (styles.css holds each theme's colors) and
 * remembered between visits. index.html applies the saved one before the first paint.
 */
export function useTheme() {
  const [theme, setThemeState] = useState(appliedTheme);
  const setTheme = useCallback((next) => {
    // Applied before React re-renders, so the map reads the new theme's colors from the stylesheet.
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage blocked (e.g. private mode): the choice just isn't remembered.
    }
    setThemeState(next);
  }, []);
  return [theme, setTheme];
}
