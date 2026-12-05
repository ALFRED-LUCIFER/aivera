'use client';

import { FEEDBACK_MAX } from '@credalent/decisions';
import { useTranslations } from '@credalent/i18n/react';
import { BrandStrip, BrandTile, Button, Label, MatchRing, SegmentedControl, Textarea } from '@credalent/ui';
import Image from 'next/image';
import { useId, type ReactNode } from 'react';
import { initials } from '@/features/shell/domain/shell.ts';
import { emptyJoin, PAGE_CHOICES, type ClientPage as Page } from '../domain/client.ts';
import type { ClientChoicesView } from '../domain/pack.ts';
import type { ShortlistMember } from '../domain/send.ts';
import { JoinFields } from './JoinFields.tsx';

// AIV-P1-269: the client's shortlist page in Simple mode, from board S.7 (docs/01-design/artboards/SimpleClient.dc.html),
// drawn only from the view stored with the link. Deviations, each with its reason:
// - the header is the workspace's accent band (ADR-016, 4.5:1 text on every accent) with its initials tile: the
//   uploaded logo is served to signed-in members only. "Answer by" is left out for links shared before AIV-P1-268;
// - the cards' Interview / Not now / Question is a radio group per person (one Tab stop, arrow keys), not three toggle
//   buttons; Question opens a required field for the question, the board draws no field;
// - each card's verified share is words ("72% verified"), not the five-segment meter, so it is never the only signal;
//   strengths say "proven" or "from the CV" in words, with no icon colour;
// - "Side by side" bars are ink, not the accent, and each carries its figure;
// - "What the numbers mean" says what owner decision 1 says (a CV's word without proof counts zero; verified is what a
//   second, independent source confirmed); "Contact details and full CVs open after you choose Interview" becomes "are
//   shared only after you choose Interview and the candidate agrees to the introduction" (AGENTS.md 1.9);
// - the footer drops "replies to questions within a working day" and "in touch today": promises the product cannot keep;
// - the footer's three progress marks are left out: "{n} of 3 decided" says it in words;
// - the answers are the shared SegmentedControl, 40 px segments in a row with a visible legend ("Your answer for
//   Priya Nair"), not the board's three 44 px buttons in a grid: the shared radio group (one Tab stop, arrow keys) and
//   a group needs its name;
// - the "Recommended" badge, the first card's outline, the match ring and the "Side by side" bars are ink, not the
//   accent: ink carries scores and selection (DESIGN.md); the accent stays on the header band (ADR-016). The strength
//   and gap icons are left out: each line says "proven", "from the CV" or "below what the job needs" in words;
// - type maps to tokens: the 38 px headline is the 28 px title, card names the 18 px section size;
// - the board's people are the repo's cast (personas.md, epic #958): Nadia Farouk is Layla Haddad, Leila is Huda,
//   Tyson Paul is Daniel Novak;
// - with `choices` null (the recruiter's "Preview as Huda", AIV-P1-268), the answers are drawn disabled and nothing
//   sends. A decided pack's link shows the shared pack instead (ClientPack.tsx).

export function ClientPage({
  page,
  choices,
}: {
  page: Page;
  /** Null in the recruiter's preview: the answers are drawn, disabled, and nothing sends. */
  choices: ClientChoicesView | null;
}) {
  const t = useTranslations('clientPack.simple');
  const tr = useTranslations();
  const count = page.members.length;
  const readOnly = !choices || choices.sentAt !== null || choices.pending;
  // Inside the recruiter's preview dialog the page is not the document: no banner or main landmark of its own.
  const Header = choices ? 'header' : 'div';
  const Main = choices ? 'main' : 'div';
  const alertId = useId();
  // "Send my answers to Layla": the recruiter's first name, as the board says it.
  const firstName = page.recruiter?.split(' ')[0] ?? null;
  return (
    <div className="flex min-h-full flex-col bg-bg text-text">
      <BrandStrip accent={page.accent}>
        <Header className="flex flex-wrap items-center gap-3.5 px-[clamp(20px,4vw,56px)] py-5.5">
          <span className="rounded-control ring-2 ring-on-accent">
            <BrandTile
              size="md"
              label={tr('branding.logo.alt', { name: page.workspace })}
              initials={initials(page.workspace)}
              logoSrc={null}
              accent={page.accent}
            />
          </span>
          <span className="flex flex-col">
            <span className="text-section font-bold">{page.workspace}</span>
            {page.client && <span className="text-meta">{t('shortlistFor', { client: page.client })}</span>}
          </span>
          {page.answerBy && (
            <span className="ms-auto text-body">{t('answerBy', { date: new Date(`${page.answerBy}T12:00:00Z`) })}</span>
          )}
        </Header>
      </BrandStrip>
      <Main className="mx-auto flex w-full max-w-295 flex-1 flex-col gap-7 px-[clamp(20px,4vw,56px)] pt-9 pb-10">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="flex max-w-160 flex-col gap-2">
            <span className="text-body text-text-2">
              {page.location ? t('jobAt', { job: page.job, location: page.location }) : page.job}
            </span>
            <h1 className="font-display text-title text-text">
              {page.applicants === null
                ? t('headingNoApplicants', { count })
                : t('heading', { count, applicants: page.applicants })}
            </h1>
          </div>
          {page.note && (
            <section
              aria-label={t('noteLabel')}
              className="flex max-w-105 items-start gap-3 rounded-card border border-border bg-surface px-4.5 py-4"
            >
              {page.recruiter && (
                <span
                  aria-hidden="true"
                  className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-subtle font-bold"
                >
                  {initials(page.recruiter)}
                </span>
              )}
              <p className="text-body">
                <b>{page.recruiter ? t('recruiter', { name: page.recruiter }) : t('recruiterNoName')}</b>
                <br />
                <span className="whitespace-pre-line">{page.note}</span>
              </p>
            </section>
          )}
        </div>
        <ol className="grid gap-4.5 md:grid-cols-3">
          {page.members.map((m, i) => (
            <li key={m.candidateId} className="flex">
              <Card member={m} index={i} choices={choices} readOnly={readOnly} alertId={alertId} />
            </li>
          ))}
        </ol>
        <section className="grid gap-7 rounded-card border border-border bg-surface p-5.5 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h2 className="font-display text-section font-semibold">{t('sideBySide')}</h2>
            {page.members.map((m) => (
              <div
                key={m.candidateId}
                className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_3rem] items-center gap-3"
              >
                <span className="font-semibold">{m.name ?? tr('ranking.unnamed')}</span>
                <span aria-hidden="true" className="h-3.5 rounded-full bg-surface-subtle">
                  <span className="block h-3.5 rounded-full bg-text" style={{ width: `${m.match}%` }} />
                </span>
                <span className="font-mono font-bold">{tr('ranking.simple.percent', { value: m.match })}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-2.5 text-body text-text-2">
            <h2 className="font-display text-section font-semibold text-text">{t('meaning')}</h2>
            <p>{t.rich('match', { skills: page.members[0]?.atLevel.of ?? 0, b: term })}</p>
            <p>{t.rich('verified', { b: term })}</p>
            <p>{t('contact')}</p>
          </div>
        </section>
        <p className="flex items-center justify-center gap-2 text-meta text-text-2">
          <Image src="/brand/credalent-mark.png" alt="" width={14} height={14} className="rounded-xs" />
          {t('prepared')}
        </p>
      </Main>
      {choices && (
        <footer className="sticky bottom-0 flex flex-wrap items-center gap-4 border-t border-border bg-surface px-[clamp(20px,4vw,56px)] py-3.5 shadow-pop">
          <b className="font-mono">{t('decided', { decided: choices.decided, count })}</b>
          {choices.sentAt ? (
            <output className="ms-auto font-bold">
              {page.recruiter ? t('sent', { name: page.recruiter }) : t('sentNoName')}
            </output>
          ) : (
            <Button
              variant="primary"
              size="large"
              className="ms-auto"
              disabled={choices.pending}
              onClick={choices.onSend}
            >
              {choices.pending
                ? tr('clientPack.sending')
                : firstName
                  ? t('send', { name: firstName })
                  : t('sendNoName')}
            </Button>
          )}
          <p id={alertId} role="alert" className="basis-full text-meta text-err-text empty:hidden">
            {choices.error
              ? tr(`clientPack.error.${choices.error}`)
              : choices.missing.length > 0
                ? t('missing', { decided: choices.decided, count })
                : choices.needsText.length > 0
                  ? t('questionRequired')
                  : null}
          </p>
        </footer>
      )}
    </div>
  );
}

const term = (chunks: ReactNode) => <b className="text-text">{chunks}</b>;

function Card({
  member: m,
  index,
  choices,
  readOnly,
  alertId,
}: {
  member: ShortlistMember;
  index: number;
  choices: ClientChoicesView | null;
  readOnly: boolean;
  /** The footer's message, which says what a send still needs. */
  alertId: string;
}) {
  const t = useTranslations('clientPack.simple');
  const tr = useTranslations();
  const id = useId();
  const name = m.name ?? tr('ranking.unnamed');
  const chosen = choices?.choices[m.candidateId];
  const missing = choices?.missing.includes(m.candidateId) ?? false;
  const noText = choices?.needsText.includes(m.candidateId) ?? false;
  return (
    <article
      aria-labelledby={`${id}-name`}
      className={`flex w-full flex-col gap-4 rounded-card border border-border bg-surface p-5.5 ${index === 0 ? 'ring-2 ring-text' : ''}`}
    >
      <span
        className={`self-start rounded-full px-2.5 py-0.5 font-mono text-meta font-bold ${index === 0 ? 'bg-text text-on-action' : 'bg-surface-subtle text-text'}`}
      >
        {index === 0 ? t('recommended') : t('option', { n: index + 1 })}
      </span>
      <div className="flex items-center gap-4.5">
        <MatchRing
          value={m.match}
          label={t('matchLabel', { match: m.match })}
          unit={tr('ranking.simple.matchUnit')}
          percentSign={tr('ranking.simple.percentSign')}
          unavailableLabel={tr('ranking.notYetAvailable')}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id={`${id}-name`} className="font-display text-section font-bold">
            {name}
          </h2>
          <span className="text-meta text-text-2">
            {m.verified === null ? t('verifiedNone') : t('verifiedShare', { percent: m.verified })}
          </span>
          <span className="text-meta text-text-2">{t('atLevel', { met: m.atLevel.met, of: m.atLevel.of })}</span>
        </div>
      </div>
      {(m.strengths.length > 0 || m.gap) && (
        <ul className="flex flex-col gap-2 text-body">
          {m.strengths.map((s) => (
            <li key={s.name}>{t(s.source === 'proven' ? 'proven' : 'fromCv', { name: s.name })}</li>
          ))}
          {m.gap && <li>{t('gap', { name: m.gap })}</li>}
        </ul>
      )}
      <div className="mt-auto flex flex-col gap-2">
        <SegmentedControl
          legend={t('legend', { name })}
          options={PAGE_CHOICES.map((value) => ({ value, label: t(`choices.${value}`) }))}
          value={chosen ?? ''}
          disabled={readOnly}
          onValueChange={(value) => choices?.onChoose(m.candidateId, value as (typeof PAGE_CHOICES)[number])}
          aria-invalid={missing}
          {...(missing && { 'aria-describedby': alertId })}
        />
        {chosen === 'question' && (
          <>
            <Label htmlFor={`${id}-question`}>{t('question', { name })}</Label>
            <Textarea
              id={`${id}-question`}
              rows={2}
              maxLength={FEEDBACK_MAX}
              required
              readOnly={readOnly}
              aria-invalid={noText || undefined}
              aria-describedby={noText ? `${id}-question-error` : undefined}
              value={choices?.feedback[m.candidateId] ?? ''}
              onChange={(event) => choices?.onFeedback(m.candidateId, event.target.value)}
            />
            {noText && (
              <span id={`${id}-question-error`} className="text-meta text-err-text">
                {t('questionRequired')}
              </span>
            )}
          </>
        )}
        {chosen === 'interview' && choices && (
          <JoinFields
            name={name}
            join={choices.joins[m.candidateId] ?? emptyJoin()}
            sent={choices.sentJoins[m.candidateId]}
            readOnly={readOnly}
            onChange={(join) => choices.onJoin(m.candidateId, join)}
          />
        )}
      </div>
    </article>
  );
}
