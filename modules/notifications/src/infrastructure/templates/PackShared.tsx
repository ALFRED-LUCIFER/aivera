import type { ReactNode } from 'react';
import type { PackReminderData, PackSharedData } from '../../domain/email.ts';
import {
  Button,
  Callout,
  CopyLink,
  EmailLayout,
  Heading,
  Required,
  requiredText,
  StatusLine,
  Text,
  type LayoutCopy,
} from './components.tsx';
import type { TemplateContext } from './render.ts';

// The "Email: Shortlist ready for a decision" artboard (docs/01-design/artboards/EPack.dc.html), HTML and plain text, to
// the client a recruiter shared a decision pack with (AIV-P2-013). Deviations: the artboard's example from the leading
// candidate's evidence ("412 of 460 commits") is left out, so no candidate's evidence leaves in an email; the link's
// expiry is added, highlighted as what the recipient must act before (DESIGN.md); the footer's reason names a shared
// shortlist, not workspace membership (the client has no account).

export function packShared(data: PackSharedData, { t, layout, sender }: TemplateContext) {
  const { dir } = layout;
  const k = 'emails.packShared';
  const copy: LayoutCopy = {
    ...layout,
    title: t(`${k}.subject`, { jobTitle: data.jobTitle }),
    preheader: t(`${k}.preheader`, { count: data.count }),
  };
  const status = t(`${k}.status`);
  const detail = t(`${k}.detail`);
  const heading = t(`${k}.heading`);
  const intro = t(`${k}.intro`, {
    sender: sender.name,
    workspace: sender.workspace,
    count: data.count,
    jobTitle: data.jobTitle,
  });
  const body = t(`${k}.body`, { competencies: data.competencies });
  const callout = t(`${k}.callout`);
  const button = t(`${k}.button`);

  const element = (
    <EmailLayout copy={copy}>
      <StatusLine dir={dir} status="returned" label={status} detail={detail} />
      <Heading dir={dir}>{heading}</Heading>
      <Text dir={dir}>{intro}</Text>
      <Text dir={dir}>{body}</Text>
      <Text dir={dir}>
        {t.rich(`${k}.expires`, {
          expiresAt: data.expiresAt,
          hl: (chunks: ReactNode) => <Required>{chunks}</Required>,
        })}
      </Text>
      <Callout dir={dir}>{callout}</Callout>
      <Button dir={dir} href={data.link}>
        {button}
      </Button>
      <CopyLink dir={dir} label={layout.copyLinkLabel} href={data.link} />
    </EmailLayout>
  );

  const text = [
    ...(layout.devBand ? [layout.devBand, ''] : []),
    layout.sentBy,
    '',
    `${status} · ${detail}`,
    '',
    heading.toUpperCase(),
    '',
    intro,
    '',
    body,
    '',
    t.markup(`${k}.expires`, { expiresAt: data.expiresAt, hl: requiredText }),
    '',
    `${layout.noteLabel} ${callout}`,
    '',
    `${button}:`,
    data.link,
  ];
  return { subject: copy.title, element, text };
}

/** An answer-by day as a date to format: noon UTC, so every time zone within ±11 hours reads the same calendar day. */
const calendarDay = (isoDate: string) => new Date(`${isoDate}T12:00:00Z`);

// AIV-P1-268: the one automatic reminder of a shortlist with no answer by its date. No artboard draws it; it follows
// ELayout and EPack (the shortlist email above), with the highlighter on what the client must do: answer by the date.
// It names the job and the workspace, never a candidate (AGENTS.md 1.2).
export function packReminder(data: PackReminderData, { t, layout, sender }: TemplateContext) {
  const { dir } = layout;
  const k = 'emails.packReminder';
  const answerBy = calendarDay(data.answerBy);
  const copy: LayoutCopy = {
    ...layout,
    title: t(`${k}.subject`, { jobTitle: data.jobTitle }),
    preheader: t(`${k}.preheader`, { workspace: sender.workspace }),
  };
  const status = t(`${k}.status`);
  const detail = t('emails.packShared.detail');
  const heading = t(`${k}.heading`);
  const intro = t(`${k}.intro`, { sender: sender.name, workspace: sender.workspace, jobTitle: data.jobTitle });
  const callout = t('emails.packShared.callout');
  const button = t('emails.packShared.button');

  const element = (
    <EmailLayout copy={copy}>
      <StatusLine dir={dir} status="returned" label={status} detail={detail} />
      <Heading dir={dir}>{heading}</Heading>
      <Text dir={dir}>{intro}</Text>
      <Text dir={dir}>
        {t.rich(`${k}.answer`, { answerBy, hl: (chunks: ReactNode) => <Required>{chunks}</Required> })}
      </Text>
      <Callout dir={dir}>{callout}</Callout>
      <Button dir={dir} href={data.link}>
        {button}
      </Button>
      <CopyLink dir={dir} label={layout.copyLinkLabel} href={data.link} />
    </EmailLayout>
  );

  const text = [
    ...(layout.devBand ? [layout.devBand, ''] : []),
    layout.sentBy,
    '',
    `${status} · ${detail}`,
    '',
    heading.toUpperCase(),
    '',
    intro,
    '',
    t.markup(`${k}.answer`, { answerBy, hl: requiredText }),
    '',
    `${layout.noteLabel} ${callout}`,
    '',
    `${button}:`,
    data.link,
  ];
  return { subject: copy.title, element, text };
}
