import type { ReactNode } from 'react';
import { INTERVIEW_MINUTES, type InterviewInvitationData } from '../../domain/email.ts';
import { DetailTable, EmailLayout, Heading, Required, requiredText, Text, type LayoutCopy } from './components.tsx';
import type { TemplateContext } from './render.ts';

// The candidate's interview invitation (AIV-P2-090), HTML and plain text: the Round 2 invitation draft of the "Job:
// message candidates" artboard (docs/01-design/artboards/Message.dc.html) in the shared email layout (ELayout).
// Deviations:
// - no "Choose a time" button: the recruiter picked the slot (owner decision, 27 Nov 2026), so a "When" row and
//   "Reply to this email if this time does not suit you" stand in its place; that reply is what the candidate may need
//   to do, so it carries the highlighter (DESIGN.md);
// - "The hiring team would like to meet you", not "The hiring owner": a job may have no hiring owner;
// - the Round row reads the round's plan name ("Round 2, evidence defence"), and the evidence-defence line "Round 2 is
//   a conversation about your own work, not a test" is left out: a round may be any format. "Expect questions on"
//   lists the competencies the interview tests by name, not the candidate's own projects;
// - no workspace logo or "Powered by Credalent": workspace branding of emails is AIV-P2-078.

export function interviewInvitation(data: InterviewInvitationData, { t, layout }: TemplateContext) {
  const { dir } = layout;
  const k = 'emails.interviewInvitation';
  const copy: LayoutCopy = {
    ...layout,
    title: t(`${k}.subject`, { jobTitle: data.jobTitle }),
    preheader: t(`${k}.preheader`, { jobTitle: data.jobTitle }),
  };
  const heading = t(`${k}.heading`, { round: data.round });
  const greeting = data.firstName ? t(`${k}.greeting`, { name: data.firstName }) : t(`${k}.greetingUnnamed`);
  const intro = t(`${k}.intro`, { jobTitle: data.jobTitle, round: data.round });
  const rows: [string, string][] = [
    [t(`${k}.round`), data.roundName ?? t(`${k}.roundNumber`, { n: data.round })],
    [t(`${k}.with`), data.interviewer],
    [t(`${k}.when`), t(`${k}.whenValue`, { at: data.scheduledAt })],
    [t(`${k}.length`), t(`${k}.lengthValue`, { minutes: INTERVIEW_MINUTES })],
  ];
  const expect = data.competencies.length > 0 ? t(`${k}.expect`, { list: data.competencies.join(', ') }) : null;

  const element = (
    <EmailLayout copy={copy}>
      <Heading dir={dir}>{heading}</Heading>
      <Text dir={dir}>{greeting}</Text>
      <Text dir={dir}>{intro}</Text>
      <DetailTable dir={dir} rows={rows} />
      {expect && <Text dir={dir}>{expect}</Text>}
      <Text dir={dir}>{t.rich(`${k}.reply`, { hl: (chunks: ReactNode) => <Required>{chunks}</Required> })}</Text>
    </EmailLayout>
  );

  const text = [
    ...(layout.devBand ? [layout.devBand, ''] : []),
    layout.sentBy,
    '',
    heading.toUpperCase(),
    '',
    greeting,
    '',
    intro,
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    ...(expect ? [expect, ''] : []),
    t.markup(`${k}.reply`, { hl: requiredText }),
  ];
  return { subject: copy.title, element, text };
}
