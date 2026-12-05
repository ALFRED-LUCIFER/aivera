'use client';
// AIV-P1-264: "Candidate at a glance", board S.4 (docs/01-design/artboards/SimpleCandidate.dc.html): the summary, "Why",
// "Where {name} stands" and "Skills". "Ask in the interview" is SuggestedQuestions with the two weakest areas, and
// "The proof behind it" is EvidenceCards; CandidateProfile lays them out. Deviations, each for a rule or the data:
// - the summary is a surface card, not the board's ink panel, and "Invite to interview" is the shared ink primary
//   button, not the board's yellow one: the highlighter marks cited evidence and the top pick only (DESIGN.md);
// - with a backed score of 0, "Request evidence" is the one primary button and comes first, and "Invite to interview"
//   is secondary (AIV-P1-278): thin evidence is a gap to close first; both still open a preview that changes nothing;
// - "Request evidence" sits beside "Add to shortlist" (it was in the header): the suggestion line that asks for
//   evidence is next to the button that does it; it opens the request's preview, which sends nothing (AGENTS.md 1.5);
// - the CV facts are the CV's current position and the years its positions span, marked "From the CV, not verified"
//   (CvFacts, AIV-P1-256), not the board's "3 yrs in QA automation" and "Dubai · can start in 30 days": CV parsing
//   stores no count of years, location or notice period, and a range is never turned into a count (AGENTS.md 1.6);
// - no gendered pronouns: Credalent does not know a candidate's gender, so "Interview her." names the candidate,
//   "Where she stands" is "Where {name} stands" and "She is the yellow dot" says the filled, named dot (fairness X3);
// - the viewed candidate's dot is ink, larger and named with the match, not yellow: selection is ink, and the
//   highlighter may mark the top pick only with a word beside it (DESIGN.md), and the board draws no top pick dot, so
//   no dot carries it. Every dot is named to assistive technology; the axis starts at the nearest ten below the lowest
//   match, as S.3's chart and the board's 20%;
// - the suggestion line is chosen per suggestion (Simple mode's shared rule, AIV-P1-263); only the top pick's says
//   "Strongest match", and a candidate not assessed yet gets no match, suggestion or line;
// - a strength resting only on a claim reads "from the CV, not yet checked", and each skill bar's claim is striped and
//   named that way; nothing a claim says moves the match (AGENTS.md 1.6);
// - each bar shows "proven / needed", not the board's "5 / 4" for a claim: the claim is the striped part, in words in
//   the bar's name.

import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, MatchRing, NeedLevelBar, StatusBadge, ValueBasis, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { compareHref } from '@/features/compare/domain/compare.ts';
import { rowName, type CandidateRow, type Skill } from '@/features/ranking/domain/ranking.ts';
import { gap, scored, strengths, suggestion, topPick, verifiedPercent } from '@/features/ranking/domain/simple.ts';
import type { CvFacts as Facts } from '../domain/cvFacts.ts';
import { compareWith, suggestionLine } from '../domain/simple.ts';
import { CvFacts } from './CvFacts.tsx';
import { icon } from './icon.tsx';

const check = icon(<path d="m5 12.5 4.5 4.5L19 7.5" />);
const below = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5v5M12 16h.01" />
  </>,
);
const page = icon(<path d="M7 3h7l4 4v14H7zM14 3v4h4" />);

/** "Compare with #2 and #3": the compare page with this candidate and the two highest-ranked others. */
export function CompareLink({ rows, personId, jobId }: { rows: CandidateRow[]; personId: string; jobId: string }) {
  const t = useTranslations('evidenceProfile.simple');
  const others = compareWith(rows, personId);
  const [first, second] = others;
  if (!first) return null;
  return (
    // compareHref builds the path from opaque ids, which typed routes cannot check.
    <Link
      href={compareHref(jobId, [personId, ...others.map((r) => r.personId)]) as Route}
      className={buttonClassName('secondary')}
    >
      {second
        ? t('compareWith', { first: first.score.rank, second: second.score.rank })
        : t('compareWithOne', { first: first.score.rank })}
    </Link>
  );
}

export function GlanceSummary({
  row,
  rows,
  name,
  cvFacts,
  actions,
}: {
  /** The candidate's ranking row; null or unscored while the assessment is not ready. */
  row: CandidateRow | null;
  rows: CandidateRow[];
  name: string;
  cvFacts: Facts | null;
  /** "Invite to interview", "Add to shortlist" and "Request evidence", as the page offers them. */
  actions: ReactNode;
}) {
  const t = useTranslations();
  const score = row?.score ?? null;
  const percent = score && verifiedPercent(score);
  return (
    <Card>
      <section aria-labelledby="glance" className="flex flex-wrap items-center gap-x-8 gap-y-5">
        <h2 id="glance" className="sr-only">
          {t('evidenceProfile.simple.summary')}
        </h2>
        {!score ? (
          <p className="flex flex-[1_1_320px] flex-wrap items-center gap-2 text-body text-text">
            {t('evidenceProfile.simple.notReady')}
            <ValueBasis basis="not-available" label={t('ranking.notYetAvailable')} />
          </p>
        ) : (
          <div className="flex flex-[2_1_420px] flex-wrap items-center gap-5">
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
            <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-2">
              <p className="flex flex-wrap items-center gap-2 text-meta text-text-2">
                <span className="tabular-nums">
                  {t('evidenceProfile.simple.rankOf', { rank: score.rank, total: scored(rows).length })}
                </span>
                {/* SAFETY: a suggestion orders attention; it rejects, contacts and hides no one (AGENTS.md 1.5). */}
                <StatusBadge
                  status={suggestion(score) === 'interview' ? 'supported' : 'informational'}
                  label={t(`ranking.suggestion.${suggestion(score)}`)}
                />
              </p>
              <p className="font-display text-section font-bold text-text">
                {t(`evidenceProfile.simple.line.${suggestionLine(score, topPick(rows) === row?.personId)}`, { name })}
              </p>
            </div>
          </div>
        )}
        <div className="flex flex-[1_1_240px] flex-wrap gap-2.5">
          {score && (
            <>
              <Figure
                value={
                  percent === null ? (
                    <ValueBasis basis="not-available" label={t('ranking.notYetAvailable')} />
                  ) : (
                    t('ranking.simple.percent', { value: percent })
                  )
                }
                label={t('evidenceProfile.simple.verifiedLabel')}
              />
              <Figure
                value={t('evidenceProfile.simple.atNeed', { meets: score.meetsNeed, count: score.competencyCount })}
                label={t('evidenceProfile.simple.atNeedLabel')}
              />
            </>
          )}
        </div>
        {cvFacts && (
          <div className="flex basis-full items-start gap-2">
            <span className="mt-0.5 flex text-text-2">{page}</span>
            <CvFacts facts={cvFacts} />
          </div>
        )}
        <div className="flex basis-full flex-wrap gap-2.5">{actions}</div>
      </section>
    </Card>
  );
}

function Figure({ value, label }: { value: ReactNode; label: string }) {
  return (
    <p className="flex min-w-30 flex-col rounded-card bg-surface-subtle px-3.5 py-3">
      <span className="font-display text-section font-bold text-text tabular-nums">{value}</span>{' '}
      <span className="text-meta text-text-2">{label}</span>
    </p>
  );
}

/** "Why": the two strengths and the gap, Simple mode's shared rules (AIV-P1-263). */
export function GlanceWhy({ skills }: { skills: readonly Skill[] }) {
  const t = useTranslations('evidenceProfile.simple');
  const lack = gap(skills);
  const lines = strengths(skills);
  return (
    <Card>
      <section aria-labelledby="why" className="flex flex-col gap-3">
        <h2 id="why" className="font-display text-section text-text">
          {t('why')}
        </h2>
        {lines.length === 0 && !lack ? (
          <p className="text-body text-text-2">{t('nothingYet')}</p>
        ) : (
          <ul className="flex flex-col gap-2 text-body text-text">
            {lines.map((s) => (
              <li key={s.name} className="flex items-start gap-2.5">
                {/* Status colour travels with an icon and words (DESIGN.md); a claim stays neutral ink. */}
                <span className={`mt-0.75 flex ${s.source === 'proven' ? 'text-ok-text' : 'text-text-2'}`}>
                  {s.source === 'proven' ? check : page}
                </span>
                {t(s.source === 'proven' ? 'strengthProven' : 'strengthCv', { name: s.name })}
              </li>
            ))}
            {lack && (
              <li className="flex items-start gap-2.5">
                <span className="mt-0.75 flex text-warn-text">{below}</span>
                {t('gap', { name: lack })}
              </li>
            )}
          </ul>
        )}
      </section>
    </Card>
  );
}

/** "Where {name} stands": every assessed candidate by match, the viewed one an ink dot named with the match. */
export function WhereTheyStand({ rows, personId, name }: { rows: CandidateRow[]; personId: string; name: string }) {
  const t = useTranslations();
  const points = scored(rows);
  const pick = topPick(rows);
  const low = Math.max(0, Math.floor((Math.min(100, ...points.map((p) => p.score.backedScore)) - 1) / 10) * 10);
  const at = (match: number) => `${((match - low) / (100 - low)) * 100}%`;
  const self = points.find((p) => p.personId === personId);
  // The viewed candidate's dot is drawn last, so it sits above any dot at the same match.
  const ordered = [...points.filter((p) => p !== self), ...(self ? [self] : [])];
  return (
    <Card>
      <section aria-labelledby="where" className="flex flex-col gap-3">
        <h2 id="where" className="font-display text-section text-text">
          {t('evidenceProfile.simple.where', { name })}
        </h2>
        <p className="text-meta text-text-2">{t('evidenceProfile.simple.whereIntro', { name })}</p>
        <ol
          aria-label={t('evidenceProfile.simple.whereLabel', { count: points.length, low })}
          className="relative mx-2 mt-8 mb-1 h-4.5"
        >
          <li aria-hidden="true" className="absolute inset-x-0 top-2 h-0.5 bg-border-strong" />
          {ordered.map((p) => {
            const dotName = rowName(p, t('ranking.unnamed'), t('ranking.nameNotRead'));
            const label = t(p.personId === pick ? 'evidenceProfile.simple.dotTop' : 'evidenceProfile.simple.dot', {
              name: dotName,
              match: p.score.backedScore,
            });
            const isSelf = p === self;
            return (
              <li
                key={p.id}
                data-self={isSelf || undefined}
                className="absolute top-0 -translate-x-1/2 rtl:translate-x-1/2"
                style={{ insetInlineStart: at(p.score.backedScore) }}
              >
                {/* SAFETY: the viewed candidate is ink, never the highlighter, and no dot is yellow alone. */}
                <span
                  aria-hidden="true"
                  className={`block rounded-full ring-2 ring-text ${
                    isSelf ? 'size-4.5 bg-text' : 'mt-0.75 size-3 bg-surface'
                  }`}
                />
                {isSelf ? (
                  <span className="absolute bottom-full start-1/2 mb-1.5 -translate-x-1/2 text-meta font-semibold whitespace-nowrap text-text rtl:translate-x-1/2">
                    {label}
                  </span>
                ) : (
                  <span className="sr-only">{label}</span>
                )}
              </li>
            );
          })}
        </ol>
        <p aria-hidden="true" className="flex justify-between text-meta text-text-2 tabular-nums">
          <span>{t('ranking.simple.percent', { value: low })}</span>
          <span>{t('ranking.simple.percent', { value: Math.round((low + 100) / 2) })}</span>
          <span>{t('ranking.simple.percent', { value: 100 })}</span>
        </p>
      </section>
    </Card>
  );
}

/** "Skills": the shared skill bars, solid proven, striped from the CV, tick the need. */
export function SkillBars({ skills }: { skills: readonly Skill[] }) {
  const t = useTranslations();
  return (
    <Card>
      <section aria-labelledby="skills" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="skills" tabIndex={-1} className="scroll-mt-6 font-display text-section text-text">
            {t('evidenceProfile.simple.skills')}
          </h2>
          <span className="text-meta text-text-2">{t('evidenceProfile.simple.legend')}</span>
        </div>
        <ul className="flex flex-col gap-1">
          {skills.map((s) => (
            <li key={s.name} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-center gap-3">
              <span className="truncate text-body text-text">{s.name}</span>
              {/* SAFETY: a claim is never drawn solid: solid is the proven level only, the claim the striped part. */}
              <NeedLevelBar
                proven={s.proven}
                claimed={s.claimed}
                needed={s.levelNeeded}
                text={t('evidenceProfile.simple.barText', { proven: s.proven, needed: s.levelNeeded })}
                label={t(s.claimed > s.proven ? 'evidenceProfile.simple.barClaimed' : 'evidenceProfile.simple.bar', {
                  name: s.name,
                  proven: s.proven,
                  claimed: s.claimed,
                  needed: s.levelNeeded,
                })}
                unavailableLabel={t('score.unavailable')}
              />
            </li>
          ))}
        </ul>
      </section>
    </Card>
  );
}

/** "Invite to interview" (the one primary button), "Add to shortlist" and "Request evidence": each opens a preview. */
export function GlanceActions({
  invite,
  shortlist,
  requestEvidence,
  focusRequestEvidence = false,
  nothingBacked = false,
}: {
  invite: (() => void) | null;
  shortlist: (() => void) | null;
  requestEvidence: (() => void) | null;
  focusRequestEvidence?: boolean | undefined;
  /** A backed score of 0 (AIV-P1-278): "Request evidence" is the one primary button and comes first. */
  nothingBacked?: boolean | undefined;
}) {
  const t = useTranslations();
  const request = requestEvidence && (
    <Button
      variant={nothingBacked ? 'primary' : 'secondary'}
      onClick={requestEvidence}
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- My desk's "Step in" lands here on purpose; it opens nothing
      autoFocus={focusRequestEvidence}
    >
      {t('evidenceRequests.open')}
    </Button>
  );
  return (
    <>
      {nothingBacked && request}
      {invite && (
        <Button variant={nothingBacked ? 'secondary' : 'primary'} onClick={invite}>
          {t('evidenceProfile.simple.invite')}
        </Button>
      )}
      {shortlist && <Button onClick={shortlist}>{t('evidenceProfile.simple.shortlist')}</Button>}
      {!nothingBacked && request}
    </>
  );
}
