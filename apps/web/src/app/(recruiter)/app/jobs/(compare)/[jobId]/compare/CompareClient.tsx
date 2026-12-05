'use client';

import { useTranslations } from '@credalent/i18n/react';
import type { ReactNode } from 'react';
import { Compare } from '@/features/compare/components/Compare.tsx';
import type { CompareData } from '@/features/compare/domain/compare.ts';
import { usePackController } from '@/features/ranking';

/**
 * The comparison with "Send these 3 to Falcon Pay" (AIV-P1-265): the ranking's add-to-pack preview-confirm for the
 * compared candidates until the send-shortlist page lands (AIV-P1-268), offered only when the server gave this member
 * the action (admins and recruiters, AGENTS.md 1.3).
 */
export function CompareClient({ view, children }: { view: CompareData; children?: ReactNode }) {
  const t = useTranslations('ranking');
  const packs = view.status === 'ready' ? view.packs : null;
  const pack = usePackController(
    { jobId: view.jobId, rows: view.status === 'ready' ? view.candidates : [], packs: packs ?? [] },
    t('pack.defaultReason'),
    t('pack.defaultName', { job: view.jobTitle }),
    // Nothing is ticked here: the compared candidates are the page's address.
    () => {},
  );
  return (
    <Compare view={view} pack={packs ? pack : undefined}>
      {children}
    </Compare>
  );
}
