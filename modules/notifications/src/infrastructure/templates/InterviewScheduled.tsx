import { buildIcs } from '../../domain/calendar.ts';
import { INTERVIEW_MINUTES, type InterviewScheduledData } from '../../domain/email.ts';
import { Button, Callout, CopyLink, DetailTable, EmailLayout, Heading, Text, type LayoutCopy } from './components.tsx';
import type { TemplateContext } from './render.ts';

// The interviewer's email when an interview time is confirmed (AIV-P2-091), HTML, plain text and `interview.ics`, in
// the member-email pattern of the "Email: Scorecard reminder" artboard (docs/01-design/artboards/EScore.dc.html):
// heading, who is writing, the facts, a note, "Open the scorecard" with its copy link, the member footer.
// Deviations: no "Due today" status line (nothing is due yet); the competency list is left out (the scorecard page lists
// them); the facts are the Round / When / Length rows of the candidate's invitation. It names no candidate, in the
// subject, the body or the calendar file: a calendar file leaves Credalent (synced, delegated, shared), and the
// interviewer sees the candidate on the scorecard page after signing in (AGENTS.md 1.2).

export function interviewScheduled(data: InterviewScheduledData, { t, layout, sender }: TemplateContext) {
  const { dir } = layout;
  const k = 'emails.interviewScheduled';
  const rowKey = 'emails.interviewInvitation';
  const copy: LayoutCopy = {
    ...layout,
    title: t(`${k}.subject`, { round: data.round, jobTitle: data.jobTitle, at: data.scheduledAt }),
    preheader: t(`${k}.preheader`),
  };
  const heading = t(`${k}.heading`, { jobTitle: data.jobTitle });
  const intro = t(`${k}.intro`, { sender: sender.name, workspace: sender.workspace });
  const rows: [string, string][] = [
    [t(`${rowKey}.round`), data.roundName ?? t(`${rowKey}.roundNumber`, { n: data.round })],
    [t(`${rowKey}.when`), t(`${rowKey}.whenValue`, { at: data.scheduledAt })],
    [t(`${rowKey}.length`), t(`${rowKey}.lengthValue`, { minutes: INTERVIEW_MINUTES })],
  ];
  const callout = t(`${k}.callout`);
  const button = t(`${k}.button`);

  const element = (
    <EmailLayout copy={copy}>
      <Heading dir={dir}>{heading}</Heading>
      <Text dir={dir}>{intro}</Text>
      <DetailTable dir={dir} rows={rows} />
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
    heading.toUpperCase(),
    '',
    intro,
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    `${layout.noteLabel} ${callout}`,
    '',
    `${button}:`,
    data.link,
  ];

  const ics = buildIcs({
    uid: `${data.interviewId}@credalent`,
    sequence: data.sequence,
    stamp: data.bookedAt,
    start: data.scheduledAt,
    minutes: INTERVIEW_MINUTES,
    summary: t(`${k}.calendarSummary`, { round: data.round, jobTitle: data.jobTitle }),
    url: data.link,
    description: t(`${k}.calendarDescription`, { link: data.link }),
  });
  return {
    subject: copy.title,
    element,
    text,
    attachments: [{ name: 'interview.ics', contentType: 'text/calendar' as const, content: ics }],
  };
}
