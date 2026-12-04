// A decision pack shared with a client by a secure link (AIV-P2-013): the client is an external hiring manager with no
// account, so the link's token is their only credential. Only its hash is stored. Pure rules, no I/O.

export const CLIENT_NAME_MAX = 120;
/** One share sends the pack to 1 to 10 people, each with their own link (AIV-P1-218). */
export const RECIPIENTS_MAX = 10;

/** Whether an address appears twice, ignoring case and surrounding spaces: each person gets one link per share. */
export const hasDuplicateEmail = (emails: readonly string[]) =>
  new Set(emails.map((e) => e.trim().toLowerCase())).size !== emails.length;

/** The client's choice per candidate (AIV-P2-014): what they said, never a hiring decision (AGENTS.md 1.5). */
export const CLIENT_CHOICES = ['interview', 'hold', 'pass'] as const;
export type ClientChoice = (typeof CLIENT_CHOICES)[number];
export const FEEDBACK_MAX = 1000;

export type ClientResponse = { candidateId: string; choice: ClientChoice; feedback: string | null };

/**
 * The client read model: what the client page shows, stored at share time. Opaque to this module but for its members'
 * ids, which are who the client must choose for (AIV-P2-014).
 */
export type ClientView = Record<string, unknown> & { members: { candidateId: string }[] };

export type PackShare = {
  id: string;
  workspaceId: string;
  packId: string;
  /** SHA-256 of the token, hex. The token itself is never stored. */
  tokenHash: string;
  /** "CPO, Payments": the client as the recruiter names them. */
  clientName: string;
  clientEmail: string;
  view: ClientView;
  sharedBy: string;
  sharedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  revokedBy: string | null;
  lastOpenedAt: Date | null;
  respondedAt: Date | null;
};

export type ShareState = 'active' | 'expired' | 'revoked';

/** Revoked wins over expired: the recruiter's act is what the client is told about. */
export const shareState = (share: Pick<PackShare, 'expiresAt' | 'revokedAt'>, now: Date): ShareState =>
  share.revokedAt ? 'revoked' : now.getTime() >= share.expiresAt.getTime() ? 'expired' : 'active';

/** `days` is the workspace's `clientShareLinkDays` setting, read when the link is made (AIV-P1-051). */
export const shareExpiry = (sharedAt: Date, days: number) => new Date(sharedAt.getTime() + days * 86_400_000);

// A Blob or SAS URL, an email address or a phone number: none may reach the client (AGENTS.md 1.9).
const RAW_OR_CONTACT = [
  /\.blob\.core\.windows\.net/i,
  /[?&](sig|se|sv)=/i,
  /[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i,
  // International form only: dates and ids in the JSON are digit runs too.
  /\+\d[\d ()-]{7,}\d/,
];

/**
 * Whether the view carries a raw file link or a contact detail. The view has no such field by construction; this is
 * the second check, on the stored JSON as a whole, before anything is shared.
 */
export const carriesRawFileOrContact = (view: ClientView): boolean => {
  const json = JSON.stringify(view);
  return RAW_OR_CONTACT.some((pattern) => pattern.test(json));
};
