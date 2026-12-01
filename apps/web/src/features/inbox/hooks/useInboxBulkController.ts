import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  applicationsToMove,
  MAX_MOVE,
  outcomeOf,
  type InboxBulkView,
  type Move,
  type Outcome,
} from '../domain/bulk.ts';
import type { InboxRow } from '../domain/inbox.ts';
import * as actions from '../services/moveFromInbox.ts';

/**
 * Inbox selections (AIV-P1-023): the selected people, the preview of a move (frozen when it opened), and Confirm, the
 * only thing that writes. A failed save keeps the preview open; a confirmed one clears the selection and says what
 * was done, naming anyone who had already left the Inbox.
 */
export function useInboxBulkController(
  rows: readonly InboxRow[],
  services: Pick<typeof actions, 'moveFromInbox'> = actions,
): InboxBulkView {
  const router = useRouter();
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [preview, setPreview] = useState<{ to: Move; personIds: readonly string[] } | null>(null);
  const [opened, setOpened] = useState(0);
  const [done, setDone] = useState<Outcome | null>(null);
  return {
    selectedIds,
    onSelectedIdsChange: setSelectedIds,
    tooMany: (to) => applicationsToMove(rows, selectedIds, to).length > MAX_MOVE,
    onPreview(to, personIds) {
      setPreview({ to, personIds });
      setOpened((n) => n + 1);
      setDone(null);
    },
    preview: preview && {
      to: preview.to,
      people: rows
        .filter((row) => preview.personIds.includes(row.personId))
        .map((row) => ({ id: row.personId, name: row.name })),
    },
    opened,
    async onConfirm() {
      if (!preview) return;
      const result = await services.moveFromInbox({
        applicationIds: applicationsToMove(rows, preview.personIds, preview.to),
        to: preview.to,
      });
      // Rejecting shows the card's "Nothing was changed" message and keeps the preview open.
      if (!result.ok) throw new Error(result.error);
      setDone(outcomeOf(rows, preview.personIds, preview.to, result.skipped));
      setPreview(null);
      // Or the next bulk action would start from the rows just confirmed (AGENTS.md 1.5).
      setSelectedIds([]);
      router.refresh();
    },
    onCancel: () => setPreview(null),
    done,
    // A new view: the selection and any open preview go, so Confirm never moves someone the view does not show.
    clearSelection() {
      setSelectedIds([]);
      setPreview(null);
    },
  };
}
