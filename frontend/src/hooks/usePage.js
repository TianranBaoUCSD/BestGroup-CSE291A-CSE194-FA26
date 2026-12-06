import { useEffect, useState } from 'react';

// Hash routes, so a reload or a shared link works on GitHub Pages without server rewrites.
export const PAGE_HASH = { explorer: '#/', resources: '#/resources' };

const readPage = () => (window.location.hash === PAGE_HASH.resources ? 'resources' : 'explorer');

/** The page the URL's hash names: 'explorer' (the map) or 'resources'. */
export function usePage() {
  const [page, setPage] = useState(readPage);
  useEffect(() => {
    const onHashChange = () => setPage(readPage());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  return page;
}
