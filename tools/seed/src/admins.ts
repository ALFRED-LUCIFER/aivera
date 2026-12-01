// AIV-P0-931: SEED_ADMIN_EMAILS, the pilot team's sign-ins made admins of the demo workspace. The addresses come from
// the environment at run time only and never reach output: errors name an entry's position, never its value.
import { createHash } from 'node:crypto';
import { z } from 'zod';

export class SeedAdminEmailInvalid extends Error {
  constructor(position: number) {
    super(`SEED_ADMIN_EMAILS entry ${position} is not an email address`);
    this.name = 'SeedAdminEmailInvalid';
  }
}

const email = z.email();

/** Comma-separated, trimmed, empty entries ignored, lower-cased, deduplicated; throws on the first invalid entry (1-based). */
export function parseAdminEmails(raw: string | undefined): string[] {
  const entries = (raw ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);
  const valid = entries.map((e, i) => {
    if (!email.safeParse(e).success) throw new SeedAdminEmailInvalid(i + 1);
    return e.toLowerCase();
  });
  return [...new Set(valid)];
}

/** A stable seed-issuer subject for a normalised email that does not carry the email itself. */
export const adminSubject = (normalisedEmail: string) =>
  `admin:${createHash('sha256').update(normalisedEmail).digest('hex')}`;
