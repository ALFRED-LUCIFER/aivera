import { cache } from 'react';
import { loadInbox } from '@/features/inbox/services/loadInbox.ts';

// One Inbox read per request for the sidebar's count (the /app layout); the Inbox page reads its own with the CV statuses
// for "CV needs a look" (AIV-P1-267), which the count does not need on every page.
export const inboxOnce = cache(() => loadInbox());
