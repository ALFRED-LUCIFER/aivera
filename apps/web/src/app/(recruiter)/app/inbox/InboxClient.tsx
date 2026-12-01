'use client';

import { Inbox } from '@/features/inbox/components/Inbox.tsx';
import type { InboxData } from '@/features/inbox/domain/inbox.ts';
import { useInboxBulkController } from '@/features/inbox/hooks/useInboxBulkController.ts';
import { useInboxController } from '@/features/inbox/hooks/useInboxController.ts';

export function InboxClient({ data }: { data: InboxData }) {
  const view = useInboxController(data);
  const bulk = useInboxBulkController(data.rows);
  // A new view clears the selection, so a preview never moves someone the view does not show (BulkActionBar contract).
  const onViewChange = (next: string) => {
    bulk.clearSelection();
    view.onViewChange(next);
  };
  return <Inbox view={{ ...view, onViewChange }} bulk={bulk} />;
}
