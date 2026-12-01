import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { PAGE_SIZE, parseView, rowsInView, type InboxData, type View } from '../domain/inbox.ts';
import { replaceViewInUrl } from '../services/viewUrl.ts';

/** The Inbox: the view from the URL, its rows, and how many "Show more" has revealed (back to 25 on a new view). */
export function useInboxController(data: InboxData) {
  const initial = parseView(useSearchParams().get('view'));
  const [view, setView] = useState<View>(initial);
  const [shown, setShown] = useState(PAGE_SIZE);
  const rows = rowsInView(data, view);
  return {
    status: 'ready' as const,
    data,
    view,
    rows: rows.slice(0, shown),
    total: rows.length,
    onViewChange(next: string) {
      const parsed = parseView(next);
      setView(parsed);
      setShown(PAGE_SIZE);
      replaceViewInUrl(parsed);
    },
    onShowMore: () => setShown((n) => n + PAGE_SIZE),
  };
}
