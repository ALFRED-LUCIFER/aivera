import { useTranslations } from '@credalent/i18n/react';
import { Button, buttonClassName, Checkbox, Chip, FilePicker, Input, Label } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { useId, type ReactNode } from 'react';
import { CANDIDATE_HOME } from '@/features/candidate-sign-in/domain/candidateSignIn.ts';
import { signUpHref } from '@/features/candidate-account/domain/signup.ts';
import { badLink, countWord, LOCATION_MAX, type ApplyModel } from '../domain/apply.ts';
import { NAME_MAX } from '@credalent/candidates';

// AIV-P3-008: the apply form, ported from the CApply artboards (docs/01-design/artboards/CApply.dc.html to CApply5):
// one template, with the job's title and its two heaviest competencies as props. Deviations:
// - the Plus tag is a neutral chip, not the highlighter: DESIGN.md keeps the highlighter for cited evidence, and a Plus
//   teaser is not evidence; the teasers show no price and "See an example" links nowhere until the tailored CV exists
//   (AIV-P4-013), and the second teaser waits for portfolio attach (AIV-P4-018);
// - the CV picker is the shared FilePicker, whose progress, status and error lines the artboard does not draw;
// - "Create a free account" shows only to a guest: a signed-in candidate has one;
// - the artboard's header "My applications" button follows the shell's own links (AIV-P1-095);
// - no GitHub login field: the artboard has none, so a repository link is read by its address alone;
// - error and failure lines (words in ink, never colour alone) are not drawn by the artboard;
// - the sent state keeps the breadcrumb and heading but drops the lead, which describes the form it replaces;
// - the email placeholder is "you@mail.example", not the artboard's @example.com (the ops console specs forbid that
//   address in any page's messages);
// - the heading uses the product type token (text-title), not the artboard's 32 px;
// - the sent copy names the job's own competency count in words (the artboard says "six"); a signed-in candidate's email is
//   the verified one and is read-only.

type Props = {
  title: string;
  /** The job's public slug: where Cancel goes back to. */
  slug: string;
  /** The two competencies the job weighs most, with the evidence expected; never their weights. */
  competencies: { name: string; evidenceExpected: string }[];
  signedIn: boolean;
  model: ApplyModel;
};

const card = 'flex flex-col gap-4 rounded-card border border-border bg-surface p-6 shadow-1';
const sectionTitle = 'font-display text-section text-text';

function Message({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="text-meta font-semibold text-text">
      {children}
    </p>
  );
}

/** The breadcrumb and the heading, on the form and on the sent state (the artboard keeps both). */
function Crumbs({ title, slug }: { title: string; slug: string }) {
  const t = useTranslations('candidate.apply');
  return (
    <>
      <nav aria-label={t('breadcrumb')} className="flex gap-1.5 text-meta text-text-2">
        <Link href="/candidates/jobs" className="underline underline-offset-3">
          {t('jobs')}
        </Link>
        <span aria-hidden>{'/'}</span>
        <Link href={`/candidates/jobs/${slug}`} className="underline underline-offset-3">
          {title}
        </Link>
        <span aria-hidden>{'/'}</span>
        <span aria-current="page">{t('applyCrumb')}</span>
      </nav>
      <h1 className="font-display text-title tracking-tight">{t('title', { title })}</h1>
    </>
  );
}

export function ApplyForm({ title, slug, competencies, signedIn, model }: Props) {
  const t = useTranslations('candidate.apply');
  const files = useTranslations('files');
  const id = useId();
  const { values, errors, upload, phase } = model;
  const sending = phase === 'sending';
  const cvError =
    upload.phase === 'error' ? (upload.message === 'notAccepted' ? t('cvNotAccepted') : files(upload.message)) : null;
  const cvStatus =
    upload.phase === 'uploading'
      ? files('uploading', { percent: upload.percent })
      : upload.phase === 'checking'
        ? upload.slow
          ? files('stillChecking')
          : t('cvChecking')
        : upload.phase === 'done'
          ? t('cvUploaded')
          : null;
  return (
    <div className="flex flex-col gap-7">
      <div className="flex max-w-205 flex-col gap-2">
        <Crumbs title={title} slug={slug} />
        <p className="max-w-[66ch] text-body text-text-2">
          {t('lead')}
          {!signedIn && (
            <>
              {' '}
              {t('newHere')}{' '}
              <Link
                href={signUpHref(`/candidates/jobs/${slug}/apply`)}
                className="font-semibold text-text underline underline-offset-3"
              >
                {t('createAccount')}
              </Link>{' '}
              {t('toFollow')}
            </>
          )}
        </p>
      </div>
      {/* Validated in the browser for the messages and again on the server; noValidate so the messages are ours. */}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          model.onSend();
        }}
        className="flex max-w-205 flex-col gap-6"
      >
        {model.failure && (
          <p role="alert" className="text-body font-semibold text-text">
            {t(`errors.${model.failure === 'invalid' ? 'failed' : model.failure}`)}
          </p>
        )}
        <section aria-labelledby={`${id}-about`} className={card}>
          <h2 id={`${id}-about`} className={sectionTitle}>
            {t('about')}
          </h2>
          <div className="flex flex-wrap gap-4">
            <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-1.5">
              <Label htmlFor={`${id}-name`}>{t('fullName')}</Label>
              <Input
                id={`${id}-name`}
                autoComplete="name"
                maxLength={NAME_MAX}
                className="min-h-11"
                aria-required
                aria-invalid={Boolean(errors.fullName) || undefined}
                aria-describedby={errors.fullName ? `${id}-name-error` : undefined}
                value={values.fullName}
                onChange={(e) => model.onChange('fullName', e.target.value)}
              />
              {errors.fullName && <Message id={`${id}-name-error`}>{t(`errors.${errors.fullName}`)}</Message>}
            </div>
            <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-1.5">
              <Label htmlFor={`${id}-email`}>{t('email')}</Label>
              <Input
                id={`${id}-email`}
                type="email"
                autoComplete="email"
                maxLength={254}
                placeholder={t('emailPlaceholder')}
                className="min-h-11"
                aria-required
                aria-invalid={Boolean(errors.email) || undefined}
                aria-describedby={errors.email ? `${id}-email-error` : undefined}
                readOnly={signedIn}
                value={values.email}
                onChange={(e) => model.onChange('email', e.target.value)}
              />
              {errors.email && <Message id={`${id}-email-error`}>{t(`errors.${errors.email}`)}</Message>}
            </div>
            <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-1.5">
              <Label htmlFor={`${id}-location`}>{t('location')}</Label>
              <Input
                id={`${id}-location`}
                autoComplete="address-level2"
                maxLength={LOCATION_MAX}
                placeholder={t('locationPlaceholder')}
                className="min-h-11"
                value={values.location}
                onChange={(e) => model.onChange('location', e.target.value)}
              />
            </div>
          </div>
        </section>
        <section aria-labelledby={`${id}-cv`} className={card}>
          <h2 id={`${id}-cv`} className={sectionTitle}>
            {t('cv')}
          </h2>
          <FilePicker
            label={files('uploadCv')}
            hint={files('limits.cv')}
            accept={model.accept}
            disabled={sending || upload.phase === 'uploading' || upload.phase === 'checking'}
            progress={upload.phase === 'uploading' ? upload.percent : null}
            status={cvStatus}
            error={cvError}
            onSelect={([file]) => file && model.onFile(file)}
          />
          <PlusTeaser text={t('plusCv')} />
        </section>
        <section aria-labelledby={`${id}-work`} className={card}>
          <h2 id={`${id}-work`} className={sectionTitle}>
            {t('work')}
          </h2>
          <p className="text-text-2">{t('workIntro')}</p>
          {competencies.map((competency, index) => (
            <div key={competency.name} className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor={`${id}-link-${index}`}>{competency.name}</Label>
              <Input
                id={`${id}-link-${index}`}
                type="url"
                inputMode="url"
                autoComplete="url"
                maxLength={2048}
                placeholder={t('linkPlaceholder')}
                className="min-h-11"
                aria-invalid={Boolean(errors.workLinks && badLink(values.workLinks[index === 0 ? 0 : 1])) || undefined}
                aria-describedby={`${id}-link-${index}-hint${errors.workLinks && badLink(values.workLinks[index === 0 ? 0 : 1]) ? ` ${id}-links-error` : ''}`}
                value={values.workLinks[index === 0 ? 0 : 1]}
                onChange={(e) => model.onLink(index === 0 ? 0 : 1, e.target.value)}
              />
              <p id={`${id}-link-${index}-hint`} className="text-meta text-text-2">
                {competency.evidenceExpected}
              </p>
            </div>
          ))}
          {errors.workLinks && <Message id={`${id}-links-error`}>{t(`errors.${errors.workLinks}`)}</Message>}
          <PlusTeaser text={t('plusEvidence')} />
        </section>
        <div className="flex flex-col gap-1.5">
          <Checkbox
            className="items-start"
            checked={values.consent}
            aria-invalid={Boolean(errors.consent) || undefined}
            aria-describedby={errors.consent ? `${id}-consent-error` : undefined}
            onChange={(e) => model.onConsent(e.target.checked)}
            label={t('consent')}
          />
          {errors.consent && <Message id={`${id}-consent-error`}>{t(`errors.${errors.consent}`)}</Message>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            variant="primary"
            size="large"
            disabled={sending || upload.phase === 'uploading' || upload.phase === 'checking'}
          >
            {sending ? t('sending') : t('send')}
          </Button>
          <Link href={`/candidates/jobs/${slug}`} className={buttonClassName('ghost', 'large')}>
            {t('cancel')}
          </Link>
        </div>
      </form>
    </div>
  );
}

/** A Plus-only row, shown as a teaser: no price, nothing to press (the shared chip, ink not the highlighter). */
function PlusTeaser({ text }: { text: string }) {
  const t = useTranslations('candidate.apply');
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3">
      <Chip>{t('plus')}</Chip>
      <span>{text}</span>
    </p>
  );
}

/** "Application sent for <job>." and where to follow it (the artboard's second state). */
export function ApplySent({
  title,
  slug,
  competencyCount,
  withoutLinks,
}: {
  title: string;
  slug: string;
  competencyCount: number;
  withoutLinks: boolean;
}) {
  const t = useTranslations('candidate.apply');
  return (
    <div className="flex max-w-205 flex-col gap-4">
      <Crumbs title={title} slug={slug} />
      <output className="flex items-start gap-2.5 rounded-control border border-ok-border bg-ok-bg px-3.5 py-3 font-semibold text-ok-text">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.4}
          aria-hidden
          className="mt-0.5 size-4 flex-none"
        >
          <path d="m5 12.5 4.5 4.5L19 7.5" />
        </svg>
        <span>{t('sent', { title })}</span>
      </output>
      <p className="text-body text-text-2">{t('sentBody', { count: countWord(competencyCount) })}</p>
      {withoutLinks && <p className="text-body text-text-2">{t('sentNoEvidence')}</p>}
      <div>
        <Link href={CANDIDATE_HOME as Route} className={buttonClassName('primary')}>
          {t('myApplications')}
        </Link>
      </div>
    </div>
  );
}
