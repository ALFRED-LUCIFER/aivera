import type { CvStatusView } from '@credalent/evidence';
import type { getTranslations } from '@credalent/i18n';
import { z } from 'zod';

// get_job_progress (AIV-P1-246): how far Credalent is with a job's CVs, in counts only. The output schema names no field
// for a name, an id list, a file or CV text, so nothing about who can leave in it (ADR-021 point 1).

type T = Awaited<ReturnType<typeof getTranslations>>;

export type JobProgress = {
  received: number;
  /** Pending or waiting: "Reading the CV". */
  beingRead: number;
  /** Of those being read, "Waiting for tomorrow's AI allowance". */
  waiting: number;
  /** "Could not be read automatically": a person reads it. */
  unreadable: number;
  /** The parse or the mapping failed: a person retries it in Credalent. */
  failed: number;
  assessed: number;
  stillAssessing: number;
  evidenceStillCollecting: number;
};

type Status = Pick<CvStatusView, 'cv' | 'mappingFailed'>;

/** Where one applicant's CV stands; a mapping that failed for good is failed, whatever the parse said. */
function stateOf({ cv, mappingFailed }: Status) {
  if (mappingFailed !== null || cv?.status === 'failed') return 'failed';
  // `refused`: Azure's content filter refused the CV's text, so a person reads it, as an unreadable one.
  if (cv?.status === 'unreadable' || cv?.status === 'refused') return 'unreadable';
  return cv?.status === 'pending' || cv?.status === 'waiting' ? cv.status : 'other';
}

/** A CV a person must handle: unreadable or failed (the Inbox's "CV needs a look", AIV-P1-267). */
export const needsPerson = (status: Status) => ['unreadable', 'failed'].includes(stateOf(status));

/**
 * The job's progress from its applications, each applicant's CV status (`listCvStatuses`), the assessed count and the
 * pending evidence reads. An applicant with no CV yet counts as still being assessed.
 */
export function countProgress(
  received: number,
  statuses: readonly Status[],
  assessed: number,
  evidenceStillCollecting: number,
): JobProgress {
  const states = statuses.map(stateOf);
  const of = (state: ReturnType<typeof stateOf>) => states.filter((s) => s === state).length;
  const [waiting, unreadable, failed] = [of('waiting'), of('unreadable'), of('failed')];
  return {
    received,
    beingRead: waiting + of('pending'),
    waiting,
    unreadable,
    failed,
    assessed,
    // A reassessment can count someone both assessed and failed; never below zero.
    stillAssessing: Math.max(0, received - assessed - unreadable - failed),
    evidenceStillCollecting,
  };
}

const count = z.object({ value: z.number().int().nonnegative(), basis: z.literal('observed') });

export const getJobProgressInput = z.strictObject({ jobId: z.uuid() });
export const getJobProgressOutput = z.object({
  received: count,
  beingRead: count,
  waiting: count,
  unreadable: count,
  failed: count,
  assessed: count,
  stillAssessing: count,
  evidenceStillCollecting: count,
  link: z.url(),
  summary: z.string(),
});

const observed = (value: number) => ({ value, basis: 'observed' as const });

/** The counts, each observed (AGENTS.md 1.7), and the sentence; CVs a person must handle link the job's page. */
export function getJobProgressResult(t: T, link: string, p: JobProgress): z.input<typeof getJobProgressOutput> {
  const counts = Object.fromEntries(Object.entries(p).map(([key, value]) => [key, observed(value)])) as Record<
    keyof JobProgress,
    ReturnType<typeof observed>
  >;
  return { ...counts, link, summary: progressText(t, link, p) };
}

function progressText(t: T, link: string, p: JobProgress): string {
  if (p.received === 0) return t('mcp.progress.none');
  if (p.assessed >= p.received && p.evidenceStillCollecting === 0)
    return t('mcp.progress.allAssessed', { count: p.received });
  const parts = [
    t('mcp.progress.assessed', { count: p.assessed }),
    p.stillAssessing > 0 &&
      [
        t('mcp.progress.stillAssessing', { count: p.stillAssessing }),
        // Of those still being assessed, never more of them (a reassessment can count one both ways).
        p.waiting > 0 && t('mcp.progress.waiting', { count: Math.min(p.waiting, p.stillAssessing) }),
      ]
        .filter(Boolean)
        .join(' '),
    p.unreadable > 0 && t('mcp.progress.unreadable', { count: p.unreadable }),
    p.failed > 0 && t('mcp.progress.failed', { count: p.failed }),
  ].filter(Boolean);
  const needPerson = p.unreadable + p.failed;
  return [
    `${t('mcp.progress.received', { count: p.received })} ${parts.join(', ')}.`,
    p.evidenceStillCollecting > 0 && t('mcp.progress.collecting', { count: p.evidenceStillCollecting }),
    needPerson > 0 && t('mcp.progress.needPerson', { count: needPerson, link }),
  ]
    .filter(Boolean)
    .join('\n');
}
