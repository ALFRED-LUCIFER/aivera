import type { View } from '../domain/inbox.ts';

// Keeps the view in the URL without a server round trip, as the Candidates page keeps its job tab.
export function replaceViewInUrl(view: View) {
  const url = new URL(window.location.href);
  if (view === 'everyone') url.searchParams.delete('view');
  else url.searchParams.set('view', view);
  window.history.replaceState(null, '', url);
}
