import { MAX_INBOX_MOVE } from '@credalent/intake';
import { z } from 'zod';
import type { InboxRow } from './inbox.ts';

// AIV-P1-023: acting on Inbox selections, always after a preview (AGENTS.md 1.5). There is never a reject action.

/** "Assess fully" moves to full assessment; "Add to talent pool" to the pool. */
export const MOVES = ['assessing', 'in_pool'] as const;
export type Move = (typeof MOVES)[number];

export const MAX_MOVE = MAX_INBOX_MOVE;

export const moveSchema = z.strictObject({
  applicationIds: z.array(z.uuid()).min(1).max(MAX_MOVE),
  to: z.enum(MOVES),
});

export type MoveResult =
  | { ok: true; skipped: { applicationId: string; reason: 'withdrawn' | 'moved' }[] }
  | { ok: false; error: 'invalid' | 'refused' | 'failed' };

/**
 * The applications a move acts on (owner's decision, 1 Dec 2026): Assess fully only the best-fit one, so a person in
 * several jobs may stay in the Inbox under another; the talent pool every new one, so they leave it.
 */
export const applicationsToMove = (rows: readonly InboxRow[], personIds: readonly string[], to: Move): string[] =>
  rows
    .filter((row) => personIds.includes(row.personId))
    .flatMap((row) => (to === 'assessing' ? [row.applicationId] : row.applicationIds));

/** What the confirmed move did, per person: "1 of 2 done. Paolo Garcia withdrew the application." */
export type Outcome = {
  to: Move;
  done: number;
  total: number;
  skipped: { name: string | null; reason: 'withdrawn' | 'moved' }[];
};

/** What the bulk controller gives the Inbox. */
export type InboxBulkView = {
  selectedIds: readonly string[];
  onSelectedIdsChange: (ids: readonly string[]) => void;
  /** Whether a move of the current selection is over the limit (its button then says so). */
  tooMany: (to: Move) => boolean;
  onPreview: (to: Move, personIds: readonly string[]) => void;
  /** The open preview: the move and the people selected when it opened. */
  preview: { to: Move; people: { id: string; name: string | null }[] } | null;
  opened: number;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
  done: Outcome | null;
  clearSelection: () => void;
};

export function outcomeOf(
  rows: readonly InboxRow[],
  personIds: readonly string[],
  to: Move,
  skipped: Extract<MoveResult, { ok: true }>['skipped'],
): Outcome {
  const people = rows.filter((row) => personIds.includes(row.personId));
  const notDone = people.flatMap((row) => {
    const hit = skipped.find((s) => row.applicationIds.includes(s.applicationId));
    return hit ? [{ name: row.name, reason: hit.reason }] : [];
  });
  return { to, done: people.length - notDone.length, total: people.length, skipped: notDone };
}
