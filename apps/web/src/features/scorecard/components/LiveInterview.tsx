'use client';
// The live interview page (AIV-P1-196): docs/01-design/artboards/InterviewLive.dc.html, the scorecard laid out for use
// during the call. Deviations, each for a later ticket, a rule or the data:
// - the call panel is an empty state: embedding the Teams call (Azure Communication Services) is its own ticket;
// - "Live · 14:07" reads "Live view" with no clock: the interview stores no start time, and a clock from opening the
//   page would state a time nobody recorded (AGENTS.md 1.7);
// - each competency is the scorecard's own card (evidence, questions with "Not asked" and "Not answered", rating, note),
//   not the artboard's tick boxes: the draft records why a question tested nothing, not that it was asked;
// - the coverage bar counts competencies rated or marked as not tested, and questions marked "Not asked" or "Not
//   answered"; the artboard's "minutes left" needs a length the interview does not hold;
// - the scorecard links here as "Start video interview" (the owner's words), shown for a video round only (AIV-P2-095),
//   where the ticket says "Start live view"; a viewer who may not edit reads the scorecard's own read-only line;
// - "Transcribing", the live challenges and the timeline are later tickets of the live-interview epic;
// - no Credalent assistant panel: AIV-P2-028 (#142).

import { useTranslations } from '@credalent/i18n/react';
import { buttonClassName, Card, StatusBadge } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { unratedCount } from '../domain/scorecard.ts';
import { Competency, type ScorecardView } from './Scorecard.tsx';

type Ready = Extract<ScorecardView, { status: 'ready' }>;

export function LiveInterview({ view, scorecardHref }: { view: Ready; scorecardHref: string }) {
  const t = useTranslations();
  const name = view.candidate ?? t('interviews.unnamed');
  const round = view.roundName ?? t('interviews.roundNumber', { n: view.round });
  const of = view.draft.competencies.length;
  const covered = of - unratedCount(view.draft);
  // A competency with no suggested question holds one unnamed entry for the interviewer's own: not a question to count.
  const questions = view.draft.competencies.flatMap((c) => c.questions.filter((q) => q.text));
  const marked = questions.filter((q) => q.mark !== null).length;
  // scorecardHref builds the path from an opaque id, which typed routes cannot check.
  const scorecard = scorecardHref as Route;
  return (
    <div className="flex flex-col gap-6 self-stretch">
      <div className="flex flex-col gap-2.5">
        <nav aria-label={t('jobHeader.breadcrumb')} className="flex flex-wrap gap-1.5 text-meta text-text-2">
          <Link href={'/app/interviews' as Route} className="underline underline-offset-2 hover:text-text">
            {t('shell.nav.interviews')}
          </Link>
          <span aria-hidden="true">{'/'}</span>
          <Link href={scorecard} className="underline underline-offset-2 hover:text-text">
            {t('scorecard.crumb', { name, round })}
          </Link>
          <span aria-hidden="true">{'/'}</span>
          <span aria-current="page">{t('scorecard.live.crumb')}</span>
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <h1 className="font-display text-title tracking-tight">{t('scorecard.live.title', { name, round })}</h1>
            <p className="text-body text-text-2">{view.job}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge status="informational" label={t('scorecard.live.status')} />
            {/* Stays mounted so the change of its text is announced. */}
            <output className="text-meta text-text-2">
              {view.saving === 'idle' ? '' : t(`scorecard.${view.saving}`)}
            </output>
            <Link href={scorecard} className={buttonClassName('primary')}>
              {t('scorecard.live.end')}
            </Link>
          </div>
        </div>
        {!view.canEdit && (
          <p className="text-body text-text">
            {t(view.submitted ? 'scorecard.submittedReadOnly' : 'scorecard.readOnly')}
          </p>
        )}
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
          <Card>
            <section aria-labelledby="call-title" className="flex flex-col gap-3">
              <h2 id="call-title" className="font-display text-section text-text">
                {t('scorecard.live.callTitle')}
              </h2>
              <div className="grid aspect-video place-items-center rounded-control border border-dashed border-border-strong bg-surface-subtle p-6">
                <p className="max-w-[44ch] text-center text-body text-text-2">{t('scorecard.live.callEmpty')}</p>
              </div>
              <p className="text-meta text-text-2">{t('scorecard.live.callPrivacy')}</p>
            </section>
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <section aria-labelledby="coverage-title" className="flex flex-col gap-2">
              <div className="flex flex-wrap justify-between gap-2">
                <h2 id="coverage-title" className="font-display text-section text-text">
                  {t('scorecard.live.coverageTitle')}
                </h2>
                <span className="flex flex-col items-end text-text tabular-nums">
                  <span className="font-semibold">{t('scorecard.live.coverage', { covered, of })}</span>
                  <span className="text-meta text-text-2">
                    {t('scorecard.live.questionsMarked', { marked, of: questions.length })}
                  </span>
                </span>
              </div>
              {/* The count beside the heading says the same in words, so the bar is decoration. */}
              <div
                aria-hidden="true"
                className="h-2 overflow-hidden rounded-full bg-surface-subtle ring-1 ring-border ring-inset"
              >
                <div className="h-full bg-action" style={{ width: `${of ? (covered / of) * 100 : 0}%` }} />
              </div>
              <p className="text-meta text-text-2">{t('scorecard.live.coverageHelp')}</p>
            </section>
          </Card>
          {view.competencies.map((competency) => (
            <Competency key={competency.competencyId} competency={competency} view={view} />
          ))}
          <p className="text-meta text-text-2">{t('scorecard.live.afterCall')}</p>
        </div>
      </div>
    </div>
  );
}
