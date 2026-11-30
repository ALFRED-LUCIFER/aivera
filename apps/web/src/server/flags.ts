import { notFound } from 'next/navigation';
import { env } from './env';

// shortcut: flags come from the environment, so a change needs a new revision; upgrade to the database-backed /ops flag
// (follow-up ticket) when operators must switch one themselves
/** The flags on here: `pilotMode` while PILOT_MODE=on (AIV-P2-094); every other flag stays off. Read by both sides' pages. */
export const enabledFlags = (): ReadonlySet<string> => new Set(env().PILOT_MODE === 'on' ? ['pilotMode'] : []);

export const pilotMode = (): boolean => enabledFlags().has('pilotMode');

/** The candidate site is closed while the recruiter pilot runs: every entry point under it calls this first. */
export function candidateSite(): void {
  if (pilotMode()) notFound();
}
