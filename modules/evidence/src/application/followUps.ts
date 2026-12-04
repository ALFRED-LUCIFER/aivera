// Automatic follow-ups (AIV-P1-040): reminders on a request a person sent with follow-up on, then the quiet flag when
// the candidate still has not answered. Each slot is one scheduled message that checks the request when it falls due,
// so an answer, a close or a request no longer waiting needs nothing cancelled: its slot finds it and does nothing.
// Nothing here rejects, advances or contacts anyone a person did not choose to (AGENTS.md 1.5).
import type { Tx } from '@credalent/db';
import type { NewEntry } from '@credalent/audit';
import { followUpDueAt, followUpStep, WAITING } from '../domain/request.ts';
import { recordRequestOutcome, type OutcomePorts, type RequestStore } from './requests.ts';

export type FollowUpPorts = OutcomePorts & {
  requestStoreFor(tx: Tx): Pick<RequestStore, 'get' | 'setStatus' | 'markFollowUp'>;
  /** Schedules slot `slot` of the request for `at` (Service Bus scheduled enqueue). */
  schedule(workspaceId: string, requestId: string, slot: number, at: Date): Promise<void>;
  /** Queues the reminder sealed with the request's email in `tx`; false when there is none to send (see notifications). */
  queueReminder(tx: Tx, workspaceId: string, requestId: string, last: boolean): Promise<boolean>;
  /** Writes the entry as the system in `tx`: the last statement before commit (AGENTS.md 3.6). */
  audit(tx: Tx, workspaceId: string, entry: NewEntry): Promise<void>;
};

/** On `EvidenceRequestSent.v1`: schedules the request's first slot, a reminder or (follow-up off) the quiet check. */
export async function startFollowUps(ports: FollowUpPorts, tx: Tx, workspaceId: string, requestId: string) {
  const found = await ports.requestStoreFor(tx).get(workspaceId, requestId);
  if (!found?.sentAt || !WAITING.includes(found.status)) return;
  await ports.schedule(workspaceId, requestId, 1, followUpDueAt(found.sentAt, found.followUpAfterDays, 1));
}

/**
 * Slot `slot` fell due. A request no longer waiting (answered, closed, quiet) gets nothing. Otherwise a reminder slot
 * records itself and queues its email, at most once however often it is delivered, and schedules the next slot; the
 * slot after the last reminder flags the request quiet for My desk (AIV-P2-017). Audited as the system, last.
 */
export async function followUpDue(ports: FollowUpPorts, tx: Tx, workspaceId: string, requestId: string, slot: number) {
  const requests = ports.requestStoreFor(tx);
  const found = await requests.get(workspaceId, requestId);
  // An email that was not delivered (AIV-P1-170) is neither chased nor flagged quiet: My desk offers to send it again.
  // shortcut: sending it again does not restart the follow-ups; schedule a new chain from the resend if pilot
  // recruiters want reminders after a resend.
  if (!found?.sentAt || !WAITING.includes(found.status) || found.deliveryFailedAt) return;
  const subject = { type: 'evidence_request', id: requestId } as const;
  const step = followUpStep(found.followUpMaxCount, slot);
  if (step === 'remind') {
    // SAFETY: compare-and-set on the count, capped by the database at the policy: one reminder per slot, never a third.
    if (!(await requests.markFollowUp(workspaceId, requestId, slot))) return;
    const emailed = await ports.queueReminder(tx, workspaceId, requestId, slot === found.followUpMaxCount);
    // An email that never arrived (AIV-P1-170) ends the chain: "Not delivered" is the state to show, never "quiet".
    if (!emailed)
      return ports.audit(tx, workspaceId, {
        action: 'evidence_request.reminded',
        subject,
        after: { followUpsSent: slot, emailed },
      });
    // Scheduled on Service Bus before the commit: a rollback leaves a stray slot, which the compare-and-set ignores.
    await ports.schedule(
      workspaceId,
      requestId,
      slot + 1,
      followUpDueAt(found.sentAt, found.followUpAfterDays, slot + 1),
    );
    return ports.audit(tx, workspaceId, {
      action: 'evidence_request.reminded',
      subject,
      after: { followUpsSent: slot, emailed },
    });
  }
  // Only after every reminder was sent: a stray quiet slot from a rolled-back retry flags nothing early. An answer racing
  // this throws `request_status`; the retry then finds the request no longer waiting.
  if (step === 'quiet' && found.followUpsSent === found.followUpMaxCount) {
    await recordRequestOutcome(ports, tx, workspaceId, requestId, 'quiet');
    await ports.audit(tx, workspaceId, {
      action: 'evidence_request.quiet',
      subject,
      before: { status: found.status },
      after: { status: 'quiet', followUpsSent: found.followUpsSent },
    });
  }
}
