'use client';
// AIV-P1-265: the comparison in Simple mode, board S.5 (docs/01-design/artboards/SimpleCompare.dc.html): title, the
// "Send these 3 to Falcon Pay" action, the computed recommendation lines, one row per skill with the strongest marked ★,
// the overall row, then "How they differ" (the page's `children`, Tradeoffs.tsx, unchanged with its own deviations).
// Deviations, each for an owner decision, a rule or a later ticket:
// - the ★ follows the computed rule (strongestPerSkill: the one candidate strictly highest on the proven level; a tie
//   marks nobody), not the board's illustrative stars, so the counts of skills won differ from the board's too;
// - the highlighter marks the ★ alone, on an ink outline with the accessible name "Strongest" (DESIGN.md, Simple mode),
//   not the whole cell's ground, and the subtitle says "★ marks", not "Yellow marks": never colour alone;
// - each skill's bar is the shared NeedLevelBar: solid the proven level, striped what the CV claims beyond it, the tick
//   the need, named in words; the figure beside it is the proven level. The board draws some bars striped at the level
//   shown, which would show a claim as the level (AGENTS.md 1.6);
// - "Send these 3 to Falcon Pay" ("Add these to a shortlist" when the job has no client, or for a member who may not
//   see clients) opens today's add-to-pack preview (AIV-P1-165 §10) until the send-shortlist page lands (AIV-P1-268):
//   nothing is sent from this page, and it is offered only to members the server lets add to a pack;
// - "Change selection" stays beside it as the secondary action, which the board does not draw: it is the way back to
//   the ranking with the same candidates ticked; "Open decision pack" is gone, as the sidebar reaches packs;
// - the title reads "Compare your top 3" only when the candidates are ranks 1 to 3, else "Compare 3 candidates";
// - 2 to 10 candidates, in rank order (owner decision 26 Nov 2026): the board draws 3; with more, the candidate columns
//   scroll sideways and the skill column stays in view. A candidate not yet scored keeps their column, reading "Not yet
//   scored", basis "Not yet available" (AGENTS.md 1.5, 1.7);
// - the "pick if" line names the safest pick by their whole name ("Stronger than Priya Nair there"), as the trade-offs
//   do; with no safest pick it reads "The strongest of those compared there.";
// - the match ring is the shared MatchRing (104 px), not the board's 72 px, and its accessible name is the backed score
//   with its claim range; the verified share's five squares are the shared LevelMeter, one square per 20%;
// - a line under the table gives the figures' basis, "Observed" (AGENTS.md 1.7), which the board does not draw;
// - no Credalent assistant panel or "Ask Credalent": AIV-P2-028 (#142); the sidebar, search and top bar are the shell's;
// - printed (AIV-P1-165), the breadcrumb and actions are left out and a line under the subtitle reads "Prepared <date> ·
//   Confidential": a hand-off the browser prints, nothing sent or generated.

import { useTranslations } from '@credalent/i18n/react';
import {
  Button,
  Card,
  LevelMeter,
  MatchRing,
  NeedLevelBar,
  SuccessBanner,
  ValueBasis,
  buttonClassName,
} from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { profileHref } from '@/features/evidence-profile/domain/profile.ts';
import { jobPageHref } from '@/features/job-header/domain/jobHeader.ts';
import { AddToPack, SuggestionBadge } from '@/features/ranking';
import { packHref, type PackView } from '@/features/ranking/domain/pack.ts';
import { rowName, type CandidateRow } from '@/features/ranking/domain/ranking.ts';
import { verifiedPercent } from '@/features/ranking/domain/simple.ts';
import { PageHeader } from '@/features/shell';
import {
  MAX_COMPARE,
  MIN_COMPARE,
  inSentence,
  recommendations,
  skillsWon,
  type CompareData,
  type CompareRow,
  type Recommendations,
} from '../domain/compare.ts';

export type CompareView = { status: 'loading' } | { status: 'error'; onRetry: () => void } | CompareData;

export function Compare({
  view,
  pack,
  children,
}: {
  view: CompareView;
  /** "Send these…" and its preview-confirm, for a member the server lets add to a pack. */
  pack?: PackView | undefined;
  children?: ReactNode;
}) {
  const t = useTranslations();
  const title = t('compare.title');
  if (view.status === 'loading' || view.status === 'error')
    return (
      <>
        <PageHeader
          breadcrumb={
            <nav aria-label={t('jobHeader.breadcrumb')} className="flex flex-wrap gap-1.5 text-meta text-text-2">
              <Link href={'/app/jobs'} className="underline underline-offset-2 hover:text-text">
                {t('shell.nav.jobs')}
              </Link>
            </nav>
          }
          title={title}
        />
        {view.status === 'loading' ? (
          <Card loading loadingLabel={t('compare.loading')} />
        ) : (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-body text-text">
            {t('compare.error')}
            <Button size="compact" onClick={view.onRetry}>
              {t('access.retry')}
            </Button>
          </div>
        )}
      </>
    );
  // Built from opaque ids, which typed routes cannot check.
  const changeSelection = (variant: 'primary' | 'secondary') => (
    <Link href={view.selectionHref as Route} className={buttonClassName(variant)}>
      {t('compare.changeSelection')}
    </Link>
  );
  const breadcrumb = (
    <nav aria-label={t('jobHeader.breadcrumb')} className="flex flex-wrap gap-1.5 text-meta text-text-2 print:hidden">
      <Link href="/app/jobs" className="underline underline-offset-2 hover:text-text">
        {t('shell.nav.jobs')}
      </Link>
      <span aria-hidden="true">{'/'}</span>
      <Link
        href={jobPageHref(view.jobId, 'candidates') as Route}
        className="underline underline-offset-2 hover:text-text"
      >
        {view.jobTitle}
      </Link>
      <span aria-hidden="true">{'/'}</span>
      <span aria-current="page">{t('compare.crumb')}</span>
    </nav>
  );
  if (view.status !== 'ready')
    return (
      <>
        <PageHeader breadcrumb={breadcrumb} title={title} />
        <div className="flex flex-col gap-6">
          <p className="text-body text-text">
            {view.status === 'tooFew'
              ? t('compare.tooFew', { min: MIN_COMPARE, max: MAX_COMPARE })
              : t('compare.notOnJob')}
          </p>
          <div>{changeSelection('primary')}</div>
        </div>
      </>
    );
  const { candidates, rows } = view;
  const count = candidates.length;
  const top = candidates.every((c, i) => c.score?.rank === i + 1);
  const lines = recommendations(candidates, rows);
  const nameOf = (row: CandidateRow) => rowName(row, t('ranking.unnamed'), t('ranking.nameNotRead'));
  return (
    <>
      <PageHeader
        breadcrumb={breadcrumb}
        title={t('compare.simple.title', { top: String(top), count })}
        description={
          <>
            {rows.length === 0 ? t('compare.awaitingRubric', { job: view.jobTitle }) : t('compare.simple.subtitle')}
            <span className="hidden text-meta text-text-2 print:block">
              {t('decisionPack.preview.prepared', { date: view.preparedAt })}
            </span>
          </>
        }
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            {changeSelection('secondary')}
            {pack && view.packs && (
              // One primary button: this one, until the preview's Confirm is on screen.
              <Button
                variant={pack.preview ? 'secondary' : 'primary'}
                onClick={() => pack.onPreview(candidates.map((row) => row.id))}
              >
                {view.client ? t('compare.simple.send', { count, client: view.client }) : t('compare.simple.shortlist')}
              </Button>
            )}
          </div>
        }
      />
      <div className="flex flex-col gap-6">
        {pack && (
          <div className="flex flex-col gap-4 print:hidden">
            <SuccessBanner>
              {pack.done && (
                <>
                  {t('ranking.pack.done', { count: pack.done.added, name: pack.done.name })}{' '}
                  {/* packHref builds the path from opaque ids, which typed routes cannot check. */}
                  <Link href={packHref(view.jobId, pack.done.packId) as Route} className="underline underline-offset-3">
                    {t('ranking.pack.open')}
                  </Link>
                </>
              )}
            </SuccessBanner>
            <AddToPack view={pack} />
          </div>
        )}
        <Lines lines={lines} skills={rows.length} nameOf={nameOf} />
        <Card className="min-w-0">
          {/* Every column's name is a link and every ★ a stop, so the keyboard reaches (and scrolls to) each one. */}
          <div className="-mx-4 overflow-x-auto print:overflow-visible">
            <table aria-label={t('compare.simple.tableLabel')} className="w-full border-collapse text-start text-body">
              <thead>
                <tr>
                  <th scope="col" className="sticky start-0 z-10 min-w-45 bg-surface px-4 pb-4">
                    <span className="sr-only">{t('compare.simple.skill')}</span>
                  </th>
                  {candidates.map((c) => (
                    <th
                      key={c.id}
                      scope="col"
                      className="min-w-64 px-3.5 pb-4 text-start align-top font-normal last:pe-4"
                    >
                      <Head row={c} name={nameOf(c)} jobId={view.jobId} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.competencyId}>
                    <th
                      scope="row"
                      className="sticky start-0 z-10 border-t border-border bg-surface px-4 py-2.5 text-start align-middle font-semibold text-text"
                    >
                      {row.name}
                      <span className="block text-meta font-medium text-text-2 tabular-nums">
                        {t('compare.simple.rowMeta', { weight: row.weightPercent, needed: row.needed })}
                      </span>
                    </th>
                    {candidates.map((c) => (
                      <td key={c.id} className="border-t border-border px-3.5 py-2.5 align-middle last:pe-4">
                        <Level row={c} skill={row} strongest={lines.strongest.get(row.name) === c.personId} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              {rows.length > 0 && (
                <tfoot>
                  <tr>
                    <th
                      scope="row"
                      className="sticky start-0 z-10 border-t-2 border-text bg-surface px-4 py-3.5 text-start font-semibold text-text"
                    >
                      {t('compare.simple.overall')}
                    </th>
                    {candidates.map((c) => (
                      <td key={c.id} className="border-t-2 border-text px-3.5 py-3.5 align-top last:pe-4">
                        <Overall row={c} won={skillsWon(lines.strongest, c.personId)} />
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <p className="mt-3 flex flex-wrap items-center gap-2 text-meta text-text-2">
            <ValueBasis basis="observed" label={t('ranking.observed')} />
            {t('ranking.basis')}
          </p>
        </Card>
        {children}
      </div>
    </>
  );
}

/** The safest pick and the "pick if" lines: computed from the figures on this page, never AI text. */
function Lines({
  lines: { safest, picks },
  skills,
  nameOf,
}: {
  lines: Recommendations;
  skills: number;
  nameOf: (row: CandidateRow) => string;
}) {
  const t = useTranslations();
  if (!safest && picks.length === 0) return null;
  const bucket = (s: Recommendations['picks'][number]['suggestion']) => inSentence(t(`ranking.suggestion.${s}`));
  return (
    <section aria-label={t('compare.simple.recommendations')} className="grid gap-4 md:grid-cols-2">
      {safest && (
        <div className="flex items-start gap-3.5 rounded-card border border-text bg-text p-5 text-on-action shadow-1">
          <Icon path="m5 12.5 4.5 4.5L19 7.5" />
          <div>
            <p className="font-display text-card font-bold">
              {t('compare.simple.safest', { name: nameOf(safest.row) })}
            </p>
            <p className="mt-1 opacity-80">
              {t('compare.simple.safestDetail', {
                ahead: safest.ahead,
                verified: safest.verified,
                wins: safest.wins,
                count: skills,
              })}
            </p>
          </div>
        </div>
      )}
      {picks.map((p) => (
        <div
          key={p.row.id}
          className="flex items-start gap-3.5 rounded-card border border-border bg-surface p-5 shadow-1"
        >
          <Icon path="M12 11v6M12 7.5v.5" circle />
          <div>
            <p className="font-display text-card font-bold text-text">
              {t('compare.simple.pickIf', { name: nameOf(p.row), skill: inSentence(p.skill) })}
            </p>
            <p className="mt-1 text-meta text-text-2">
              {safest
                ? t(p.suggestion === 'interview' ? 'compare.simple.pickIfSame' : 'compare.simple.pickIfOther', {
                    safest: nameOf(safest.row),
                    suggestion: bucket(p.suggestion),
                  })
                : t('compare.simple.pickIfAlone', { suggestion: bucket(p.suggestion) })}
            </p>
          </div>
        </div>
      ))}
    </section>
  );
}

function Icon({ path, circle = false }: { path: string; circle?: boolean }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="mt-0.5 shrink-0"
    >
      {circle && <circle cx="12" cy="12" r="9" />}
      <path d={path} />
    </svg>
  );
}

/** A column's header: the match ring, the name (a link to their profile) and the suggestion. */
function Head({ row, name, jobId }: { row: CandidateRow; name: string; jobId: string }) {
  const t = useTranslations();
  const { score } = row;
  return (
    <div className="flex items-center gap-3">
      {score ? (
        <MatchRing
          value={score.backedScore}
          label={
            score.upperBound > score.backedScore
              ? t('score.backedUpToCompact', { backed: score.backedScore, upTo: score.upperBound })
              : t('score.backed', { backed: score.backedScore })
          }
          unit={t('ranking.simple.matchUnit')}
          percentSign={t('ranking.simple.percentSign')}
          unavailableLabel={t('score.unavailable')}
        />
      ) : null}
      <div className="flex min-w-0 flex-col items-start gap-1">
        {/* profileHref builds the path from opaque ids, which typed routes cannot check. */}
        <Link
          href={profileHref(row.personId, jobId) as Route}
          className="text-card font-bold text-text underline-offset-2 hover:underline"
        >
          {name}
        </Link>
        {score ? (
          <SuggestionBadge score={score} />
        ) : (
          <span className="flex flex-wrap items-center gap-2 text-body text-text">
            {t('ranking.notScored')}
            <ValueBasis basis="not-available" label={t('ranking.notYetAvailable')} />
          </span>
        )}
      </div>
    </div>
  );
}

/** One candidate's proven level on one skill, the claim beyond it striped, and the ★ when they alone lead it. */
function Level({ row, skill, strongest }: { row: CandidateRow; skill: CompareRow; strongest: boolean }) {
  const t = useTranslations();
  const s = row.score?.skills.find((k) => k.name === skill.name);
  if (!s) return <span className="text-meta text-text-2">{t('ranking.notYetAvailable')}</span>;
  return (
    <span className="flex items-center gap-2.5">
      <NeedLevelBar
        className="flex-1"
        proven={s.proven}
        claimed={s.claimed}
        needed={s.levelNeeded}
        text={String(s.proven)}
        label={
          s.claimed > s.proven
            ? t('ranking.simple.panel.barClaimed', {
                name: s.name,
                proven: s.proven,
                claimed: s.claimed,
                needed: s.levelNeeded,
              })
            : t('ranking.simple.panel.bar', { name: s.name, proven: s.proven, needed: s.levelNeeded })
        }
        unavailableLabel={t('score.unavailable')}
      />
      {strongest ? (
        // SAFETY: the highlighter marks the strongest with a ★, its name and an ink outline, never alone (DESIGN.md).
        <span
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a drawn mark, named as one image
          role="img"
          aria-label={t('compare.simple.strongest')}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the ★ is a stop so a keyboard user hears who leads (AIV-P1-265)
          tabIndex={0}
          className="grid size-6 shrink-0 place-items-center rounded-control border border-text bg-hl text-meta font-bold text-hl-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <span aria-hidden="true">{'★'}</span>
        </span>
      ) : (
        <span className="size-6 shrink-0" />
      )}
    </span>
  );
}

/** "4 skills won" and the verified share. */
function Overall({ row, won }: { row: CandidateRow; won: number }) {
  const t = useTranslations();
  const percent = row.score ? verifiedPercent(row.score) : null;
  return (
    <div className="flex flex-col gap-1.5">
      <p>
        <span className="font-display text-title font-bold tabular-nums">{won}</span>{' '}
        <span className="text-meta text-text-2">{t('compare.simple.won', { count: won })}</span>
      </p>
      {percent === null ? (
        <span className="text-meta text-text-2">{t('ranking.simple.verifiedUnavailable')}</span>
      ) : (
        <span className="text-meta">
          <LevelMeter level={Math.round(percent / 20)} label={t('compare.simple.verified', { percent })} />
        </span>
      )}
    </div>
  );
}
