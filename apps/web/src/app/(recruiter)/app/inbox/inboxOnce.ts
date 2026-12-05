import { cache } from 'react';
import { loadInbox } from '@/features/inbox/services/loadInbox.ts';

// The sidebar's count (the /app layout), read once per request. The Inbox page reads the Inbox again with the CV statuses
// for "CV needs a look" (AIV-P1-267): a second read on that page only, so every other page skips the CV statuses.
// See the shortcut in loadInbox.ts.
export const inboxOnce = cache(() => loadInbox());
