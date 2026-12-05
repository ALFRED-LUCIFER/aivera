'use client';
// AIV-P1-266: My desk's action cards, from board S.1 (docs/01-design/artboards/SimpleDesk.dc.html): one card per thing
// that needs the member today, each naming its job with one action. Deviations, each with its reason:
// - no ink card and no highlighter button: the highlighter marks cited evidence only (DESIGN.md), and one primary
//   button per view ("Add CVs" in the header), so every card's action is a secondary button;
// - the figure uses the title type token (28 px), not 52 px: the type scale has no larger step;
// - "Invite all N" opens the job's ranking with the shared choose-for-interview preview open for those people
//   (AIV-P1-114): nobody changes stage and nobody is contacted until a person confirms with a reason;
// - "Send a reminder" opens the job's evidence page, where each request's state is shown: no member-triggered reminder
//   exists yet (the follow-up worker reminds on its own, AIV-P1-040);
// - "Send shortlist" opens the shortlist pack, which shares it: the send-shortlist page is AIV-P1-268;
// - the items the old desk kept "Waiting on you" stay as further cards with their old copy and no figure (scoring
//   guides to approve or returned, scorecards, requests not delivered, applications to triage, client decisions and
//   evidence answered), so nothing is lost; "Send again" still opens its inline preview, which sends nothing until the
//   person confirms (AIV-P1-170).

import { useTranslations } from '@credalent/i18n/react';
import { Button, PreviewBanner, StatusBadge, SuccessBanner, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { scorecardHref } from '@/features/interviews/domain/interviews.ts';
import { packHref } from '@/features/ranking/domain/pack.ts';
import type { AnsweredItem, ClientLinkItem, ResendView, YouItem } from '../domain/desk.ts';

/** The ICU `named` select for a candidate who may not be named yet. */
const named = (candidate: string | null) => ({ named: candidate ? 'yes' : 'no', name: candidate ?? '' });

type Action = { href: string; label: string; name?: string } | { onClick: () => void; label: string; name?: string };

function ActionCard({
  figure,
  title,
  context,
  badge,
  action,
}: {
  figure?: number;
  title: string;
  context: string;
  badge?: ReactNode;
  action?: Action | undefined;
}) {
  return (
    <li className="flex flex-[1_1_260px] flex-col gap-1.5 rounded-card border border-border bg-surface p-5 shadow-1">
      {figure !== undefined && <span className="font-display text-title font-bold tabular-nums">{figure}</span>}
      <span className="text-section font-bold">{title}</span>
      <span className="text-text-2">{context}</span>
      {badge}
      {action && (
        <div className="mt-auto pt-2.5">
          {'href' in action ? (
            // The hrefs are built from opaque ids, which typed routes cannot check.
            <Link href={action.href as Route} aria-label={action.name} className={buttonClassName('secondary')}>
              {action.label}
            </Link>
          ) : (
            <Button variant="secondary" aria-label={action.name} onClick={action.onClick}>
              {action.label}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * What needs the member today (AIV-P1-266): the candidates to invite, the evidence waiting on proof and the shortlists
 * to send, then the kept items of AIV-P2-017 in age order, the client decisions received (AIV-P2-015) and the answered
 * evidence requests (AIV-P1-042). An undelivered request's "Send again" opens `resend`'s preview (AIV-P1-170).
 */
export function ActionCards({
  items,
  clients,
  answered,
  resend,
}: {
  items: YouItem[];
  clients: ClientLinkItem[];
  answered: AnsweredItem[];
  resend?: ResendView;
}) {
  const t = useTranslations('desk');
  const shown = items.filter((item) => !(item.kind === 'undelivered' && resend?.sent.includes(item.requestId)));
  const opened = resend?.opened;
  return (
    <section aria-labelledby="needs-you" className="flex flex-col gap-4">
      <h2 id="needs-you" className="sr-only">
        {t('simple.needsYou')}
      </h2>
      {/* Mounted empty from the start: a status region that mounts with its text in it is often not announced. */}
      <SuccessBanner>{resend?.done && t('resend.sent', named(resend.done.candidate))}</SuccessBanner>
      {opened && resend && (
        <PreviewBanner
          key={opened.requestId}
          title={t('resend.title', named(opened.candidate))}
          consequence={t('resend.consequence')}
          confirmLabel={t('sendAgain')}
          pendingLabel={t('resend.pending')}
          cancelLabel={t('resend.cancel')}
          footer={t('resend.footer')}
          errorMessage={t('resend.failed')}
          onConfirm={resend.onConfirm}
          onCancel={resend.onCancel}
        >
          <p className="text-body">{t('resend.job', { job: opened.job })}</p>
          <p className="mt-2 text-meta text-text-2">{t('resend.message')}</p>
          <p className="mt-1 text-body whitespace-pre-wrap">{opened.message}</p>
        </PreviewBanner>
      )}
      {shown.length + clients.length + answered.length > 0 && (
        <ul className="flex flex-wrap gap-4">
          {shown.map((item) => {
            switch (item.kind) {
              case 'interview': {
                const count = item.applicationIds.length;
                const label = t('simple.inviteAll', { count });
                return (
                  <ActionCard
                    key={item.key}
                    figure={count}
                    title={t('simple.interview')}
                    context={item.job}
                    action={{
                      href: `/app/jobs/${item.jobId}/candidates?invite=${item.applicationIds.join(',')}`,
                      label,
                      name: t('simple.inviteAllLabel', { count, job: item.job }),
                    }}
                  />
                );
              }
              case 'proof':
                return (
                  <ActionCard
                    key={item.key}
                    figure={item.count}
                    title={t('simple.proof')}
                    context={t('simple.requested', { days: item.age })}
                    action={{
                      href: `/app/jobs/${item.jobId}/evidence`,
                      label: t('simple.remind'),
                      name: t('simple.remindLabel', { job: item.job }),
                    }}
                  />
                );
              case 'pack':
                return (
                  <ActionCard
                    key={item.key}
                    figure={1}
                    title={t('simple.shortlist')}
                    context={item.client ? t('simple.clientWaiting', { client: item.client }) : item.job}
                    action={{
                      href: packHref(item.jobId, item.packId),
                      label: t('simple.sendShortlist'),
                      name: t('simple.nextLabel', { action: t('simple.sendShortlist'), job: item.job }),
                    }}
                  />
                );
              case 'rubric':
              case 'ownerRubric':
                return (
                  <ActionCard
                    key={item.key}
                    title={t('rubricToApprove')}
                    context={t(item.kind === 'rubric' ? 'rubricContext' : 'ownerRubricContext', {
                      job: item.job,
                      version: item.version,
                    })}
                    badge={
                      item.kind === 'rubric' &&
                      item.returned && <StatusBadge status="needsValidation" label={t('returned')} />
                    }
                    action={{
                      href: `/app/jobs/${item.jobId}/rubric`,
                      label: t('open'),
                      name: t('openLabel', { job: item.job }),
                    }}
                  />
                );
              case 'scorecard': {
                const at = item.scheduledAt ? new Date(item.scheduledAt) : null;
                return (
                  <ActionCard
                    key={item.key}
                    title={t('scorecard', { round: item.round, ...named(item.candidate) })}
                    context={t('scorecardContext', {
                      job: item.job,
                      when: item.today ? 'today' : at ? 'past' : 'none',
                      at: at ?? new Date(0),
                    })}
                    action={{
                      href: scorecardHref(item.interviewId),
                      label: t('open'),
                      name: t('openScorecardLabel', { round: item.round, job: item.job }),
                    }}
                  />
                );
              }
              case 'undelivered':
                return (
                  <ActionCard
                    key={item.key}
                    title={t('undelivered', named(item.candidate))}
                    context={t('undeliveredContext', { job: item.job, failure: item.failure })}
                    action={
                      resend && {
                        onClick: () => resend.onOpen(item),
                        label: t('sendAgain'),
                        name: t('sendAgainLabel', { job: item.job }),
                      }
                    }
                  />
                );
              case 'triage':
                return (
                  <ActionCard
                    key={item.key}
                    figure={item.count}
                    title={t('triage')}
                    context={t('triageContext', { count: item.count })}
                    action={{ href: '/app/inbox', label: t('openInbox') }}
                  />
                );
            }
          })}
          {clients.map((item) => (
            <ActionCard
              key={item.shareId}
              title={t('clientDecisionsFor', { job: item.job })}
              context={t('clientDecisionsFrom', { client: item.client })}
              action={{ href: item.href, label: t('open'), name: t('openPackLabel', { job: item.job }) }}
            />
          ))}
          {answered.map((item) => (
            <ActionCard
              key={item.requestId}
              title={t('answeredBy', named(item.candidate))}
              context={item.job}
              badge={
                item.refused > 0 && (
                  <StatusBadge status="needsValidation" label={t('refusedFiles', { count: item.refused })} />
                )
              }
              action={{ href: item.href, label: t('open'), name: t('openAnswered', named(item.candidate)) }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
