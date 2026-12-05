'use server';

import { endOwnSession } from '@/server/auth';
import { publicEntry } from '@/server/publicEntry';

/** Ends only the caller's own session and lands on the sign-in page (endOwnSession). */
export const signOut = publicEntry("ends only the caller's own session", async (): Promise<void> => {
  await endOwnSession('/sign-in');
});
