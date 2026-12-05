'use client';

import { useTranslations } from '@credalent/i18n/react';
import {
  Button,
  Checkbox,
  Chip,
  Dialog,
  Input,
  Label,
  SegmentedControl,
  Textarea,
  buttonClassName,
} from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { useId, type ReactNode } from 'react';
import type { BrandingView } from '@/features/branding/domain/branding.ts';
import { jobPageHref } from '@/features/job-header/domain/jobHeader.ts';
import { initials } from '@/features/shell/domain/shell.ts';
import { NOTE_MAX } from '../domain/pack.ts';
import type { SendPage, SendView, ShortlistRow } from '../domain/send.ts';
import { ClientGlance } from './ClientGlance.tsx';
import { ClientPage } from './ClientPage.tsx';
import { PackList } from './PackList.tsx';
import { SentShortlist } from './SentShortlist.tsx';

// AIV-P1-268: "Send the shortlist" in Simple mode, from board S.6 (docs/01-design/artboards/SimplePack.dc.html).
// Deviations, each with its reason:
// - the title is an h2 under the shared job header's h1 and breadcrumb, which the board draws itself;
// - step 1's copy reads "until the client chooses Interview and the candidate accepts the introduction", not "until the
//   client says yes" (AGENTS.md 1.9); each row shows the match as a figure, not the board's 52 px ring (MatchRing has one
//   size), and the suggestion once, as its chip, not also in the line under the name;
// - only Interview and Verify first are listed until "Show everyone", which lists the rest: lower-ranked people stay
//   reachable (AGENTS.md 1.5); the board lists four and has no such control;
// - step 2's recipient is the job's hiring owner, "Hiring owner on this job": no job order or its reference
//   ("From job order FP-2211") is stored on a job yet; a job with none asks for a name and email instead;
// - "Send as" offers only "Secure link": a PDF cannot be revoked or expire (epic #958, "Not in this epic");
// - "Remind … automatically" is in step 2, before sending, as the reminder is stored with the link; the board draws it in
//   the sent card. Where email is off here (OUTBOUND) it is not offered, since no email would follow;
// - the assistant panel and its "Write the note for me" are not drawn: the assistant has no note-writing action yet;
// - after sending, the steps give way to the sent card, with "Send another shortlist" to start a new draft; the board
//   keeps the steps above it. "Earlier shortlists" lists the job's packs, each opening its page to record decisions;
// - "Preview as Huda" opens the client's page (ClientPage.tsx, board S.7) in a dialog drawn from the draft, its answers
//   disabled, not the stored pack's preview page: nothing, not even a pack, exists before "Send".

export function SendShortlist({ page, view, branding }: { page: SendPage; view: SendView; branding: BrandingView }) {
  const t = useTranslations('decisionPack.send');
  const tPack = useTranslations('decisionPack');
  const name = view.recipients[0]?.name.trim() || null;
  const preview = name ? t('preview', { name }) : t('previewNoName');
  const chosen = page.rows.filter((r) => view.ticked.has(r.candidateId));
  const glance = {
    workspace: page.workspace,
    client: page.client ?? name,
    job: page.job,
    answerBy: view.answerBy,
    members: chosen,
    branding,
  };
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h2 className="font-display text-title tracking-tight text-text">
          {page.client ? t('title', { client: page.client }) : t('titleNoClient')}
        </h2>
        <p className="max-w-[72ch] text-body text-text-2">{name ? t('lead', { name }) : t('leadNoName')}</p>
      </div>
      {view.undo === 'undone' && (
        <output className="block rounded-card border border-border bg-surface-subtle p-4 text-body text-text">
          {t('undone')}
        </output>
      )}
      <div className="grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex flex-col gap-4">
          {view.showSent && page.sent ? (
            <SentShortlist page={page} sent={page.sent} view={view} />
          ) : (
            <>
              <Step n={1} title={t('who')}>
                <Candidates rows={page.rows} view={view} jobId={page.jobId} />
              </Step>
              <Step n={2} title={t('recipients')}>
                <Recipients page={page} view={view} name={name} />
              </Step>
              <Step n={3} title={t('line')}>
                <Note view={view} />
              </Step>
              <div className="flex flex-wrap gap-2.5">
                <Button variant="primary" size="large" disabled={!view.canSend} onClick={view.onSend}>
                  {view.pending ? t('sending') : name ? t('send', { name }) : t('sendNoName')}
                </Button>
                <Button size="large" onClick={() => view.onPreview(true)}>
                  {preview}
                </Button>
              </div>
              {view.ticked.size === 0 && page.rows.length > 0 && (
                <p className="text-meta text-text-2">{t('tickSomeone')}</p>
              )}
              {view.error && (
                <div role="alert" className="flex flex-wrap items-center gap-3 text-body text-err-text">
                  {view.error === 'rawData' ? t('rawData') : t('failed')}
                  <Button size="compact" onClick={view.onSend} disabled={!view.canSend}>
                    {t('tryAgain')}
                  </Button>
                </div>
              )}
            </>
          )}
          {page.earlier.length > 0 && (
            <section aria-labelledby="earlier-shortlists" className="flex flex-col gap-2 pt-2">
              <h2 id="earlier-shortlists" className="text-section text-text">
                {t('earlier')}
              </h2>
              <PackList jobId={page.jobId} packs={page.earlier} />
            </section>
          )}
        </div>
        <aside className="flex flex-col gap-2.5 lg:sticky lg:top-4" aria-labelledby="client-sees">
          <span id="client-sees" className="text-meta font-semibold text-text-2">
            {name ? t('sees', { name }) : t('seesNoName')}
          </span>
          <ClientGlance {...glance} />
          <Button size="compact" className="self-start" onClick={() => view.onPreview(true)}>
            {t('openPreview')}
          </Button>
        </aside>
      </div>
      <Dialog
        open={view.previewing}
        onOpenChange={view.onPreview}
        title={preview}
        description={t('previewNote')}
        closeLabel={tPack('share.close')}
        className="max-w-295"
      >
        {/* The client's page itself (AIV-P1-269), drawn from the draft with its answers disabled. */}
        <ClientPage
          choices={null}
          page={{
            workspace: page.workspace,
            accent: branding.accent,
            client: glance.client,
            job: page.job,
            location: page.location,
            applicants: page.applicants,
            answerBy: view.answerBy,
            recruiter: page.sender || null,
            note: view.note.trim() || null,
            members: chosen,
          }}
        />
      </Dialog>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="flex items-start gap-4.5 rounded-card border border-border bg-surface p-5.5 shadow-1"
    >
      <span
        aria-hidden="true"
        className="grid size-8.5 shrink-0 place-items-center rounded-full bg-text font-mono font-bold text-on-action"
      >
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <h3 id={id} className="font-display text-section font-semibold text-text">
          {title}
        </h3>
        {children}
      </div>
    </section>
  );
}

/** Step 1: Interview and Verify first, then everyone on "Show everyone", in rank order. */
function Candidates({ rows, view, jobId }: { rows: ShortlistRow[]; view: SendView; jobId: string }) {
  const t = useTranslations();
  if (rows.length === 0)
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-body text-text-2">{t('decisionPack.send.noneRanked')}</p>
        {/* jobPageHref builds the path from the job id, which typed routes cannot check. */}
        <Link href={jobPageHref(jobId, 'candidates') as Route} className={buttonClassName('secondary')}>
          {t('decisionPack.toRanking')}
        </Link>
      </div>
    );
  const first = rows.filter((r) => r.suggestion === 'interview' || r.suggestion === 'verifyFirst');
  const listed = view.everyone ? rows : first;
  return (
    <>
      <ul className="flex flex-col gap-2">
        {listed.map((r) => (
          <li key={r.candidateId} className="rounded-card border border-border px-3.5 py-1">
            <Checkbox
              className="w-full gap-3.5"
              checked={view.ticked.has(r.candidateId)}
              onChange={(event) => view.onTick(r.candidateId, event.target.checked)}
              label={
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5 gap-y-1 py-2">
                  <span className="font-mono text-section font-bold text-text">
                    {t('ranking.simple.percent', { value: r.match })}
                    <span className="sr-only"> {t('ranking.simple.matchUnit')}</span>
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold text-text">{r.name ?? t('ranking.unnamed')}</span>
                    <span className="text-meta text-text-2">
                      {r.verified === null
                        ? t('decisionPack.send.verifiedNone')
                        : t('decisionPack.send.verified', { percent: r.verified })}
                    </span>
                  </span>
                  <Chip>{t(`ranking.suggestion.${r.suggestion}`)}</Chip>
                </span>
              }
            />
          </li>
        ))}
      </ul>
      {rows.length > first.length && (
        <Button size="compact" className="self-start" aria-expanded={view.everyone} onClick={view.onEveryone}>
          {view.everyone
            ? t('decisionPack.send.showFewer')
            : t('decisionPack.send.showEveryone', { count: rows.length })}
        </Button>
      )}
      <p className="text-meta text-text-2">{t('decisionPack.send.ticked')}</p>
    </>
  );
}

/** Step 2: the hiring owner offered first, more in copy (each their own link), how it goes and the answer-by day. */
function Recipients({ page, view, name }: { page: SendPage; view: SendView; name: string | null }) {
  const t = useTranslations('decisionPack.send');
  const tShare = useTranslations('decisionPack.share');
  const id = useId();
  return (
    <>
      {!page.recipient && <p className="text-body text-text-2">{t('noRecipient')}</p>}
      {view.recipients.map((row, i) => {
        const errors = view.errors[i] ?? {};
        if (row.owner)
          return (
            <div key={row.key} className="flex flex-wrap items-center gap-3.5 rounded-card bg-surface-subtle p-3.5">
              <span
                aria-hidden="true"
                className="grid size-11 place-items-center rounded-full bg-surface font-bold text-text ring-1 ring-border ring-inset"
              >
                {initials(row.name)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-bold text-text">{row.name}</span>
                <span className="text-meta break-all text-text-2">{row.email}</span>
              </span>
              <Chip>{t('fromJob')}</Chip>
            </div>
          );
        const legend = tShare('person', { n: i + 1 });
        return (
          <fieldset key={row.key} className="flex flex-col gap-3 rounded-card border border-border p-3.5">
            <legend className="px-1 text-meta font-semibold text-text-2">{legend}</legend>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-${row.key}-name`}>{tShare('clientName')}</Label>
              <Input
                id={`${id}-${row.key}-name`}
                maxLength={120}
                autoComplete="off"
                aria-invalid={errors.name || undefined}
                aria-describedby={errors.name ? `${id}-${row.key}-name-error` : undefined}
                value={row.name}
                onChange={(event) => view.onRecipientChange(i, 'name', event.target.value)}
              />
              {errors.name && error(`${id}-${row.key}-name-error`, tShare('nameRequired'))}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-${row.key}-email`}>{tShare('clientEmail')}</Label>
              <Input
                id={`${id}-${row.key}-email`}
                type="email"
                maxLength={254}
                autoComplete="off"
                aria-invalid={errors.email ? true : undefined}
                aria-describedby={errors.email ? `${id}-${row.key}-email-error` : undefined}
                value={row.email}
                onChange={(event) => view.onRecipientChange(i, 'email', event.target.value)}
              />
              {errors.email &&
                error(
                  `${id}-${row.key}-email-error`,
                  errors.email === 'duplicate' ? tShare('emailDuplicate') : tShare('emailInvalid'),
                )}
            </div>
            {view.recipients.length > 1 && (
              <Button
                size="compact"
                className="self-start"
                aria-label={tShare('removeFor', { who: legend })}
                onClick={() => view.onRemove(i)}
              >
                {tShare('remove')}
              </Button>
            )}
          </fieldset>
        );
      })}
      {view.onAdd && (
        <Button size="compact" className="self-start" onClick={view.onAdd}>
          {t('addCopy')}
        </Button>
      )}
      <div className="flex flex-wrap items-start gap-x-8 gap-y-4.5">
        <SegmentedControl legend={t('sendAs')} options={[{ value: 'link', label: t('secureLink') }]} value="link" />
        <SegmentedControl
          legend={t('answerBy')}
          options={page.answerBy.map((day) => ({
            value: day,
            label: t('day', { date: new Date(`${day}T12:00:00Z`) }),
          }))}
          value={view.answerBy}
          onValueChange={view.onAnswerBy}
        />
      </div>
      {page.outbound && (
        <Checkbox
          checked={view.remind}
          onChange={(event) => view.onRemind(event.target.checked)}
          label={name ? t('remind', { name }) : t('remindNoName')}
        />
      )}
    </>
  );
}

function error(errorId: string, text: string) {
  return (
    <span id={errorId} className="text-meta text-err-text">
      {text}
    </span>
  );
}

/** Step 3: the pack note, signed by the recruiter at the top of the client's page. */
function Note({ view }: { view: SendView }) {
  const t = useTranslations('decisionPack.send');
  const id = useId();
  return (
    <>
      <Label htmlFor={id} className="sr-only">
        {t('noteLabel')}
      </Label>
      <Textarea
        id={id}
        rows={3}
        className="resize-y"
        aria-describedby={`${id}-hint${view.noteTooLong ? ` ${id}-error` : ''}`}
        aria-invalid={view.noteTooLong || undefined}
        value={view.note}
        onChange={(event) => view.onNote(event.target.value)}
      />
      <span id={`${id}-hint`} className="text-meta text-text-2">
        {t('noteHint')}
      </span>
      {view.noteTooLong && (
        <span id={`${id}-error`} className="text-meta text-err-text">
          {t('noteTooLong', { max: NOTE_MAX })}
        </span>
      )}
    </>
  );
}
