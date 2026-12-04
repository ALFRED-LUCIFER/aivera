import { useEffect, useSyncExternalStore } from 'react';

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
};

/**
 * Moves to the element the address's #fragment names once the profile has rendered: it streams in behind its loading
 * state, after the browser's own fragment scroll, so a link to a competency's card (AIV-P1-105) would land at the top.
 * Focus moves with it, so the next Tab continues from there. Anchor ids are opaque ids: the fragment is not decoded.
 * Returns the fragment, and follows it as it changes, so "Competency by competency" opens the collapsed competency a
 * link names before this scrolls to it (AIV-P1-257); it is read from the address only, never stored.
 */
export function useHashTarget(): string {
  const id = useSyncExternalStore(
    subscribe,
    () => window.location.hash.slice(1),
    () => '',
  );
  useEffect(() => {
    const target = id ? document.getElementById(id) : null;
    target?.scrollIntoView();
    target?.focus({ preventScroll: true });
  }, [id]);
  return id;
}

/**
 * Drops the #fragment from the address and nothing else (the path and query stay; nothing is stored), then says so, as
 * `replaceState` fires no event. Called when the competency a link opened is closed by hand, so following the same
 * link again changes the address and opens it again (AIV-P1-257).
 */
export function clearHashTarget() {
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}
