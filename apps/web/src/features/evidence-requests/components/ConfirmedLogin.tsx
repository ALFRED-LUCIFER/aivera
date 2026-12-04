'use client';

import { useTranslations } from '@credalent/i18n/react';
import { StatusBadge } from '@credalent/ui';

/**
 * The GitHub login the candidate confirmed on the upload page (AIV-P1-187), marked as hers: a claim, which never lifts
 * the authorship cap (owner decision, 4 Dec 2026; AGENTS.md 1.6). The Candidate artboard draws no request answers; this
 * sits with the request's other notices above the profile.
 */
export function ConfirmedLogin({ login }: { login: string }) {
  const t = useTranslations('evidenceRequests.confirmedLogin');
  return (
    <div className="flex flex-col items-start gap-2">
      <StatusBadge status="needsValidation" label={t('status')} />
      <p className="text-body text-text-2">{t('line', { login })}</p>
    </div>
  );
}
