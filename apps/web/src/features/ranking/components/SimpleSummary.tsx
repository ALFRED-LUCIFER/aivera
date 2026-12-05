'use client';
// AIV-P1-263: the top of Simple mode's Results, from board S.3 (docs/01-design/artboards/SimpleResults.dc.html): the
// lead line, four counts and "Your top 3". Deviations, each for a rule or a later ticket:
// - no "Add CVs" beside "Compare top 3": the shared job header above already has "Add CVs" (AIV-P1-101), and two
//   controls with one name would confuse a screen-reader user;
// - the lead says how many CVs were read, not "in 3 minutes" or the job's department and city: the page has no reading
//   time and the job header above it already names the job;
// - the counts are the shared StatTile, label above the figure, each with its "Observed" marker (AGENTS.md 1.7);
// - "Verify first" reads "Strong match, little of it independently checked": "on paper" is reserved for claims-only
//   candidates (AIV-P1-165), and its one-click "ask for proof" is the table's Request evidence;
// - a strength resting only on a claim reads "· from the CV, not yet checked", not "· claimed"; the gap is the first
//   competency the Round 1 interview should investigate, which is never a reason to reject (AGENTS.md 1.5);
// - the top pick is named only when strictly ahead of #2 (a tie names nobody), and the highlighter marks only its
//   "#1 · Top pick" pill, with the words, on the card's ink outline (DESIGN.md, Simple mode exception);
// - the top 3 follow the ranking's order, which breaks a tie in backed score on the "up to" bound (AIV-P1-034,
//   unchanged here), so a claim can decide which of two tied candidates is third; both stay in the table below;
// - "Compare top 3" is offered only once someone has a backed score (AIV-P1-277); it then compares the ranking's first
//   three scored rows, so it can include a claims-only candidate the cards below leave out, shown on Compare at 0 backed
//   with the claim only as "up to";
// - the top 3 hold only candidates with a backed score above 0 (AIV-P1-277): while nobody has one, the section says
//   "No top 3 yet: request evidence to separate them" with a secondary "Request evidence" that opens the shared request
//   preview (nothing is sent until a person confirms), where the board always draws three cards;
// - "All read against the N skills" counts the scored rows' competencies, and the approved scoring guide's while
//   nobody is scored, so it never reads 0 while the assessment runs (AIV-P1-277);
// - "Invite to interview" opens the shared choose-for-interview preview (AIV-P1-114): nobody is contacted and nothing
//   changes until a person confirms with a reason; it is offered only to members the server allows.

import { useTranslations } from '@credalent/i18n/react';
import { Button, MatchRing, StatTile, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { profileHref } from '@/features/evidence-profile/domain/profile.ts';
import { rowName, type CandidateRow } from '../domain/ranking.ts';
import {
  firstUnbacked,
  gap,
  scored,
  strengths,
  suggestionCounts,
  topPick,
  topThree,
  verifiedPercent,
} from '../domain/simple.ts';
import { SuggestionBadge } from './RankingTable.tsx';

const TOP = 3;

export function SimpleSummary({
  jobId,
  rows,
  compareTopHref,
  onInvite,
  onRequestEvidence,
  skills,
}: {
  jobId: string;
  /** Every applicant, in rank order. */
  rows: CandidateRow[];
  compareTopHref: Route | null;
  /** Opens the choose-for-interview preview for one application; absent when this member may not choose. */
  onInvite?: ((applicationId: string) => void) | undefined;
  /** Opens the evidence request preview, which sends nothing until confirmed; absent when this member may not ask. */
  onRequestEvidence?: (() => void) | undefined;
  /** The approved rubric's competency count, read while nobody is scored yet (AIV-P1-277: never 0 while assessing). */
  skills?: number | undefined;
}) {
  const t = useTranslations('ranking');
  const ranked = scored(rows);
  const counts = suggestionCounts(rows);
  const pick = topPick(rows);
  const best = ranked.find((row) => row.personId === pick);
  const top = topThree(rows);
  const asked = firstUnbacked(rows).length;
  // The scored rows' own count first, so it matches the version they were read against; the rubric's while none is.
  const competencies = ranked[0]?.score.competencyCount ?? skills ?? 0;
  const tile = { basis: 'observed' as const, basisLabel: t('observed'), notAvailableLabel: t('notYetAvailable') };
  const nameOf = (row: CandidateRow) => rowName(row, t('unnamed'), t('nameNotRead'));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <p className="max-w-[72ch] text-body text-text-2">{t('simple.lead', { count: ranked.length })}</p>
        {compareTopHref && (
          <Link href={compareTopHref} className={buttonClassName('secondary')}>
            {t('compareTop', { count: TOP })}
          </Link>
        )}
      </div>

      <section aria-label={t('simple.counts')} className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3.5">
        <StatTile
          label={t('simple.analysed')}
          value={String(ranked.length)}
          detail={t('simple.analysedDetail', { skills: competencies })}
          {...tile}
        />
        <StatTile
          label={t('simple.ready')}
          value={String(counts.interview)}
          detail={t('simple.readyDetail')}
          {...tile}
        />
        <StatTile
          label={t('simple.verifyFirst')}
          value={String(counts.verifyFirst)}
          detail={t('simple.verifyFirstDetail')}
          {...tile}
        />
        <StatTile
          label={t('simple.best')}
          value={best ? t('simple.percent', { value: best.score.backedScore }) : null}
          detail={best ? nameOf(best) : t('simple.noBest')}
          {...tile}
        />
      </section>

      {ranked.length > 0 && (
        <section aria-labelledby="top-three" className="flex flex-col gap-2.5">
          <h2 id="top-three" className="font-display text-section text-text">
            {t('simple.topThree')}
          </h2>
          {top.length === 0 ? (
            <div className="flex flex-wrap items-center gap-3 rounded-card border border-border bg-surface-subtle px-3.5 py-3">
              <p className="text-body text-text">{t('simple.noTopThree')}</p>
              {onRequestEvidence && (
                <Button variant="secondary" onClick={onRequestEvidence}>
                  {/* More than one preview takes: the button says it asks the first ones only (AIV-P1-277). */}
                  {ranked.length > asked ? t('simple.requestFirst', { count: asked }) : t('bulk.request')}
                </Button>
              )}
            </div>
          ) : (
            <ol className="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-4">
              {top.map((row) => (
                <TopCard
                  key={row.id}
                  row={row}
                  name={nameOf(row)}
                  jobId={jobId}
                  isPick={row.personId === pick}
                  onInvite={onInvite}
                />
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}

function TopCard({
  row,
  name,
  jobId,
  isPick,
  onInvite,
}: {
  row: ReturnType<typeof scored>[number];
  name: string;
  jobId: string;
  isPick: boolean;
  onInvite?: ((applicationId: string) => void) | undefined;
}) {
  const t = useTranslations();
  const { score } = row;
  const percent = verifiedPercent(score);
  const lack = gap(score.skills);
  const caption =
    score.upperBound > score.backedScore
      ? t('score.backedUpToCompact', { backed: score.backedScore, upTo: score.upperBound })
      : t('score.backed', { backed: score.backedScore });
  return (
    <li
      className={`flex flex-col gap-4 rounded-card border p-5 shadow-1 ${
        isPick ? 'border-text bg-text text-on-action' : 'border-border bg-surface text-text'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        {/* SAFETY: the highlighter marks the top pick with its words and an ink outline, never alone (DESIGN.md). */}
        <span
          className={`rounded-full px-2 py-0.5 text-meta font-bold ${
            isPick ? 'bg-hl text-hl-text' : 'bg-surface-subtle text-text'
          }`}
        >
          {isPick ? t('ranking.simple.topPick') : t('ranking.simple.rank', { rank: score.rank })}
        </span>
        <SuggestionBadge score={score} />
      </div>
      <div className="flex items-center gap-4">
        <MatchRing
          value={score.backedScore}
          label={caption}
          unit={t('ranking.simple.matchUnit')}
          percentSign={t('ranking.simple.percentSign')}
          unavailableLabel={t('score.unavailable')}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="font-display text-card font-bold">{name}</h3>
          <span className="text-meta opacity-80">
            {t('ranking.simple.meets', { meets: score.meetsNeed, count: score.competencyCount })}
          </span>
          <span className="text-meta opacity-80">
            {percent === null
              ? t('ranking.simple.verifiedUnavailable')
              : t('ranking.simple.verifiedShare', { percent })}
          </span>
        </div>
      </div>
      <ul className="flex flex-col gap-1.5 text-meta">
        {strengths(score.skills).map((s) => (
          <li key={s.name}>
            {t(s.source === 'proven' ? 'ranking.simple.strengthProven' : 'ranking.simple.strengthCv', { name: s.name })}
          </li>
        ))}
        {lack && <li>{t('ranking.simple.gap', { name: lack })}</li>}
      </ul>
      <div className="mt-auto flex flex-wrap gap-2">
        {onInvite && (
          <Button
            variant="secondary"
            aria-label={t('ranking.simple.inviteFor', { name })}
            onClick={() => onInvite(row.id)}
          >
            {t('ranking.simple.invite')}
          </Button>
        )}
        {/* profileHref builds the path from opaque ids, which typed routes cannot check. */}
        <Link
          href={`${profileHref(row.personId, jobId)}#skills` as Route}
          aria-label={t('ranking.simple.breakdownFor', { name })}
          className={buttonClassName('secondary')}
        >
          {t('ranking.simple.breakdown')}
        </Link>
      </div>
    </li>
  );
}
