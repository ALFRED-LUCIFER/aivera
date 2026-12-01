'use client';

import { Inbox } from '@/features/inbox/components/Inbox.tsx';
import type { InboxData } from '@/features/inbox/domain/inbox.ts';
import { useInboxController } from '@/features/inbox/hooks/useInboxController.ts';

export function InboxClient({ data }: { data: InboxData }) {
  return <Inbox view={useInboxController(data)} />;
}
