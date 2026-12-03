// The only public surface of @credalent/candidates (ADR-002).
import type { EventDefinition } from '@credalent/db/outbox';
import type { WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import type { DuplicateReport, MergePreview } from '../application/merge.ts';
import type { AddNoteInput } from '../application/notes.ts';
import type { CorrectNameInput, FindOrCreatePersonInput, FindOrCreatePersonResult } from '../application/people.ts';
import type { Note } from '../domain/note.ts';
import type { Identifier, Person } from '../domain/person.ts';

export {
  CandidateError,
  IDENTIFIER_TYPES,
  MERGE_REASON_MAX,
  NAME_MAX,
  PERSONAL_DATA_FIELDS,
  UNNAMED_APPLICANT,
} from '../domain/person.ts';
export type { CandidateErrorCode, Identifier, IdentifierType, Person } from '../domain/person.ts';
export type { LikelyReason } from '../domain/duplicates.ts';
export { NOTE_MAX } from '../domain/note.ts';
export type { Note } from '../domain/note.ts';
export type { AddNoteInput } from '../application/notes.ts';
export type { CorrectNameInput, FindOrCreatePersonInput, FindOrCreatePersonResult } from '../application/people.ts';
export type { DuplicateReport, MergePreview, PersonMergeSummary } from '../application/merge.ts';

/**
 * Written to `candidates.outbox` in the transaction that creates a person, and sent to the `candidates` queue.
 * Strict and opaque ids only: an email or a name in the payload is refused (AGENTS.md 1.2, 3.1). The envelope
 * (`Envelope` from `@credalent/db`) carries the workspace id and the time.
 */
export const PersonCreatedV1 = {
  type: 'PersonCreated.v1',
  payload: z.strictObject({ personId: z.uuid() }),
} satisfies EventDefinition<{ personId: string }>;

/**
 * Every call takes the request context from `WorkspacesContract.withWorkspace` and runs in its scoped transaction,
 * so the workspace id never comes from client input (ADR-005). Role checks go through the workspaces `authorize`.
 */
export interface CandidatesContract {
  /**
   * The workspace's person holding any of the identifiers (normalised first), or a new person holding all of them.
   * When the identifiers match several people, the earliest is returned and every other one that is an exact duplicate
   * (the same email, phone or CV file; a GitHub login only with the same name) is merged into it automatically, audited
   * as the system with "merged automatically: same CV file" and the like (AIV-P1-018), provided the arrival is an exact
   * duplicate of the earliest person too; otherwise nothing merges.
   * Admins and recruiters. Throws `CandidateError` (`invalid_identifier`, `no_identifiers`, `display_name`).
   */
  findOrCreatePerson(ctx: WorkspaceContext, input: FindOrCreatePersonInput): Promise<FindOrCreatePersonResult>;
  /**
   * The person holding the identifier (normalised first), followed through merges to the person it is part of now, or
   * null: the person `findOrCreatePerson` would file an arrival with only this identifier under. Writes nothing.
   * Admins and recruiters. Throws `CandidateError('invalid_identifier')`.
   */
  findPerson(ctx: WorkspaceContext, identifier: Identifier): Promise<Person | null>;
  /**
   * A new person whose email is held as contact only, never as an identifier (AIV-P3-008): for an applicant nobody has
   * verified, so it is never matched to or merged into an existing person and reveals nothing about one. The
   * likely-duplicate prompt (same contact) leaves the merge to a person. Admins and recruiters. Throws `CandidateError`
   * (`display_name`, `invalid_identifier`).
   */
  createUnverifiedPerson(
    ctx: WorkspaceContext,
    input: { displayName: string; email: string; location?: string | null; synthetic: boolean },
  ): Promise<{ personId: string }>;
  /** The person, or null when the workspace has no such person. Admins and recruiters. */
  getPerson(ctx: WorkspaceContext, personId: string): Promise<Person | null>;
  /** Every person not merged into another, oldest first. Admins and recruiters. */
  listPeople(ctx: WorkspaceContext): Promise<Person[]>;
  /**
   * Deletes every person in the workspace, for the demo seed's reset (AIV-P0-031); the workspaces purge follows in the
   * same `ctx.tx` and its `workspace.purged` audit entry covers these deletes too. Admins. Throws `CandidateError('not_synthetic')`, deleting nothing, unless the workspace and everyone in it is synthetic.
   */
  purgeSyntheticPeople(ctx: WorkspaceContext): Promise<void>;
  /**
   * For each listed person of the workspace: the people created before them who are likely the same person (the same
   * name, or an email or phone on both records), and the merges into them not undone, each with whether it can still be
   * undone. Never another workspace's people. Admins and recruiters (`candidate.duplicates`).
   */
  detectDuplicates(ctx: WorkspaceContext, personIds: string[]): Promise<DuplicateReport[]>;
  /** What merging `mergedId` into `survivorId` would combine: each one's applications and evidence sources. */
  previewMerge(ctx: WorkspaceContext, survivorId: string, mergedId: string): Promise<MergePreview>;
  /**
   * A person confirms that `mergedId` is `survivorId`: their applications and evidence move to the survivor, nothing is
   * deleted, `mergedId` keeps `mergedIntoId`, and `candidate.merged` is audited with the member, time and reason.
   * Admins and recruiters (`candidate.merge`; `ForbiddenError` otherwise). Throws `CandidateError` (`merge_people`,
   * `merge_reason`).
   */
  mergePeople(
    ctx: WorkspaceContext,
    survivorId: string,
    mergedId: string,
    reason: string,
  ): Promise<{ mergeId: string }>;
  /**
   * Undoes a merge within the workspace's `mergeUndoDays` of it: both people and exactly the applications and evidence
   * that moved are restored, audited as `candidate.unmerged`. Admins (`candidate.unmerge`). Throws `CandidateError`
   * (`merge_not_found`, `undo_expired`, `undo_blocked`, `merge_reason`).
   */
  unmergePeople(ctx: WorkspaceContext, mergeId: string, reason: string): Promise<void>;
  /**
   * A person corrects a candidate's display name, with a reason (AIV-P1-165 §8): the name every screen shows for them
   * from then on. Audited last as `candidate.renamed` with the member, time and reason, never either name. Admins and
   * recruiters (`candidate.rename`; `ForbiddenError` otherwise); the caller checks the candidate is on a job the
   * member works on. Throws `CandidateError` (`display_name`, `name_too_long`, `name_reason`, `person_not_found` for
   * another workspace's person or one merged into another).
   */
  correctName(ctx: WorkspaceContext, personId: string, input: CorrectNameInput): Promise<void>;
  /**
   * Team notes on a candidate for one job (AIV-P1-208): the live ones, newest first. Notes are not evidence: nothing that
   * scores, ranks, builds a decision pack or calls the AI reads them (architecture-test-enforced). Every notes call is
   * authorised against the candidate's application on the job: a hiring owner or interviewer not granted the job gets
   * `ForbiddenError`; an admin or recruiter gets `CandidateError('person_not_found')` when the candidate did not apply to it.
   */
  listNotes(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<Note[]>;
  /**
   * Adds a note as the member (`candidate.note`: everyone on the job), trimmed, 1 to 2,000 characters
   * (`CandidateError('note_body')` otherwise, never repeating the text). Audited last as `candidate_note.added` with the
   * note id and job id, never the text.
   */
  addNote(ctx: WorkspaceContext, input: AddNoteInput): Promise<{ noteId: string }>;
  /**
   * The author soft-deletes their note: it is no longer listed and its text is cleared. Anyone else gets
   * `ForbiddenError`; a deleted or unknown note is `CandidateError('note_not_found')`. Audited last as
   * `candidate_note.deleted`.
   */
  deleteNote(ctx: WorkspaceContext, noteId: string): Promise<void>;
}
