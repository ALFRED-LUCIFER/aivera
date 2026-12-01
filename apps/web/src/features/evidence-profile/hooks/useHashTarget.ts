import { useEffect } from 'react';

/**
 * Scrolls to the element the address's #fragment names once the profile has rendered: it streams in behind its loading
 * state, after the browser's own fragment scroll, so a link to a competency's card (AIV-P1-105) would land at the top.
 */
export function useHashTarget() {
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);
}
