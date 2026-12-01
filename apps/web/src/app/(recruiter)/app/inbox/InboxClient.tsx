'use client';

import { Inbox, InboxLead } from '@/features/inbox/components/Inbox.tsx';
import type { InboxData } from '@/features/inbox/domain/inbox.ts';
import { useInboxController } from '@/features/inbox/hooks/useInboxController.ts';

export function InboxClient({ data }: { data: InboxData }) {
  return <Inbox view={useInboxController(data)} />;
}

export function InboxLeadClient({ data }: { data: InboxData }) {
  return <InboxLead data={data} />;
}
