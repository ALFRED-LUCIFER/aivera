'use client';
// Deviation (AIV-P1-165 §15): copy follows the plain-words pass ("scoring guide", "evidence score", provenance in
// plain words, "N of 100"), not the artboard's terms.

import { useTranslations } from '@credalent/i18n/react';
import {
  Button,
  buttonClassName,
  Checkbox,
  Chip,
  ClockIcon,
  Dialog,
  DialogClose,
  FilePicker,
  PeopleIcon,
  RadioGroup,
  SuccessBanner,
  UploadIcon,
} from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { useId, type ComponentProps, type ReactNode } from 'react';
import {
  RIGHT_TO_PROCESS_KEY,
  SOURCE_OPTIONS,
  type AddApplicantsResult,
  type CheckCvsResult,
  type CvCheck,
  type CvRow,
  type summariseCheck,
} from '../domain/addApplicants.ts';

// AIV-P1-019, AIV-P1-165: "Add CVs" (source, several CVs per pick). No artboard draws this dialog: the Import artboard
// only names the "Upload CVs" card that opens it. Built from the shared Dialog, RadioGroup and FilePicker (whose control
// is the CApply artboard's "Upload CV"). Deviations, since there is nothing to port:
// - each file is listed by its name with its own result (waiting, uploading, checking, ready, not added and why, added);
//   the Candidates tab's applicant list (AIV-P1-086) shows the new rows behind it;
// - past 200 per save, the rest of the pick is left out and one line says how many and why;
// - AIV-P1-111: an uploading row has its own progress bar (hidden from screen readers: one polite status line gives the
//   totals); a row that could not be used has a "Remove" button, and focus moves to the next one, or to the list;
// - after a save, with nothing new waiting, the one primary button is "Go to ranking".
// AIV-P1-104: the confirmation checkbox above the add button, from the Import artboard's "Check before adding" footer. Not
// built from that artboard (AIV-P1-102 builds the check): its Consent column ("Consent recorded", "Consent not yet
// given"), the summary clause "1 has not given consent yet" and the footnote "People without consent are added but not
// assessed until they agree" are dropped, because nobody is held back one by one. The button says "Add N CVs", the
// action's one name (AIV-P1-165), for the artboard's "Add N people to this job".
// AIV-P1-102: the artboard's "Check before adding" panel, ported into this dialog (its heading, summary line and the
// "Duplicates and submissions" cells as chips beside each file). Deviations:
// - per file, not a table per person: AIV-P1-165 lists each file by its name with its own result, so each row carries
//   its own check, and a CV of a person listed above reads "Duplicate merged"; "Showing 5 of 46" is dropped (the
//   dialog scrolls the whole list);
// - Person is the file name, and the name on the record only for someone already in Credalent; "Work found" is
//   dropped: a CV is read (its name, contact and work links) only after it is added under its confirmation
//   (AIV-P1-104), so before that only the same CV file is known to be the same person (AIV-P1-025);
// - Source is dropped: one save has one source, chosen above; Consent is dropped as AIV-P1-104 above says;
// - the heading and summary sit below the file list, beside the confirmation, rather than above a table;
// - "Already on this job" is added: the same CV again adds a source to that application rather than a person;
// - the confirmation line keeps "Go to ranking" (AIV-P1-165) for the artboard's "Go to Evidence", and says "scoring
//   guide" for "rubric" (the plain-words pass);
// - AIV-P1-284: the summary reads "46 people · 2 merged in this batch." for "46 people after merging 2 duplicates.",
//   and adds that people already in this workspace by name or contact are flagged once the CVs are read: before then
//   only the same file is known (above), and Add CVs and the results page show the matches after.

export type AddApplicantsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** '' until the recruiter chooses: there is no default source. */
  source: string;
  onSourceChange: (source: string) => void;
  accept: string;
  onSelectCvs: (files: File[]) => void;
  rows: CvRow[];
  /** How many files of the last pick were left out by the 200 per save. */
  over: number;
  readyCount: number;
  /** Rows not yet added, and those of them that could not be used, for the status line (AIV-P1-111). */
  unsavedCount: number;
  failedCount: number;
  /** The check before adding over the rows not yet added (AIV-P1-102). */
  check: ReturnType<typeof summariseCheck>;
  /** Some ready CV is still being checked: it cannot be added yet. */
  checking: boolean;
  checkError: Exclude<CheckCvsResult, { ok: true }>['error'] | null;
  /** Drops a row that could not be used. */
  onRemove: (key: string) => void;
  /** Sends again a row whose upload did not finish; the other rows stay as they are (AIV-P1-267). */
  onRetry: (key: string) => void;
  /** The job's title, named in the confirmation line. */
  jobTitle: string;
  confirmed: boolean;
  onConfirmedChange: (confirmed: boolean) => void;
  canSubmit: boolean;
  pending: boolean;
  result: AddApplicantsResult | null;
  /** The save threw; the CVs and source stay. A key under `access`. */
  failure: 'saveFailed' | 'saveForbidden' | null;
  onSubmit: () => void;
  /** Set once a save added CVs and nothing new waits: "Go to ranking" becomes the primary button. */
  rankingHref: string | null;
  /**
   * The job's spreadsheet import (AIV-P1-103), offered from here: "Add CVs" is the action's one entry (AIV-P1-165).
   * Left out on the CV upload link's page (AIV-P1-231), which adds CVs only.
   */
  sheetHref?: string | undefined;
  /**
   * The button that opens the dialog; by default "Add CVs" with the Rubric artboard's upload arrow. Null: none, the page
   * opens it with the files already chosen (Add CVs in Simple mode, AIV-P1-267), and says where focus returns.
   */
  trigger?: ReactNode;
  onCloseAutoFocus?: ComponentProps<typeof Dialog>['onCloseAutoFocus'];
};

/** Status colour always travels with an icon and words (DESIGN.md): the FilePicker's error icon. */
const errorIcon = (
  <svg
    aria-hidden="true"
    viewBox="0 0 16 16"
    className="size-4 shrink-0"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
  >
    <circle cx="8" cy="8" r="6.25" />
    <path d="M8 4.75v3.75M8 10.75v.5" strokeLinecap="round" />
  </svg>
);

export function AddApplicantsDialog(props: AddApplicantsDialogProps) {
  const t = useTranslations('addApplicants');
  const tf = useTranslations('files');
  const ta = useTranslations('access');
  const tc = useTranslations();
  const hintId = useId();
  const { result, rows } = props;
  const refusal = result && !result.ok ? result.error : props.checkError;
  const error = props.failure
    ? ta(props.failure)
    : refusal
      ? refusal === 'jobNotFound' ||
        refusal === 'confirmationRequired' ||
        refusal === 'alreadyAdded' ||
        refusal === 'linkExpired'
        ? t(refusal)
        : tf(refusal)
      : null;
  const { check } = props;
  const hint = !props.source ? t('sourceHint') : !props.confirmed ? t('confirmHint') : null;
  const rowText = ({ name, upload, added }: CvRow) =>
    added
      ? t(`row.${added}`, { name })
      : upload.phase === 'uploading'
        ? t('row.uploading', { name, percent: upload.percent })
        : upload.phase === 'checking'
          ? t(upload.slow ? 'row.slow' : 'row.checking', { name })
          : upload.phase === 'error'
            ? t('row.error', { name, reason: tf(upload.message) })
            : t(`row.${upload.phase}`, { name });
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t('title')}
      description={t('description')}
      closeLabel={t('close')}
      trigger={
        props.trigger === undefined ? (
          <Button>
            <UploadIcon />
            {t('open')}
          </Button>
        ) : (
          props.trigger
        )
      }
      {...(props.onCloseAutoFocus && { onCloseAutoFocus: props.onCloseAutoFocus })}
    >
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSubmit();
        }}
      >
        <RadioGroup
          legend={t('source')}
          name="source"
          required
          options={SOURCE_OPTIONS.map((value) => ({ value, label: t(`sources.${value}`) }))}
          value={props.source}
          onValueChange={props.onSourceChange}
        />
        <div className="flex flex-col gap-3">
          <FilePicker
            label={t('choose')}
            hint={t('limits')}
            accept={props.accept}
            multiple
            onSelect={props.onSelectCvs}
            disabled={props.pending}
          />
          {props.sheetHref && (
            <p className="text-meta text-text-2">
              <Link href={props.sheetHref as Route} className="text-text underline underline-offset-3">
                {t('fromSheet')}
              </Link>
            </p>
          )}
          {rows.length > 0 && (
            <>
              {/* <output> carries the status role: the count is announced, not every percent of every row. */}
              <output className="text-meta text-text-2">
                {props.unsavedCount > 0 &&
                  t('status', { ready: props.readyCount, total: props.unsavedCount, failed: props.failedCount })}
              </output>
              <ul
                tabIndex={-1}
                aria-label={t('files', { count: rows.length })}
                // No scroll box of its own: the dialog scrolls, and it holds focusable controls (axe scrollable-region-focusable).
                className="flex flex-col gap-1 text-body text-text"
              >
                {rows.map((row) => (
                  <li key={row.key} className="flex flex-col gap-1">
                    <span
                      className={`flex items-center gap-1.5 break-all ${row.upload.phase === 'error' ? 'text-err-text' : ''}`}
                    >
                      {row.upload.phase === 'error' && errorIcon}
                      {rowText(row)}
                      {row.check && !row.added && <CheckFlags check={row.check} repeat={check.repeats.has(row.key)} />}
                      {row.upload.phase === 'error' && row.upload.message === 'failed' && !row.added && (
                        <Button
                          className="ms-auto shrink-0"
                          aria-label={t('retry', { name: row.name })}
                          onClick={() => props.onRetry(row.key)}
                        >
                          {t('retryShort')}
                        </Button>
                      )}
                      {row.upload.phase === 'error' && !row.added && (
                        <Button
                          data-remove
                          className={`shrink-0 ${row.upload.message === 'failed' ? '' : 'ms-auto'}`}
                          aria-label={t('remove', { name: row.name })}
                          onClick={(event) => {
                            // Focus goes to the next Remove button, or to the list; with the last row gone, to the dialog (AIV-P1-111).
                            const list = event.currentTarget.closest('ul');
                            const all = [...(list?.querySelectorAll<HTMLElement>('[data-remove]') ?? [])];
                            const next =
                              all[all.indexOf(event.currentTarget) + 1] ??
                              (rows.length > 1 ? list : event.currentTarget.closest<HTMLElement>('[role="dialog"]'));
                            props.onRemove(row.key);
                            next?.focus();
                          }}
                        >
                          {t('removeShort')}
                        </Button>
                      )}
                    </span>
                    {row.upload.phase === 'uploading' && (
                      <progress
                        aria-hidden="true"
                        value={row.upload.percent}
                        max={100}
                        className="h-1 w-full max-w-80 accent-text"
                      />
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {props.over > 0 && (
            <p role="alert" className="flex items-center gap-1.5 text-meta font-semibold text-err-text">
              {errorIcon}
              {t('over', { count: props.over })}
            </p>
          )}
        </div>
        {(check.files > 0 || props.checking) && <CheckSummary check={check} checking={props.checking} />}
        {error && (
          <p role="alert" className="flex items-center gap-1.5 text-meta font-semibold text-err-text">
            {errorIcon}
            {error}
          </p>
        )}
        <SuccessBanner>
          {result?.ok &&
            t('added', { count: result.applications.filter((a) => a.created).length, title: props.jobTitle })}
        </SuccessBanner>
        <div className="flex flex-col gap-1">
          <Checkbox
            checked={props.confirmed}
            onChange={(event) => props.onConfirmedChange(event.target.checked)}
            disabled={props.pending}
            label={tc(RIGHT_TO_PROCESS_KEY, { title: props.jobTitle })}
          />
          {hint && (
            <p id={hintId} className="text-meta text-text-2">
              {hint}
            </p>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose asChild>
            <Button>{t('done')}</Button>
          </DialogClose>
          {props.rankingHref ? (
            <DialogClose asChild>
              <Link href={props.rankingHref as Route} className={buttonClassName('primary')}>
                {t('goToRanking')}
              </Link>
            </DialogClose>
          ) : (
            <Button
              type="submit"
              variant="primary"
              disabled={!props.canSubmit}
              aria-busy={props.pending || undefined}
              aria-describedby={hint ? hintId : undefined}
            >
              {t('submit', { count: props.readyCount })}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

/** The check's heading and summary line (AIV-P1-102), or that it is still checking. */
export function CheckSummary({ check, checking }: { check: ReturnType<typeof summariseCheck>; checking: boolean }) {
  const t = useTranslations('addApplicants.check');
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3 id={id} className="text-card text-text">
        {t('title', { count: check.files })}
      </h3>
      <p className="text-body text-text-2">
        {checking
          ? t('checking')
          : t('summary', { people: check.people, merged: check.merged, submitted: check.submitted })}
      </p>
    </section>
  );
}

/** One file's check (AIV-P1-102): each flag a word, a status colour always with its icon (DESIGN.md); a warning, never a block. */
export function CheckFlags({ check, repeat }: { check: CvCheck; repeat: boolean }) {
  const t = useTranslations('addApplicants.check');
  const placed = check.onJob || check.alsoIn.length > 0 || check.submitted !== null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {check.name && <span className="font-semibold">{check.name}</span>}
      {(repeat || (check.known && !placed)) && <Chip>{t('duplicate')}</Chip>}
      {!repeat && !check.known && <Chip>{t('new')}</Chip>}
      {check.onJob && <Chip>{t('onJob')}</Chip>}
      {check.alsoIn.map((title) => (
        <Chip key={title} tone="info" icon={<PeopleIcon />}>
          {t('alsoIn', { title })}
        </Chip>
      ))}
      {check.submitted && (
        <Chip tone="warn" icon={<ClockIcon />}>
          {t('submitted', { client: check.submitted.client, at: check.submitted.at })}
        </Chip>
      )}
    </span>
  );
}
