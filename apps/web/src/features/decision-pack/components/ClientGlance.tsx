'use client';

import { useTranslations } from '@credalent/i18n/react';
import { BrandStrip, BrandTile } from '@credalent/ui';
import type { BrandingView } from '@/features/branding/domain/branding.ts';
import { initials } from '@/features/shell/domain/shell.ts';
import type { ShortlistMember } from '../domain/send.ts';

// AIV-P1-268: board S.6's "What Huda sees" (docs/01-design/artboards/SimplePack.dc.html), drawn from the draft in the
// browser: nothing is stored or sent to draw it. Deviations: the band is the workspace's accent with its tile (ADR-016,
// as the shared pack's header), and the two choice marks beside each person are left out, as here they would look
// clickable and record nothing. With `note`, it is the preview dialog's body ("Preview as Huda").

export function ClientGlance({
  workspace,
  client,
  job,
  answerBy,
  members,
  note,
  branding,
}: {
  workspace: string;
  client: string | null;
  job: string;
  answerBy: string;
  members: ShortlistMember[];
  note?: string;
  branding: BrandingView;
}) {
  const t = useTranslations('decisionPack.send');
  const tr = useTranslations();
  return (
    <div className="overflow-hidden rounded-card border border-border bg-surface shadow-pop">
      <BrandStrip accent={branding.accent}>
        <div className="flex items-center gap-2.5 px-4.5 py-4">
          <span className="rounded-control ring-2 ring-on-accent">
            <BrandTile
              size="sm"
              label={tr('branding.logo.alt', { name: workspace })}
              initials={initials(workspace)}
              logoSrc={branding.logoSrc}
              accent={branding.accent}
            />
          </span>
          <span className="flex flex-col">
            <span className="text-body font-bold">{workspace}</span>
            {client && <span className="text-meta">{t('shortlistFor', { client })}</span>}
          </span>
        </div>
      </BrandStrip>
      <div className="flex flex-col gap-1 px-4.5 py-4">
        <p className="font-display text-section font-semibold text-text">{t('yourShortlist', { job })}</p>
        <p className="text-meta text-text-2">{t('tapEach', { date: new Date(`${answerBy}T12:00:00Z`) })}</p>
        {note?.trim() && <p className="mt-2 text-body whitespace-pre-line text-text">{note.trim()}</p>}
        <ul className="mt-2 flex flex-col">
          {members.map((m) => (
            <li key={m.candidateId} className="flex items-center gap-2.5 border-t border-border py-2.5">
              <span className="grid size-10 shrink-0 place-items-center rounded-full font-mono text-meta font-bold text-text ring-4 ring-text ring-inset">
                {tr('ranking.simple.percent', { value: m.match })}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="text-meta font-bold text-text">{m.name ?? tr('ranking.unnamed')}</span>
                <span className="text-meta text-text-2">
                  {m.verified === null ? t('verifiedNone') : t('verified', { percent: m.verified })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
