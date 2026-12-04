'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { resendEvidenceRequest } from '@/features/evidence-requests';
import type { ResendView } from '../domain/desk.ts';

/**
 * My desk's "Send again" (AIV-P1-170): opens one undelivered request's preview, and sends it again only from its
 * confirm (AGENTS.md 1.5). A sent row leaves at once and the desk reloads; anything but "sent" rejects, so the preview
 * says nothing was sent.
 */
export function useResendController(): ResendView {
  const router = useRouter();
  const [opened, setOpened] = useState<ResendView['opened']>(null);
  const [done, setDone] = useState<ResendView['done']>(null);
  const [sent, setSent] = useState<string[]>([]);
  return {
    opened,
    done,
    sent,
    onOpen(item) {
      setDone(null);
      setOpened(item);
    },
    onCancel: () => setOpened(null),
    async onConfirm() {
      if (!opened) return;
      const outcome = await resendEvidenceRequest({ requestId: opened.requestId });
      if (outcome.status !== 'sent') throw new Error(outcome.status);
      setSent((all) => [...all, opened.requestId]);
      setDone({ candidate: opened.candidate });
      setOpened(null);
      router.refresh();
    },
  };
}
