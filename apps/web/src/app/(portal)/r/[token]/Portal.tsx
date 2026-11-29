'use client';

import { PortalPage } from '@/features/evidence-portal/components/PortalPage.tsx';
import type { PortalView as Page } from '@credalent/evidence';
import { usePortalController } from '@/features/evidence-portal/hooks/usePortalController.ts';

/** The candidate's page: a token answers it; with none it is the recruiter's preview (AIV-P1-038). */
export function Portal({ token, page }: { token: string | null; page: Page }) {
  return <PortalPage page={page} model={usePortalController(token, page)} />;
}
