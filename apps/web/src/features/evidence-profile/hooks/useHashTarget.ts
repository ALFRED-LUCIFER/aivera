import { useEffect } from 'react';

/**
 * Moves to the element the address's #fragment names once the profile has rendered: it streams in behind its loading
 * state, after the browser's own fragment scroll, so a link to a competency's card (AIV-P1-105) would land at the top.
 * Focus moves with it, so the next Tab continues from there. Anchor ids are opaque ids: the fragment is not decoded.
 */
export function useHashTarget() {
  useEffect(() => {
    const id = window.location.hash.slice(1);
    const target = id ? document.getElementById(id) : null;
    target?.scrollIntoView();
    target?.focus({ preventScroll: true });
  }, []);
}
