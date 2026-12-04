'use client';

import type { Strength } from '@credalent/evidence';
import { useTimeZone, useTranslations } from '@credalent/i18n/react';
import { Card } from '@credalent/ui';
import type { Actor, HistoryView } from '../domain/history.ts';

// AIV-P1-046: "Interview history and score changes" of the Candidate artboard (docs/01-design/artboards/Candidate.dc.html),
// and the "Audit trail" card of the Interview artboard (Interview.dc.html), which is the same history with who made
// each change (`withActor`).
// Deviations, each for the data, a rule or a later ticket:
// - the steps are the audit log's `score.changed` entries for this job: one "Evidence assessed" per stored result and
//   one step per submitted interview, so a candidate whose evidence was scored in several passes shows each pass;
// - "First assessment from CV, 2 repositories and 1 shipped product" reads "First assessment": the entry names no
//   sources;
// - each rated competency is its own line, "LLM systems in production: Supporting to Medium." with the person's note
//   after it, and the backed score is a line of its own under them, not inside the first competency's line;
// - the numbers are the formula's, not the artboard's illustrative 58 to 68 (owner decision, #404): an interview's word
//   is capped at Medium, so a rating never reads "to Strong";
// - an interview step is headed "Round 1", not "Round 1, structured screen": rounds use plain words (AIV-P1-165 §12);
//   one the member may not open (an interviewer sees only their own) reads "Interview";
// - the date carries its year ("14 Nov 2026"), the catalogue's one short date format; the Audit trail adds the time
//   ("14 Nov 2026, 13:00 (Asia/Dubai)", in the workspace's time zone, named);
// - the Audit trail card draws this layout, with "· by you", "· by Credalent" or the member's name after the date, in
//   place of the artboard's one-line entries; "Round 1 guide generated from 2 evidence gaps" is not listed: guides are
//   AIV-P2-003 (#117), and suggested questions are not audited (AGENTS.md 1.5, they change nothing);
// - the padding is the shared Card's 16 px, not 20 px: @credalent/ui has no other;
// - a run of re-assessments that changed nothing a person sees is one line, the newest, ending "Assessed 6 times,
//   nothing changed." (AIV-P1-221): the audit log keeps every one.

export function ScoreHistory({
  steps,
  title,
  headingId,
  withActor = false,
}: {
  steps: HistoryView;
  title: string;
  /** The heading's element id: "On this page" links to it and moves focus to it. */
  headingId: string;
  withActor?: boolean;
}) {
  const t = useTranslations('candidateProfile.history');
  const by = (actor: Actor) =>
    actor.kind === 'credalent'
      ? t('byCredalent')
      : actor.kind === 'you'
        ? t('byYou')
        : actor.name
          ? t('byMember', { name: actor.name })
          : t('byUnknown');
  const score = (from: number | null, to: number) =>
    from === null ? t('first', { to }) : from === to ? t('unchanged', { to }) : t('moved', { from, to });
  const timeZone = useTimeZone();
  const tRubric = useTranslations('rubric');
  const tInterviews = useTranslations('interviews');
  const strength = (value: Strength | null) => (value ? tRubric(`strength.${value}`) : t('noStrength'));
  return (
    <Card>
      <section aria-labelledby={headingId} className="flex flex-col gap-3.5">
        <h2 id={headingId} tabIndex={-1} className="scroll-mt-6 font-display text-section text-text">
          {title}
        </h2>
        <ol className="flex flex-col">
          {steps.map((step, i) => (
            // Steps never reorder, and two may share a time.
            <li
              key={`${i}:${step.at}`}
              className="flex flex-col gap-1 border-border not-first:mt-3 not-first:border-t not-first:pt-3"
            >
              <span className="text-body font-semibold text-text">
                {step.kind === 'assessed'
                  ? t('assessed')
                  : step.round
                    ? (step.round.roundName ?? tInterviews('roundNumber', { n: step.round.round }))
                    : t('interview')}{' '}
                <span className="font-normal text-text-2 tabular-nums">
                  {withActor ? t('atTime', { at: new Date(step.at), timeZone }) : t('at', { at: new Date(step.at) })}
                  {withActor && <> {by(step.actor)}</>}
                </span>
              </span>
              {step.kind === 'assessed' && step.cause && (
                // A score moves only with a cause the audit log names (AIV-P1-172).
                <span className="text-body text-text-2">{t(`cause.${step.cause}`)}</span>
              )}
              {step.kind === 'interview' &&
                step.changes.map((change, j) => (
                  <span key={j} className="text-body text-text-2">
                    {change.from === change.to
                      ? t('noChange', { name: change.name ?? t('unknownCompetency') })
                      : t('change', {
                          name: change.name ?? t('unknownCompetency'),
                          from: strength(change.from),
                          to: strength(change.to),
                        })}
                    {change.note && <> {change.note}</>}
                  </span>
                ))}
              <span className="text-body font-semibold text-text tabular-nums">
                {score(step.from, step.to)}
                {step.kind === 'assessed' && step.count > 1 && <> {t('repeated', { count: step.count })}</>}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </Card>
  );
}
