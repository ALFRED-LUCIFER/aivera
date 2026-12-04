import { cache } from 'react';
import { loadInbox } from '@/features/inbox/services/loadInbox.ts';

// One Inbox read per request: the sidebar's count (the /app layout) and the Inbox page share it.
export const inboxOnce = cache(loadInbox);
