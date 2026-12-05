'use client';

import { useFormatter, useTranslations } from '@credalent/i18n/react';
import { Button, Checkbox, EvidenceHighlight, FilePicker, Input, Label, SuccessBanner, Textarea } from '@credalent/ui';
import Image from 'next/image';
import Link from 'next/link';
import { useId, type ReactNode } from 'react';
import { firstNameOf } from '@/features/evidence-requests/domain/request.ts';
import type { PortalView as Page } from '@credalent/evidence';
import { NOTE_MAX, type ItemState, type PortalModel, type SentModel } from '../domain/portal.ts';

// AIV-P1-041: the candidate upload page, ported from the Portal artboard (docs/01-design/artboards/Portal.dc.html).
// Deviations:
// - each item's heading is its rubric competency's name and its guidance one line for every item: the request stores
//   the claim and its competency, not the artboard's per-item title ("Your Gulf Arabic evaluation set") or advice;
// - the claim is shown as it was recorded on the request, so it can read as recruiter wording ("States they built…");
// - the checkbox is the shared Checkbox (16 px, centred), not the artboard's 18 px box aligned to the first line;
// - the upload's progress, status and errors, and the save and error lines, are not drawn: they follow FilePicker and
//   DESIGN.md (status colour with an icon and a word);
// - the lead drops "This takes about two minutes" and says "for Senior AI Engineer", not "for the … role", and the
//   confidentiality note says "this job": the product's voice rules (packages/i18n/test/copy.test.ts) forbid both;
// - no workspace branding: the artboard draws none; it belongs to the workspace-branding ticket;
// - the recruiter's preview (AIV-P1-038) adds a preview note, disables the fields and has no Send or Save;
// - a link already answered opens `PortalSent` (AIV-P1-042), which the artboard does not draw: the confidentiality
//   note's "you can ask for it to be deleted" needs a place to ask, so it offers only "Delete what I sent";
// - a GitHub profile the CV lists that Credalent could not read is its own item (AIV-P1-210), in the artboard's item
//   layout: its title, the profile as "What you told us:", a note in place of the guidance, the link field and the
//   interview choice. It has no file upload: the ticket asks for a repository link;
// - "Your GitHub login" (AIV-P1-187), which the artboard does not draw, is the last item in the same layout when the
//   authorship cap holds a CV-profile repository down: one 44 px field with its label and the refusal line. What she
//   confirms is her own claim: it lifts no cap;
// - "A short note on how you did it (optional)" (AIV-P1-286), which the artboard does not draw (its guidance promises
//   one), sits between the link field and the upload, with its limit and that it is read as her own account; the
//   listed-profile item has none: it asks for a repository.

/** The artboard's 760 px column with fluid gutters. */
const column = 'mx-auto w-full max-w-190 px-[clamp(20px,4vw,40px)]';

const logo = 'flex items-center gap-2.5 font-display text-[20px] font-bold tracking-[-0.01em] text-text';

/**
 * The page's frame: the header with the logo and, once a link opened, the request's job. In the recruiter's preview it
 * sits inside the app's own page: no second `main`, no full-screen height.
 */
export function PortalFrame({
  header,
  preview,
  children,
}: {
  header?: string;
  preview?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations();
  const Main = preview ? 'div' : 'main';
  const mark = (
    <>
      <Image
        src="/brand/credalent-mark.png"
        alt=""
        width={34}
        height={34}
        className="rounded-[9px] ring-1 ring-border-strong"
      />
      {t('shell.wordmark')}
    </>
  );
  return (
    <div
      className={`flex flex-col bg-bg text-text ${preview ? 'overflow-hidden rounded-card border border-border' : 'min-h-screen'}`}
    >
      <header className="border-b border-border bg-surface">
        <div className={`${column} flex items-center justify-between gap-4 py-3.5`}>
          {/* In the preview the logo is not a link: the recruiter stays on their page. */}
          {preview ? (
            <span className={logo}>{mark}</span>
          ) : (
            <Link href="/" className={`${logo} rounded-control no-underline`}>
              {mark}
            </Link>
          )}
          {header && <span className="text-meta text-text-2">{header}</span>}
        </div>
      </header>
      <Main className={`${column} flex flex-col gap-6 pt-[clamp(28px,5vw,56px)] pb-16`}>{children}</Main>
    </div>
  );
}

/** A link that opens nothing: expired, unknown, used up, or too many tries. No name of anyone or of the job. */
export function PortalGone({ message }: { message: string }) {
  const t = useTranslations('portal');
  return (
    <PortalFrame>
      <h1 className="font-display text-[clamp(28px,4vw,36px)] leading-[1.15] font-bold tracking-[-0.02em] text-balance">
        {t('pageTitle')}
      </h1>
      <p className="max-w-[62ch] text-[16px] leading-6 text-text-2">{message}</p>
    </PortalFrame>
  );
}

export function PortalPage({ page, model }: { page: Page; model: PortalModel }) {
  const t = useTranslations('portal');
  const firstName = firstNameOf(page.candidateName) ?? '';
  const named = firstName ? 'yes' : 'no';
  const sent = model.phase === 'sent';
  return (
    <PortalFrame header={t('header', { jobTitle: page.jobTitle })} preview={model.preview}>
      {model.preview && (
        <p className="rounded-card border border-info-border bg-info-bg p-3 text-meta text-info-text">
          {t('previewNote', { named, firstName })}
        </p>
      )}
      <div className="flex flex-col gap-2.5">
        <h1 className="font-display text-[clamp(28px,4vw,36px)] leading-[1.15] font-bold tracking-[-0.02em] text-balance">
          {t('heading', { named, firstName, count: page.items.length + (page.confirmLogin ? 1 : 0) })}
        </h1>
        <p className="max-w-[62ch] text-[16px] leading-6 text-text-2">{t('lead', { jobTitle: page.jobTitle })}</p>
      </div>
      {!sent && (
        <form
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            model.onSend();
          }}
        >
          {page.items.map((item, i) => {
            const state = model.items[item.competencyId];
            return state ? <Item key={item.competencyId} n={i + 1} item={item} state={state} model={model} /> : null;
          })}
          {page.confirmLogin && <LoginItem n={page.items.length + 1} model={model} />}
          <p className="flex items-start gap-2.5 rounded-[10px] border border-border bg-surface-subtle px-3.5 py-3 text-meta text-text-2">
            <InfoIcon />
            <span>{t('confidential')}</span>
          </p>
          {!model.preview && <Actions model={model} />}
        </form>
      )}
      {/* Mounted with the page: a status region that mounts with its text already in it is often not announced. */}
      <SuccessBanner>{sent && t('done', { named, firstName, jobTitle: page.jobTitle })}</SuccessBanner>
      {sent && <p className="max-w-[62ch] text-text-2">{t('doneNext')}</p>}
    </PortalFrame>
  );
}

/**
 * A link whose request was answered (AIV-P1-042): what was sent has gone to the hiring team, and the candidate may ask
 * for it to be deleted, confirmed first. Nothing of what was sent is shown again. With no answers left it was deleted.
 */
export function PortalSent({ page, model }: { page: Page; model: SentModel }) {
  const t = useTranslations('portal');
  const { phase } = model;
  const deleted = phase === 'deleted' || page.answers.length === 0;
  const problem = phase === 'failed' || phase === 'limited' || phase === 'gone';
  return (
    <PortalFrame header={t('header', { jobTitle: page.jobTitle })}>
      <div className="flex flex-col gap-2.5">
        <h1 className="font-display text-[clamp(28px,4vw,36px)] leading-[1.15] font-bold tracking-[-0.02em] text-balance">
          {t('sentHeading')}
        </h1>
        <p className="max-w-[62ch] text-[16px] leading-6 text-text-2">{t('sentLead', { jobTitle: page.jobTitle })}</p>
      </div>
      {!deleted && (
        <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-6 shadow-1">
          <p className="max-w-[62ch]">{t('deleteLead', { jobTitle: page.jobTitle })}</p>
          {phase === 'confirming' || phase === 'deleting' ? (
            <fieldset className="flex flex-col gap-3">
              <legend className="mb-3 font-semibold">{t('deleteConfirm')}</legend>
              <div className="flex flex-wrap gap-2">
                {/* Not `disabled` while busy, so focus stays on the button; the hook makes a second press a no-op. */}
                <Button
                  variant="primary"
                  size="large"
                  aria-busy={phase === 'deleting' || undefined}
                  onClick={model.onConfirm}
                >
                  {phase === 'deleting' ? t('deleting') : t('deleteYes')}
                </Button>
                <Button variant="ghost" size="large" onClick={model.onCancel}>
                  {t('deleteNo')}
                </Button>
              </div>
            </fieldset>
          ) : (
            <div>
              <Button variant="secondary" size="large" onClick={model.onAsk}>
                {t('delete')}
              </Button>
            </div>
          )}
          <output className="block text-meta empty:hidden">
            {problem && (
              <span className="flex items-start gap-1.5 text-err-text">
                <InfoIcon />
                {t(phase)}
              </span>
            )}
          </output>
        </div>
      )}
      {/* Mounted with the page: a status region that mounts with its text already in it is often not announced. */}
      <SuccessBanner>{deleted && t('deleted')}</SuccessBanner>
    </PortalFrame>
  );
}

function Item({
  n,
  item,
  state,
  model,
}: {
  n: number;
  item: Page['items'][number];
  state: ItemState;
  model: PortalModel;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const id = useId();
  const disabled = model.preview;
  const { upload } = state;
  const status =
    upload.phase === 'uploading'
      ? t('files.uploading', { percent: upload.percent })
      : upload.phase === 'checking'
        ? t(upload.slow ? 'files.stillChecking' : 'portal.checking')
        : state.fileId
          ? t('portal.uploaded')
          : null;
  const error = state.tooLarge ? t('portal.tooLarge') : upload.phase === 'error' ? t(`files.${upload.message}`) : null;
  const claim = item.listedProfile ? t('portal.listedProfile.claim', { login: item.claim }) : item.claim;
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3.5 rounded-card border border-border bg-surface p-6 shadow-1"
    >
      <h2 id={`${id}-title`} className="font-display text-section text-text">
        {/* A claim on two competencies is one item naming both (AIV-P1-172). */}
        {item.listedProfile
          ? t('portal.listedProfile.title', { n })
          : item.names.length
            ? t('portal.item', { n, name: format.list(item.names, { type: 'conjunction' }) })
            : t('portal.itemUnnamed', { n })}
      </h2>
      <p>
        <span className="text-text-2">{t('portal.toldUs')}</span>{' '}
        <EvidenceHighlight
          text={claim}
          citations={[{ start: 0, end: claim.length, sourceId: item.itemId }]}
          markLabel={t('portal.claimMark')}
        />
      </p>
      <p className="text-text-2">{t(item.listedProfile ? 'portal.listedProfile.note' : 'portal.guidance')}</p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-link`}>{t('portal.link')}</Label>
        <Input
          id={`${id}-link`}
          type="url"
          inputMode="url"
          autoComplete="url"
          maxLength={2048}
          placeholder={t('portal.linkPlaceholder')}
          className="min-h-11"
          disabled={disabled}
          value={state.link}
          onChange={(event) => model.onLink(item.competencyId, event.target.value)}
        />
      </div>
      {!item.listedProfile && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-note`}>{t('portal.note')}</Label>
          <Textarea
            id={`${id}-note`}
            rows={3}
            maxLength={NOTE_MAX}
            aria-describedby={`${id}-note-hint`}
            disabled={disabled}
            value={state.note}
            onChange={(event) => model.onNote(item.competencyId, event.target.value)}
          />
          <p id={`${id}-note-hint`} className="text-meta text-text-2">
            {t('portal.noteHint')}
          </p>
        </div>
      )}
      {!item.listedProfile && (
        <FilePicker
          label={t('files.upload')}
          hint={t('files.limits.evidence')}
          accept={model.accept}
          disabled={disabled || upload.phase === 'uploading' || upload.phase === 'checking'}
          progress={upload.phase === 'uploading' ? upload.percent : null}
          status={status}
          error={error}
          onSelect={([file]) => file && model.onFile(item.competencyId, file)}
        />
      )}
      <Checkbox
        className="min-h-11 border-t border-border pt-2.5"
        label={t('portal.interview')}
        disabled={disabled}
        checked={state.interview}
        onChange={(event) => model.onInterview(item.competencyId, event.target.checked)}
      />
    </section>
  );
}

/** "Your GitHub login" (AIV-P1-187): the login her CV's GitHub profile belongs to, as she confirms it. */
function LoginItem({ n, model }: { n: number; model: PortalModel }) {
  const t = useTranslations('portal.login');
  const id = useId();
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3.5 rounded-card border border-border bg-surface p-6 shadow-1"
    >
      <h2 id={`${id}-title`} className="font-display text-section text-text">
        {t('title', { n })}
      </h2>
      <p className="text-text-2">{t('note')}</p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-login`}>{t('label')}</Label>
        <Input
          id={`${id}-login`}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={100}
          className="min-h-11"
          disabled={model.preview}
          value={model.login}
          aria-invalid={model.loginError || undefined}
          aria-describedby={model.loginError ? `${id}-error` : undefined}
          onChange={(event) => model.onLogin(event.target.value)}
        />
        {model.loginError && (
          <span id={`${id}-error`} className="flex items-start gap-1.5 text-meta text-err-text">
            <InfoIcon />
            {t('invalid')}
          </span>
        )}
      </div>
    </section>
  );
}

function Actions({ model }: { model: PortalModel }) {
  const t = useTranslations('portal');
  const { phase } = model;
  const problem =
    phase === 'incomplete' || phase === 'invalid' || phase === 'failed' || phase === 'limited' || phase === 'gone';
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {/* Not `disabled` while busy, so focus stays on the button; the hook makes a second press a no-op. */}
        <Button type="submit" variant="primary" size="large" aria-busy={phase === 'sending' || undefined}>
          {phase === 'sending' ? t('sending') : t('send')}
        </Button>
        <Button variant="ghost" size="large" aria-busy={phase === 'saving' || undefined} onClick={model.onSave}>
          {phase === 'saving' ? t('saving') : t('save')}
        </Button>
      </div>
      <output className="block text-meta text-text-2 empty:hidden">
        {phase === 'saved' && t('saved')}
        {phase === 'answered' && t('answered')}
        {problem && (
          <span className="flex items-start gap-1.5 text-err-text">
            <InfoIcon />
            {t(phase)}
          </span>
        )}
      </output>
    </div>
  );
}

function InfoIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="mt-px size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.5" />
    </svg>
  );
}
