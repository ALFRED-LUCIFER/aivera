import {
  includedByDefault as included,
  type Finding,
  type ProposalNote,
  type SummaryStatus,
} from '@credalent/interviews';
import { z } from 'zod';

// The meeting-summary panel on the interview page (AIV-P1-115, AIV-P2-097) as the server hands it to the browser.
// Pure. The rules (the 60,000-character bound, which finding fills which rating, who may act) are the interviews
// module's.

export type SummaryProposal = {
  competencyId: string;
  name: string;
  finding: Finding;
  /** The summary's own words the finding cites; null when the summary does not cover the competency. */
  excerpt: string | null;
  /** A stored transcript's excerpt: its line's offset into the call (AIV-P2-101); null otherwise. */
  atMs: number | null;
  /** Why a stored transcript's finding fills nothing: led by the interviewer, or unclear; null otherwise. */
  note: ProposalNote | null;
};

/** The panel's data: `summary` null before anything was pasted. Never the summary's text. */
export type SummaryPanel = {
  interviewId: string;
  /** Whether this member may mark a proposal helpful or correct it (not interviewers, AIV-P1-126); the server decides. */
  canRateAi: boolean;
  summary: {
    summaryId: string;
    status: SummaryStatus;
    unusual: boolean;
    proposals: SummaryProposal[];
    /** Competencies the interviewer has rated, ids only: a recruiter's panel unticks them (AIV-P2-106). */
    rated: string[];
  } | null;
};

/** What a panel action answers: the panel as it is now, or why nothing happened (a key of `interviewSummary.errors`). */
export type SummaryOutcome = { panel: SummaryPanel } | { error: SummaryErrorKey };

export const SUMMARY_ERROR_KEYS = [
  'summary_empty',
  'summary_too_long',
  'summary_pending',
  'interview_not_held',
  'scorecard_submitted',
  'scorecard_closed',
  'competency_rated',
  'no_transcription_consent',
  'transcript_empty',
  'transcript_too_long',
  'transcript_purged',
  'summary_pending',
  'failed',
] as const;
export type SummaryErrorKey = (typeof SUMMARY_ERROR_KEYS)[number];

/** A refusal's code as a message key; anything the panel has no words for reads "That did not go through". */
export const errorKey = (code: string): SummaryErrorKey =>
  (SUMMARY_ERROR_KEYS as readonly string[]).includes(code) ? (code as SummaryErrorKey) : 'failed';

/**
 * The competencies ticked when the proposals first show: each one the summary covers that does not lower the evidence,
 * unless the interviewer has already rated it in the draft (`rated`; the interviews module's rule).
 */
export const includedByDefault = (proposals: readonly SummaryProposal[], rated: ReadonlySet<string>) =>
  proposals.filter((p) => included(p, rated.has(p.competencyId))).map((p) => p.competencyId);

/**
 * A WebVTT transcript (Teams, Zoom and Meet export one) as plain speaker text: the `WEBVTT` header, NOTE, STYLE and
 * REGION blocks, cue numbers and timing lines dropped, voice tags kept as "Speaker: words", other tags removed and the
 * four escapes WebVTT defines read back.
 */
export function vttToText(vtt: string): string {
  const blocks = vtt
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/);
  return blocks
    .flatMap((block) => {
      const lines = block.split('\n').filter((line) => line.trim() !== '');
      const timing = lines.findIndex((line) => line.includes('-->'));
      // Not a cue: the header, a NOTE, STYLE or REGION block.
      if (timing === -1) return [];
      return lines.slice(timing + 1).map((line) =>
        line
          .replace(/<v(?:\.[^\s>]*)?\s+([^>]*)>/g, '$1: ')
          .replace(/<[^>]*>/g, '')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&nbsp;/g, ' ')
          .replace(/&amp;/g, '&')
          .trim(),
      );
    })
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * The largest transcript file read, only so a huge file cannot freeze the tab: a WebVTT export is mostly cue ids,
 * timings and voice tags, so an hour-long call's file runs past 240 KB while its text fits 60,000 characters, which
 * `summaryTextSchema` checks on the text itself.
 */
export const TRANSCRIPT_MAX_BYTES = 2_000_000;

// What the browser sends, checked again in the interviews module (AGENTS.md 3.7). The text's bound is the module's
// `summaryTextSchema`; here it is only kept from being unbounded.
export const submitInput = z.strictObject({ interviewId: z.uuid(), text: z.string().max(250_000) });
export const fillInput = z.strictObject({
  interviewId: z.uuid(),
  summaryId: z.uuid(),
  competencyIds: z.array(z.uuid()).min(1).max(50),
});
export const declineInput = z.strictObject({ interviewId: z.uuid(), summaryId: z.uuid() });
