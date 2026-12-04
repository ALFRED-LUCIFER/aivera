import { z } from 'zod';

// AIV-P2-090: the candidate's "Ask us to delete your data" page, opened from the signed link in an email. Opening it
// records nothing (mail scanners open links); only the button does.

/** The signed token in the link: 64 bytes, base64url. The signature is checked on the server. */
export const deleteToken = z.string().regex(/^[\w-]{86}$/);

/** What the button did: `already` when this candidate's request was recorded before; `invalid` for a changed link. */
export type DeleteRequestResult = 'recorded' | 'already' | 'invalid' | 'limited' | 'failed';

export type DeleteDataModel = {
  /** Null until the button is chosen. */
  result: DeleteRequestResult | null;
  pending: boolean;
  onRequest: () => void;
};
