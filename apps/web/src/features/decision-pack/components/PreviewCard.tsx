'use client';

import { defaultLocale, formatAmount, formatMoney } from '@credalent/i18n';
import { useFormatter, useTranslations } from '@credalent/i18n/react';
import { Button, Card, Label, ScoreWithUncertainty, Textarea } from '@credalent/ui';
import { useId, type ReactNode } from 'react';
import { standing, type PackPreview, type PackQuestions } from '../domain/pack.ts';
import { Needs, SummaryText } from './CardSummary.tsx';

// AIV-P1-176: one candidate's card on the hiring owner's shortlist, from the owner's redesign of the ClientPack
// artboard (29 Nov 2026; the canvas does not draw it yet, so the spec is AIV-P1-175 and AIV-P1-176): rank, name and
// what separates them from the one above, the backed score, three columns ("Proven by their work", "Still their word:
// test in the interview", "Questions worth asking"), the Round 1 finding and the workspace's recommendation, "From the
// recruiter · not checked by Credalent", and the hiring owner's Interview / Hold / Pass with a note.
// Deviations, each for a rule, the shared components or a later ticket:
// - Interview, Hold, Pass and the note are disabled and have no handler: in the recruiter's preview nothing is recorded
//   (AGENTS.md 1.5); AIV-P2-014 (#128) enables them on the shared link. They are left out of the printout;
// - a question names its sources as text and links nowhere; its quotes and the strong and weak answers stay on the
//   candidate's profile (AIV-P1-113), and stale questions are not shown: they were written for evidence that has
//   changed since (domain/pack.ts `packQuestions`);
// - a member with a backed score of 0 shows "No inspected work yet…" under "Proven by their work", whatever the
//   summary states: nothing proven may sit under that heading (AGENTS.md 1.6);
// - the recruiter's box is the subtle surface with no icon: it states no status, so it needs none (DESIGN.md);
// - the score keeps the shared ScoreWithUncertainty caption, and the card the shared Card's 16 px padding;
// - on a decided pack the card shows the recorded decision, who recorded it and when, in place of Interview / Hold /
//   Pass (AIV-P1-218): recipients review it; the reason stays in the audit log.

type Member = PackPreview['members'][number];

export function PreviewCard({
  members,
  index,
  workspace,
  choice,
  decided = null,
}: {
  /** Who recorded the pack's decisions and when (AIV-P1-218); null while undecided. */
  decided?: PackPreview['decided'];
  /** The client's live choice on the shared link (AIV-P2-014); without it, the disabled preview of it. */
  choice?: ((name: string) => ReactNode) | undefined;
  /** The pack's members in reading order (`byBackedScore`); this card is `members[index]`. */
  members: readonly Member[];
  index: number;
  workspace: string;
}) {
  const t = useTranslations();
  const member = members[index];
  const titleId = useId();
  if (!member) return null;
  const nameOf = (m: Member | undefined) => m?.name ?? t('ranking.unnamed');
  const s = standing(members, index, nameOf(members[index - 1]));
  const { summary } = member;
  const questions = <Questions questions={member.questions} />;
  const labels = { strengths: t('decisionPack.preview.strengths'), risks: t('decisionPack.preview.risks') };
  return (
    <section aria-labelledby={titleId} className="break-inside-avoid">
      <Card>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
            <div className="flex flex-[1_1_220px] items-baseline gap-3">
              <span className="font-display text-title text-text-2 tabular-nums">{index + 1}</span>
              <div className="flex flex-col gap-0.5">
                <h4 id={titleId} className="font-display text-section text-text">
                  {nameOf(member)}
                </h4>
                <p className="text-meta text-text-2">
                  {s.key === 'first' ? t('decisionPack.preview.first') : t(`decisionPack.preview.${s.key}`, s)}
                </p>
              </div>
            </div>
            <span className="max-w-80 min-w-60 flex-[1_1_240px]">
              <ScoreWithUncertainty
                compact
                backed={member.backedScore}
                upTo={member.upperBound}
                backedLabel={(backed) => t('score.backed', { backed })}
                captionLabel={(backed, upTo) => t('score.backedUpToCompact', { backed, upTo })}
                upToLabel={(upTo) => t('score.upToCompact', { upTo })}
                scaleLabel={(score) => t('score.ofHundred', { score })}
                unavailableLabel={t('score.unavailable')}
              />
            </span>
          </div>
          {summary.status === 'ready' ? (
            // The preview has no evidence cards, so a source names its item and links nowhere.
            <SummaryText
              // SAFETY: with nothing inspected, nothing is listed as proven (AGENTS.md 1.6).
              summary={member.backedScore === 0 ? { ...summary.summary, strengths: [] } : summary.summary}
              labels={{
                ...labels,
                recommendation: t('decisionPack.preview.recommends', { workspace }),
                // SAFETY: only a backed score of 0 is "no inspected work"; otherwise no strengths reads as no strengths.
                ...(member.backedScore === 0 && { noStrengths: t('decisionPack.preview.noProven') }),
              }}
              hrefFor={undefined}
            >
              {questions}
            </SummaryText>
          ) : (
            <>
              {summary.status === 'preparing' ? (
                <output className="block text-body text-text-2">{t('decisionPack.summary.preparing')}</output>
              ) : (
                <p className="text-body text-text-2">{t('decisionPack.summary.unavailable')}</p>
              )}
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-x-8 gap-y-4">
                {summary.status === 'unavailable' && (
                  <>
                    <Needs
                      title={labels.strengths}
                      rows={summary.strengths}
                      empty={t('decisionPack.preview.noStrengths')}
                    />
                    <Needs title={labels.risks} rows={summary.risks} empty={t('decisionPack.preview.noRisks')} />
                  </>
                )}
                {questions}
              </div>
            </>
          )}
          <Facts facts={member.facts} />
          {member.decision ? (
            <Decided decision={member.decision} decided={decided} />
          ) : choice ? (
            choice(nameOf(member))
          ) : (
            <Choice name={nameOf(member)} />
          )}
        </div>
      </Card>
    </section>
  );
}

/** "Questions worth asking": the stored suggestions, read only; no model is called here. */
function Questions({ questions }: { questions: PackQuestions }) {
  const t = useTranslations('decisionPack.preview');
  const tAll = useTranslations();
  const titleId = useId();
  return (
    <div className="flex flex-col gap-1">
      <span id={titleId} className="text-meta font-semibold text-text-2">
        {t('questions')}
      </span>
      {questions.status === 'suggested' ? (
        <ol aria-labelledby={titleId} className="flex list-decimal flex-col gap-2 ps-4.5 text-body text-text">
          {questions.questions.map((q, i) => (
            // The model may repeat a question, and questions are never reordered.
            <li key={`${i}:${q.text}`}>
              {q.text}
              <span className="block text-meta text-text-2">
                {q.sources
                  .map((label) =>
                    tAll('decisionPack.summary.source', { label: label ?? tAll('suggestedQuestions.rubric') }),
                  )
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-body text-text">{t(`questionsState.${questions.status}`)}</p>
      )}
    </div>
  );
}

/**
 * "From the recruiter · not checked by Credalent": what the recruiter knows (AIV-P1-174). Shown as given; none of it
 * reaches a score, rank, tile or the table.
 */
function Facts({ facts }: { facts: Member['facts'] }) {
  const t = useTranslations('decisionPack.preview.known');
  const tAll = useTranslations();
  const format = useFormatter();
  const titleId = useId();
  const notGiven = t('notGiven');
  const given =
    facts &&
    (facts.notice !== null || facts.salary || facts.location || facts.languages.length > 0 || facts.availability);
  const rows: [string, string][] = facts
    ? [
        [t('notice'), facts.notice === null ? notGiven : t('days', { days: facts.notice })],
        [
          t('salary'),
          facts.salary
            ? tAll('money.monthlyRange', {
                // Money from integer minor units, as the candidate site prints a pay band (AGENTS.md 3.8).
                min: formatMoney(
                  { amountMinor: facts.salary.minMinor, currency: facts.salary.currency },
                  defaultLocale,
                ),
                max: formatAmount(
                  { amountMinor: facts.salary.maxMinor, currency: facts.salary.currency },
                  defaultLocale,
                ),
              })
            : notGiven,
        ],
        [t('location'), facts.location ?? notGiven],
        [t('languages'), facts.languages.length ? format.list(facts.languages, { type: 'unit' }) : notGiven],
        [t('availability'), facts.availability ?? notGiven],
      ]
    : [];
  return (
    <div className="flex flex-col gap-2 rounded-card bg-surface-subtle p-4">
      <span id={titleId} className="text-meta font-semibold text-text-2">
        {t('title')}
      </span>
      {given ? (
        <dl aria-labelledby={titleId} className="flex flex-col gap-1 text-body">
          {rows.map(([label, value]) => (
            <div key={label} className="flex flex-wrap gap-x-3">
              <dt className="min-w-40 text-text-2">{label}</dt> <dd className="text-text">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-body text-text">{t('none')}</p>
      )}
    </div>
  );
}

const CHOICES = ['interview', 'hold', 'pass'] as const;

/** The recorded decision on a decided pack (AIV-P1-218): a word in ink, who recorded it and when, never the reason. */
function Decided({
  decision,
  decided,
}: {
  decision: NonNullable<Member['decision']>;
  decided: PackPreview['decided'];
}) {
  const t = useTranslations('decisionPack');
  return (
    <div className="flex flex-col gap-1 border-t border-border pt-4">
      <span className="text-body font-semibold text-text">
        {t('preview.decision', { decision: t(`record.options.${decision}`) })}
      </span>
      {decided && (
        <span className="text-meta text-text-2">
          {decided.by
            ? t('preview.decidedBy', { name: decided.by, date: decided.at })
            : t('preview.decidedOn', { date: decided.at })}
        </span>
      )}
    </div>
  );
}

/**
 * The hiring owner's choice, shown as they will see it and disabled: no handler, nothing recorded, sent or audited
 * (AGENTS.md 1.5). AIV-P2-014 (#128) enables it on the shared link.
 */
function Choice({ name }: { name: string }) {
  const t = useTranslations('decisionPack.preview.choice');
  const id = useId();
  return (
    <fieldset
      disabled
      aria-describedby={`${id}-hint`}
      className="flex flex-col gap-2 border-t border-border pt-4 print:hidden"
    >
      <legend className="sr-only">{t('legend', { name })}</legend>
      <div className="flex flex-wrap gap-2">
        {CHOICES.map((choice) => (
          <Button key={choice} type="button" disabled>
            {t(choice)}
          </Button>
        ))}
      </div>
      <Label htmlFor={`${id}-note`}>{t('note')}</Label>
      <Textarea id={`${id}-note`} rows={2} disabled />
      <p id={`${id}-hint`} className="text-meta text-text-2">
        {t('hint')}
      </p>
    </fieldset>
  );
}
