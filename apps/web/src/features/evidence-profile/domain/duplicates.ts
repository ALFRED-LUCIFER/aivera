import type { DuplicateFlag, DuplicateResolution, SourceDescription, SourceKind } from '@credalent/evidence';
import { z } from 'zod';
import { profileHref } from './profile.ts';

// AIV-P1-133: "Also submitted by another applicant" on the evidence cards, citing the other applicant's source. Pure:
// the service reads, this shapes. A flag changes no score, rank, stage or contact (AGENTS.md 1.5). Types only from
// @credalent/evidence: the dialog takes this file to the browser, and the module's values pull in server code.

/** The three reasons, in the dialog's order; duplicates.test.ts proves they are the module's `DUPLICATE_RESOLUTIONS`. */
export const RESOLUTIONS = [
  'shared_group_project',
  'same_template',
  'needs_follow_up',
] as const satisfies readonly DuplicateResolution[];

/**
 * One flag on a card: the other applicant's source by kind, label, name and date. `href` is their profile for this job
 * when they applied to it, null otherwise; `resolution` is a person's reading, null while open.
 */
export type DuplicateNote = {
  flagId: string;
  kind: SourceKind;
  label: string;
  /** Null only if the person record is gone. */
  name: string | null;
  capturedAt: Date;
  href: string | null;
  resolution: DuplicateResolution | null;
};

/**
 * The candidate's notes by their own flagged source id. A flag whose other source is not described (another workspace,
 * or gone) is left out: nothing is cited that cannot be named.
 */
export function duplicateNotes(
  candidateId: string,
  jobId: string,
  flags: readonly DuplicateFlag[],
  described: readonly SourceDescription[],
  names: ReadonlyMap<string, string | null>,
  /** The people who applied to this job: only their profile for it is linked. */
  applied: ReadonlySet<string>,
): Map<string, DuplicateNote[]> {
  const byId = new Map(described.map((s) => [s.id, s]));
  const notes = new Map<string, DuplicateNote[]>();
  for (const flag of flags) {
    const [own, other] =
      flag.candidateId === candidateId ? [flag.sourceId, flag.otherSourceId] : [flag.otherSourceId, flag.sourceId];
    const source = byId.get(other);
    if (!source) continue;
    notes.set(own, [
      ...(notes.get(own) ?? []),
      {
        flagId: flag.id,
        kind: source.kind,
        label: source.label,
        name: names.get(source.candidateId) ?? null,
        capturedAt: source.capturedAt,
        href: applied.has(source.candidateId) ? profileHref(source.candidateId, jobId) : null,
        resolution: flag.resolution,
      },
    ]);
  }
  return notes;
}

/** A confirmed resolution, by opaque id; the server action validates it with the same schema (AGENTS.md 3.7). */
export const resolveDuplicateSchema = z.strictObject({
  flagId: z.uuid(),
  resolution: z.enum(RESOLUTIONS),
});

export type ResolveDuplicateResult = { ok: boolean };

/** The "Resolve" dialog, one open at a time; the controller hook builds it and the component only renders it. */
export type DuplicateView = {
  /** The flag whose dialog is open, or null. */
  flagId: string | null;
  onOpenChange: (flagId: string, open: boolean) => void;
  resolution: DuplicateResolution | null;
  onResolutionChange: (resolution: DuplicateResolution) => void;
  pending: boolean;
  /** The last confirm was refused or failed: nothing was changed. */
  failed: boolean;
  onConfirm: () => void;
};
