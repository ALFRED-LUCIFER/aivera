// Mirrors the ranking's selection to the URL without a server round trip, as the Jobs list keeps its filter
// (filterUrl.ts), so a reload or a shared link restores it. The ids are opaque application ids (AGENTS.md 1.2).
export function replaceSelectedInUrl(ids: string[]) {
  const url = new URL(window.location.href);
  if (ids.length === 0) url.searchParams.delete('selected');
  else url.searchParams.set('selected', ids.join(','));
  window.history.replaceState(null, '', url);
}

// My desk's "Invite all N" link (AIV-P1-266) is read once, then dropped, so a reload does not reopen the preview.
export function dropInviteFromUrl() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('invite')) return;
  url.searchParams.delete('invite');
  window.history.replaceState(null, '', url);
}
