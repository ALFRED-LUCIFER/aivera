'use client';

import { useTranslations } from '@credalent/i18n/react';
import { clientPageOf } from '../domain/client.ts';
import type { ClientChoicesView, ClientView, ShareDates } from '../domain/pack.ts';
import { ClientPage } from './ClientPage.tsx';
import { PackPreview } from './PackPreview.tsx';

/**
 * The client's shortlist page at /share/[token] (AIV-P2-013, AIV-P2-014), drawn as Simple mode's page (AIV-P1-269,
 * ClientPage.tsx lists its deviations from board S.7) from the view stored with the link. Deviation: on a decided pack
 * (AIV-P1-218) the recipient reviews the recorded decisions, which board S.7 does not draw, so that page stays the
 * shared pack (PackPreview.tsx), with no answers and nothing to send.
 */
export function ClientPack({
  view,
  share,
  choices,
  decided,
}: {
  view: ClientView;
  share: ShareDates;
  choices: ClientChoicesView;
  /** The pack's decisions are recorded now: review only (AIV-P1-218). */
  decided: boolean;
}) {
  const t = useTranslations('clientPack');
  if (!decided) return <ClientPage page={clientPageOf(view)} choices={choices} />;
  return (
    <main className="mx-auto flex w-full max-w-260 flex-col gap-6 p-4 sm:p-8">
      <PackPreview
        preview={view}
        branding={{ name: view.workspace, logoSrc: null, accent: view.accent }}
        share={share}
        // Simple mode's links were shared before the decisions, so their members carry none: draw no choice form.
        renderChoice={() => null}
      />
      <p className="text-meta text-text-2">{t('notContacted')}</p>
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
