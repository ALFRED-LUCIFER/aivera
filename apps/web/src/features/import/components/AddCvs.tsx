'use client';
// AIV-P1-267: Add CVs in Simple mode, from board S.2 (docs/01-design/artboards/SimpleUpload.dc.html), at
// /app/jobs/[jobId]/import. Deviations, each for a rule, a missing back end or a later ticket:
// - "From your ATS", "Forward by email", "Use the 21 sample CVs" and "Keep it open" are not shown: no ATS connector, no
//   inbound address and no sample set exist, and "Keep it open" waits for the owner to say what it means;
// - the drop hint reads "PDF or Word, as many as you have.": the upload takes no zip or folder; the Add CVs dialog it
//   opens states the limits (10 MB each, 200 per save);
// - dropped or chosen files open the existing Add CVs dialog (AIV-P1-019, AIV-P1-102, AIV-P1-104): the source, the
//   check before adding and the right-to-process confirmation stay, so nothing is added until the recruiter confirms;
// - the upload icon sits on the subtle surface in ink, not on the highlighter, which marks cited evidence only
//   (DESIGN.md); the "Just scored" rows carry no green tick, as status colour never travels alone;
// - "about a minute left. You can leave this page. We email you when it is ready." is dropped: there is no measured
//   basis for the time (AGENTS.md 1.7) and no completion email; the page refreshes itself while CVs are assessed
//   (useLiveRefresh, as the ranking does), not through TanStack Query, which the app does not use;
// - "N need a look" links to the Inbox's "CV needs a look" view, which lists every open job's new applications whose CV
//   a person must read, not this job's alone; the done line counts the CVs assessed, with its "Observed" marker, and
//   has no tick icon; the share done is drawn with the shared MatchRing, its word "done" under the figure;
// - applicants with no CV on record ten minutes after arriving (a sheet row without a CV link) do not keep the page on
//   "Reading";
// - the done summary's bucket bar uses the status tokens with a word and a count for each, and "Needs more evidence"
//   for "Unlikely fit" (epic AIV-P1-E16); the three cards are the shared StatTile, each marked Observed (AGENTS.md
//   1.7), and "To verify first" reads "Strong match, little of it independently checked" as on Results (AIV-P1-263);
// - "From a CSV or Excel file" (AIV-P1-103) stays reachable under the drop zone; the job picker of the earlier page is
//   gone: the Jobs list and the job header choose the job;
// - while a job's scoring guide is not approved, a note says scoring starts once it is, with a link to it;
// - the prototype's "Skip ahead to the result" is not built; the shell (navigation, search, assistant) is the app's;
// - AIV-P1-284: a line the board does not draw sums up the newest save, "20 people · 0 merged in this batch · 3 may be
//   people already in this workspace: check on the results page", by the results page's duplicate rule.

import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, MatchRing, StatTile, UploadIcon, ValueBasis, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { useRef, type ComponentProps, type ReactNode } from 'react';
import { AddApplicantsDialog } from '@/features/add-applicants';
import type { Suggestion } from '@/features/ranking/domain/simple.ts';
import type { AddCvsView } from '../domain/addCvs.ts';

export type AddCvsProps = {
  view: AddCvsView;
  jobTitle: string;
  client: string | null;
  hrefs: { results: Route; sheet: Route; inbox: Route; rubric: Route };
  /** Files dropped or chosen: the page opens the Add CVs dialog with them. */
  onFiles: (files: File[]) => void;
  /** The Add CVs dialog's state, from its controller; it has no trigger of its own here. */
  upload: Omit<ComponentProps<typeof AddApplicantsDialog>, 'trigger' | 'onCloseAutoFocus'>;
};

const BUCKETS: { key: Suggestion; className: string }[] = [
  { key: 'interview', className: 'bg-ok-text' },
  { key: 'verifyFirst', className: 'bg-info-text' },
  { key: 'maybe', className: 'bg-text-3' },
  { key: 'moreEvidence', className: 'bg-border-strong' },
];

export function AddCvs({ view, jobTitle, client, hrefs, onFiles, upload }: AddCvsProps) {
  const t = useTranslations('importPage.simple');
  const input = useRef<HTMLInputElement>(null);
  // "Choose files" or "Add more CVs", whichever is shown: focus returns there when the dialog closes.
  const chooser = useRef<HTMLButtonElement>(null);
  // Else the heading: after a save the page moves on to its progress and the drop zone's button is gone.
  const heading = useRef<HTMLHeadingElement>(null);
  const choose = () => input.current?.click();
  const dropZone = view.stage === 'empty' || view.stage === 'waiting';
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h2 ref={heading} tabIndex={-1} className="font-display text-section text-text">
          {t('title')}
        </h2>
        <p className="max-w-[72ch] text-body text-text-2">
          {client ? t('intro', { title: jobTitle, client }) : t('introNoClient', { title: jobTitle })}
        </p>
      </div>
      <input
        ref={input}
        type="file"
        accept={upload.accept}
        multiple
        hidden
        tabIndex={-1}
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          // Cleared, so choosing the same files again fires again.
          event.currentTarget.value = '';
          if (files.length > 0) onFiles(files);
        }}
      />
      <AddApplicantsDialog
        {...upload}
        trigger={null}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (chooser.current ?? heading.current)?.focus();
        }}
      />
      {view.awaitingRubric && (
        <p className="flex flex-wrap items-baseline gap-x-2 text-body text-text">
          {view.stage === 'waiting' && <span>{t('waiting', { count: view.received })}</span>}
          <span>{t('awaitingRubric')}</span>
          <Link href={hrefs.rubric} className="underline underline-offset-3">
            {t('approveGuide')}
          </Link>
        </p>
      )}
      {view.batch && view.stage !== 'empty' && <Batch batch={view.batch} results={hrefs.results} />}
      {dropZone && (
        <div className="flex flex-col gap-3">
          <div
            className="flex flex-col items-center gap-3.5 rounded-card border-2 border-dashed border-border-strong bg-surface px-6 py-14 text-center"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              const files = [...event.dataTransfer.files];
              if (files.length > 0) onFiles(files);
            }}
          >
            <span className="grid size-18 place-items-center rounded-full bg-surface-subtle text-text">
              <UploadIcon className="size-8 stroke-[1.75]" />
            </span>
            <p className="font-display text-title font-bold text-text">{t('drop')}</p>
            <p className="text-body text-text-2">{t('dropHint')}</p>
            <Button ref={chooser} variant="primary" onClick={choose}>
              {t('choose')}
            </Button>
          </div>
          <p className="text-meta text-text-2">
            <Link href={hrefs.sheet} className="text-text underline underline-offset-3">
              {t('fromSheet')}
            </Link>
          </p>
        </div>
      )}
      {view.stage === 'reading' && <Reading view={view} inbox={hrefs.inbox} />}
      {view.stage === 'done' && view.done && (
        <Done view={view} done={view.done} hrefs={hrefs}>
          <Button ref={chooser} onClick={choose}>
            {t('addMore')}
          </Button>
        </Done>
      )}
      {view.stage !== 'done' && <Steps skills={view.skills} />}
    </div>
  );
}

/** The newest save's summary (AIV-P1-284), by the results page's duplicate rule; a "may be" count merges nothing. */
function Batch({ batch, results }: { batch: NonNullable<AddCvsView['batch']>; results: Route }) {
  const t = useTranslations('importPage.simple');
  const link = (chunks: ReactNode) => (
    <Link href={results} className="underline underline-offset-3">
      {chunks}
    </Link>
  );
  return (
    <p className="text-body text-text">
      {t('batch', { people: batch.people, merged: batch.merged })}
      {batch.matched > 0 && t.rich('batchMatched', { matched: batch.matched, results: link })}
    </p>
  );
}

function NeedLook({ count, inbox }: { count: number; inbox: Route }) {
  const t = useTranslations('importPage.simple');
  if (count === 0) return null;
  return (
    <Link href={inbox} className="text-body font-semibold text-text underline underline-offset-3">
      {t('needLook', { count })}
    </Link>
  );
}

function Reading({ view, inbox }: { view: AddCvsView; inbox: Route }) {
  const t = useTranslations('importPage.simple');
  return (
    <>
      <Card className="p-7">
        <div className="flex flex-wrap items-center gap-6">
          <MatchRing
            value={view.percentDone}
            label={t('percentDone', { percent: view.percentDone })}
            unit={t('doneUnit')}
            percentSign={t('percentSign')}
            unavailableLabel={t('percentDone', { percent: view.percentDone })}
          />
          <div className="flex flex-[1_1_300px] flex-col gap-1.5">
            {/* <output> is a polite status: each new count is announced, not every refresh. */}
            <output className="flex flex-col gap-0.5">
              <span className="font-display text-section font-bold text-text">
                {t('reading', { count: view.received })}
              </span>
              <span className="text-body text-text-2">{t('assessedCount', { count: view.assessed })}</span>
            </output>
            <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-surface-subtle">
              <div
                className="h-full rounded-full bg-text transition-[width] duration-120 ease-case motion-reduce:transition-none"
                style={{ width: `${view.percentDone}%` }}
              />
            </div>
            <NeedLook count={view.needLook} inbox={inbox} />
          </div>
        </div>
      </Card>
      {view.justScored.length > 0 && (
        <section aria-labelledby="just-scored" className="flex flex-col gap-2">
          <h3 id="just-scored" className="text-card text-text">
            {t('justScored')}
          </h3>
          <ul className="flex flex-col">
            {view.justScored.map((s) => (
              <li key={s.id} className="flex items-center gap-2.5 border-t border-border py-2 text-body text-text">
                <span className="flex-1">{s.name ?? t('unnamed')}</span>
                <span className="font-bold tabular-nums">{t('match', { value: s.match })}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function Done({
  view,
  done,
  hrefs,
  children,
}: {
  view: AddCvsView;
  done: NonNullable<AddCvsView['done']>;
  hrefs: AddCvsProps['hrefs'];
  /** "Add more CVs". */
  children: ReactNode;
}) {
  const t = useTranslations('importPage.simple');
  const tr = useTranslations('ranking.suggestion');
  const total = BUCKETS.reduce((sum, b) => sum + done.buckets[b.key], 0);
  const tile = { basis: 'observed' as const, basisLabel: t('observed'), notAvailableLabel: t('notYetAvailable') };
  return (
    <div className="flex flex-col gap-5">
      <Card className="p-6">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <p className="font-display text-title font-bold text-text">
              {done.took ? t('done', { count: view.assessed, ...done.took }) : t('doneNone')}
            </p>
            {done.took && <ValueBasis basis="observed" label={t('observed')} />}
          </div>
          {total > 0 && (
            <div className="flex flex-col gap-2">
              {/* A drawn bar, named as one image; the legend says each count in words. */}
              <div
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- spans drawn as one image, not a picture file
                role="img"
                aria-label={t('buckets', { count: total })}
                className="flex h-4.5 gap-0.5 overflow-hidden rounded-full"
              >
                {BUCKETS.map((b) =>
                  done.buckets[b.key] > 0 ? (
                    <span key={b.key} className={b.className} style={{ flex: `${done.buckets[b.key]} 1 0` }} />
                  ) : null,
                )}
              </div>
              <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-meta text-text-2">
                {BUCKETS.map((b) => (
                  <li key={b.key} className="inline-flex items-center gap-1.5">
                    <i aria-hidden="true" className={`size-2.5 rounded-tag ${b.className}`} />
                    {t('bucket', { label: tr(b.key), count: done.buckets[b.key] })}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <NeedLook count={view.needLook} inbox={hrefs.inbox} />
        </div>
      </Card>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        <StatTile label={t('ready')} value={String(done.buckets.interview)} detail={t('readyDetail')} {...tile} />
        <StatTile
          label={t('verifyFirst')}
          value={String(done.buckets.verifyFirst)}
          detail={t('verifyFirstDetail')}
          {...tile}
        />
        <StatTile
          label={t('best')}
          value={done.best ? t('match', { value: done.best.match }) : null}
          detail={done.best ? (done.best.name ?? t('unnamed')) : t('noBest')}
          {...tile}
        />
      </div>
      <div className="flex flex-wrap gap-2.5">
        <Link href={hrefs.results} className={buttonClassName('primary')}>
          {t('seeResults')}
        </Link>
        {children}
      </div>
    </div>
  );
}

function Steps({ skills }: { skills: number | null }) {
  const t = useTranslations('importPage.simple');
  const steps = [skills === null ? t('step1NoGuide') : t('step1', { skills }), t('step2'), t('step3'), t('step4')];
  return (
    <section aria-labelledby="cv-steps" className="flex flex-col gap-2">
      <h3 id="cv-steps" className="text-card text-text">
        {t('steps')}
      </h3>
      <ol className="flex flex-col gap-2">
        {steps.map((step, i) => (
          <li key={step} className="flex items-center gap-2.5 text-body text-text">
            <span
              aria-hidden="true"
              className="grid size-6 flex-none place-items-center rounded-full bg-surface-subtle text-meta font-bold tabular-nums"
            >
              {i + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** loading.tsx: the title, and a card announcing the load. */
export function AddCvsLoading() {
  const t = useTranslations('importPage.simple');
  return (
    <div className="flex flex-col gap-6">
      <h2 className="font-display text-section text-text">{t('title')}</h2>
      <Card loading loadingLabel={t('loading')} />
    </div>
  );
}

/** error.tsx: the page could not be read; the title stays, with a way to try again. */
export function AddCvsFailed({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('importPage.simple');
  return (
    <div className="flex flex-col items-start gap-3">
      <h2 className="font-display text-section text-text">{t('title')}</h2>
      <p role="alert" className="text-body text-text">
        {t('failed')}
      </p>
      <Button onClick={onRetry}>{t('retry')}</Button>
    </div>
  );
}
