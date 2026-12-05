'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, ProvenanceTag } from '@credalent/ui';
import type { ProfileData } from '../domain/profile.ts';

// AIV-P1-179: a GitHub profile the CV lists that Credalent could not read, as a claim on the candidate evidence profile.
// Deviation: the Candidate artboard (docs/01-design/artboards/Candidate.dc.html) draws no such row; it reuses the
// evidence cards' layout, the shared ProvenanceTag ("Claim only", as the ticket asks) and the "Limit:" line, under
// "Competency by competency", since a listed profile backs no competency. No highlighter: nothing here is cited.
// Deviation: the ticket's "GitHub profile listed; not readable yet" takes a comma, not a semicolon: the catalogue uses
// none (packages/i18n/test/copy.test.ts).
// AIV-P1-256 (owner, 4 Dec 2026): a profile not read yet (`pending`) is drawn in the same card, titled "GitHub profile
// listed, not read yet", so a read that never ran is not silent. It has no "Request evidence" button: the read is
// still due, and a request asks only for a profile that could not be read.

export function ListedProfiles({
  claims,
  onRequestEvidence,
}: {
  claims: ProfileData['listedProfiles'];
  /** "Request evidence", for the members the server allows it; absent, no button is drawn. */
  onRequestEvidence: (() => void) | null;
}) {
  const t = useTranslations();
  return (
    <Card>
      <ul className="flex flex-col gap-4.5">
        {claims.map((claim) => (
          <li key={claim.id}>
            <article aria-labelledby={`listed-${claim.id}`} className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <h3 id={`listed-${claim.id}`} className="flex-[1_1_200px] text-card text-text">
                  {t(`candidateProfile.listedProfile.${claim.status === 'pending' ? 'pendingTitle' : 'title'}`)}
                </h3>
                {/* SAFETY: a claim is called a claim and never verified (AGENTS.md 1.6). */}
                <ProvenanceTag provenance="claim" label={t('rubric.strength.claim')} />
              </div>
              <p className="text-body text-text">{t('rubric.strengthMeaning.claim')}</p>
              {claim.login && (
                <p className="font-mono text-meta text-text-2">
                  {t('candidateProfile.listedProfile.login', { login: claim.login })}
                </p>
              )}
              <p className="max-w-[72ch] text-meta text-text-2">
                <strong className="font-semibold text-text">{t('candidateProfile.limit')}</strong>{' '}
                {t(`candidateProfile.listedProfile.${claim.status === 'pending' ? 'pendingLimit' : 'limit'}`)}
              </p>
              {onRequestEvidence && claim.status !== 'pending' && (
                <div>
                  <Button
                    size="compact"
                    onClick={onRequestEvidence}
                    aria-label={t('candidateProfile.listedProfile.request')}
                  >
                    {t('evidenceRequests.open')}
                  </Button>
                </div>
              )}
            </article>
          </li>
        ))}
      </ul>
    </Card>
  );
}
