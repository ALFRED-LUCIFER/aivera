'use client';

import { PortalPage, PortalSent } from '@/features/evidence-portal/components/PortalPage.tsx';
import type { PortalView as Page } from '@credalent/evidence';
import { usePortalController } from '@/features/evidence-portal/hooks/usePortalController.ts';
import { usePortalSentController } from '@/features/evidence-portal/hooks/usePortalSentController.ts';

/** The candidate's page: a token answers it; with none it is the recruiter's preview (AIV-P1-038). */
export function Portal({ token, page }: { token: string | null; page: Page }) {
  return <PortalPage page={page} model={usePortalController(token, page)} />;
}

/** A link already answered (AIV-P1-042): only "Delete what I sent". */
export function Sent({ token, page }: { token: string; page: Page }) {
  return <PortalSent page={page} model={usePortalSentController(token)} />;
}
