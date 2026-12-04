'use client';

import type { DeliveryFailure } from '@credalent/evidence';
import { useTranslations } from '@credalent/i18n/react';
import { StatusBadge } from '@credalent/ui';

/**
 * The candidate's evidence request whose email was not delivered (AIV-P1-170): "Not delivered" with its icon and word,
 * never colour alone, and why. It is sent again from My desk. The Candidate artboard draws no request status; this sits
 * with the request's other notices above the profile.
 */
export function NotDelivered({ failure }: { failure: DeliveryFailure }) {
  const t = useTranslations('evidenceRequests.notDelivered');
  return (
    <div className="flex flex-col items-start gap-2">
      {/* The error tone and cross icon: the shared badge's only error status, named for evidence contradictions. */}
      <StatusBadge status="contradiction" label={t('status')} />
      <p className="text-body text-text-2">{t(failure)}</p>
    </div>
  );
}
