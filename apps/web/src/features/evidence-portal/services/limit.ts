import { headers } from 'next/headers';
import { windowLimiter } from '@/server/rateLimit';

// The portal is public, so each address gets a budget: 60 page views, saves and upload steps a minute (AIV-P1-041).
const allow = windowLimiter(60, 60_000);

/**
 * False once the caller's address spent its minute. Behind Azure Container Apps' ingress the last X-Forwarded-For entry
 * is the address the ingress saw; the earlier ones are the client's to write.
 */
export async function portalAllowed(): Promise<boolean> {
  const forwarded = (await headers()).get('x-forwarded-for');
  return allow(forwarded?.split(',').at(-1)?.trim() || 'unknown', Date.now());
}
