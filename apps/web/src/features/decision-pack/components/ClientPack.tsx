'use client';

import { useTranslations } from '@credalent/i18n/react';
import type { ClientView, ShareDates } from '../domain/pack.ts';
import { PackPreview } from './PackPreview.tsx';

// AIV-P2-013: the client's shortlist page at /share/[token], the same view "Preview the client view" shows the
// recruiter (PackPreview.tsx lists its deviations from ClientPack.dc.html), stored when the link was shared. On its own
// page it carries no recruiter frame, and the band shows the workspace's initials: its uploaded logo is served to
// signed-in members only.

export function ClientPack({ view, share }: { view: ClientView; share: ShareDates }) {
  return (
    <main className="mx-auto flex w-full max-w-260 flex-col p-4 sm:p-8">
      <PackPreview
        preview={view}
        branding={{ name: view.workspace, logoSrc: null, accent: view.accent }}
        share={share}
      />
    </main>
  );
}

/** An expired, revoked or unknown link: only which, with no candidate data. */
export function ClientLinkGone({ status }: { status: 'expired' | 'revoked' | 'unknown' | 'limited' }) {
  const t = useTranslations('clientPack');
  return (
    <main className="mx-auto flex w-full max-w-180 flex-col gap-3 p-8">
      <h1 className="font-display text-title text-text">{t('pageTitle')}</h1>
      <p className="text-body text-text-2">{t(status)}</p>
    </main>
  );
}
