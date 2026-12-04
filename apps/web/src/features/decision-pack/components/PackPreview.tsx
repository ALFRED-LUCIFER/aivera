'use client';
// Deviation (AIV-P1-165 §15): copy follows the plain-words pass ("scoring guide", "evidence score", provenance in
// plain words, "N of 100"), not the artboard's terms.

import { useTranslations } from '@credalent/i18n/react';
import { BrandStrip, BrandTile, Chip, ValueBasis, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import type { ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import type { BrandingView } from '@/features/branding/domain/branding.ts';
import { packHref } from '@/features/ranking/domain/pack.ts';
import { initials } from '@/features/shell/domain/shell.ts';
import type { PackPreview as Preview, ShareDates } from '../domain/pack.ts';
import { PackOverview } from './PackOverview.tsx';
import { PreviewCard } from './PreviewCard.tsx';
import { TopSummary } from './TopSummary.tsx';

// AIV-P1-116, AIV-P1-175, AIV-P1-176: the decision pack as the hiring owner will see it, in the workspace's branding.
// The spec is the owner's redesign of the client view of the shortlist (29 Nov 2026), recorded in AIV-P1-175 (#708)
// and AIV-P1-176 (#709): the canvas's ClientPack artboard (docs/01-design/artboards/ClientPack.dc.html) does not draw
// it yet. PackOverview.tsx (the title, note, tiles and "Side by side") and PreviewCard.tsx (each candidate) list their
// own deviations. Differences from ClientPack.dc.html that remain, each with its reason:
// - it is a frame inside the recruiter shell, under the job header, with "Back to the pack" and a line saying nothing is
//   sent: a preview the recruiter walks through on screen; the secure link (AIV-P2-013, #127) renders it on its own.
//   So the title is an h2, "The candidates" an h3 and each name an h4, under the job header's h1, and the title keeps
//   the 28 px title size: a larger h2 would outrank the job header's 28 px h1;
// - the header is a band in the workspace's accent (AIV-P2-077, ADR-016), not the artboard's white header: the stored
//   logo or the initials tile, the workspace's name and "Prepared for <client>" (agency) or "<hiring owner>"
//   (in-house), in `--on-accent` (4.5:1 on every accent; a workspace cannot store any other colour). Its end reads
//   "Prepared <date> · Confidential" and "Not shared yet…", or with `share` the shared and expiry dates;
// - the headline is "Who should you interview?" under "Shortlist · <job>"; the article is named by the pack and job;
// - the artboard's "Backed by evidence" and "Still to test in the interview" are "Proven by their work" and "Still
//   their word: test in the interview", with "Questions worth asking" beside them (the redesign);
// - a source names its item but links nowhere: the hiring owner sees summaries and sources, not the candidate's
//   profile or files (AGENTS.md 1.9);
// - the score reads "up to N if claims hold", the shared ScoreWithUncertainty caption (DESIGN.md);
// - the artboard's live Interview / Hold / Pass and "Send decisions to the recruiter" are disabled and record nothing
//   here (AGENTS.md 1.5); AIV-P2-014 (#128) enables them on the shared link, AIV-P2-015 (#129) brings them back;
// - the top summary (TopSummary.tsx, AIV-P1-165 section 13) stays above the cards, so the pack reads without the
//   recruiter in the room; "Powered by Credalent" is the 13 px meta size and the cards' padding the shared Card's 16 px;
// - at phone width the table becomes one block per competency (PackOverview.tsx) and each card's columns stack;
// - printed, the line above the frame, "Back to the pack" and the disabled choices are left out and no card is split
//   across pages; the band, tiles, table and cards keep their colours. The browser prints it; nothing is sent.

export function PackPreview({
  preview,
  branding,
  ...where
}: {
  preview: Preview;
  branding: BrandingView;
} & (
  | { jobId: string; packId: string; share?: undefined; renderChoice?: undefined }
  | {
      /** Only the shared link's page (AIV-P2-013) passes it: "Shared <date>" and until when the link works. */
      share: ShareDates;
      /** The client's choice for each candidate (AIV-P2-014), in place of the preview's disabled one. */
      renderChoice?: (candidateId: string, name: string) => ReactNode;
    }
)) {
  const t = useTranslations();
  const { share } = where;
  // The client's own page names the sender as its one h1; in the recruiter's frame the job header holds the h1.
  const Workspace = share ? 'h1' : 'span';
  return (
    <div className="flex flex-col gap-4 self-stretch">
      {!where.share && (
        <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
          <p className="flex flex-wrap items-center gap-2 text-body text-text-2">
            <Chip>{t('decisionPack.preview.badge')}</Chip>
            {t('decisionPack.preview.note')}
          </p>
          {/* packHref builds the path from opaque ids, which typed routes cannot check. */}
          <Link href={packHref(where.jobId, where.packId) as Route} className={buttonClassName('secondary')}>
            {t('decisionPack.preview.back')}
          </Link>
        </div>
      )}
      <article
        aria-label={t('decisionPack.title', { name: preview.name, job: preview.job })}
        className="overflow-hidden rounded-card border border-border bg-bg shadow-1"
      >
        <BrandStrip accent={branding.accent}>
          <header className="mx-auto flex max-w-240 flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4 sm:px-10">
            <span className="flex items-center gap-3">
              {/* The tile is on the band's own accent: the ring keeps its edge. */}
              <span className="rounded-control ring-2 ring-on-accent">
                <BrandTile
                  size="sm"
                  label={t('branding.logo.alt', { name: preview.workspace })}
                  initials={initials(preview.workspace)}
                  logoSrc={branding.logoSrc}
                  accent={branding.accent}
                />
              </span>
              <span className="flex flex-col">
                <Workspace className="text-section font-bold">{preview.workspace}</Workspace>
                {preview.preparedFor && (
                  <span className="text-meta">{t('decisionPack.preparedFor', { client: preview.preparedFor })}</span>
                )}
              </span>
            </span>
            <span className="flex max-w-90 flex-col gap-0.5 text-meta sm:text-end">
              <span className="font-semibold">
                {share
                  ? t('decisionPack.preview.sharedOn', { date: share.sharedAt })
                  : t('decisionPack.preview.prepared', { date: preview.preparedAt })}
              </span>
              <span>
                {share
                  ? t('decisionPack.preview.expires', { date: share.expiresAt })
                  : t('decisionPack.preview.notShared')}
              </span>
            </span>
          </header>
        </BrandStrip>
        <div className="mx-auto flex max-w-240 flex-col gap-6 px-5 pt-[clamp(28px,5vw,56px)] pb-16 sm:px-10">
          <PackOverview preview={preview} />
          <p className="text-body text-text-2">{t('decisionPack.preview.rawFiles')}</p>
          {preview.members.length > 0 && (
            <>
              <TopSummary members={preview.members} />
              <section aria-labelledby="pack-candidates" className="flex flex-col gap-4">
                <div className="flex flex-col gap-1">
                  <h3 id="pack-candidates" className="text-section text-text">
                    {t('decisionPack.preview.candidates')}
                  </h3>
                  <p className="text-meta text-text-2">{t('decisionPack.preview.order')}</p>
                </div>
                {preview.members.map((m, i) => (
                  <PreviewCard
                    key={m.candidateId}
                    members={preview.members}
                    index={i}
                    workspace={preview.workspace}
                    decided={preview.decided}
                    choice={where.renderChoice && ((name) => where.renderChoice?.(m.candidateId, name))}
                  />
                ))}
              </section>
            </>
          )}
          <p className="flex flex-wrap items-center gap-2 text-meta text-text-2">
            <ValueBasis basis="observed" label={t('ranking.observed')} />
            {t('decisionPack.basis')}
          </p>
        </div>
        <footer className="flex items-center justify-center gap-2 border-t border-border px-8 py-2.5 text-meta text-text-2">
          <Image src="/brand/credalent-mark.png" alt="" width={14} height={14} className="rounded-xs" />
          {t('decisionPack.preview.poweredBy')}
        </footer>
      </article>
    </div>
  );
}
