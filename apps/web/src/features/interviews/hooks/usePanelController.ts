import { useState } from 'react';
import { panelChangeSchema, type InterviewRow, type PanelView } from '../domain/interviews.ts';
import { changePanel } from '../services/changePanel.ts';

/**
 * "Add interviewer" and "Not taking part" on the Interviews list (AIV-P1-281): the person (to add), the reason, and
 * Confirm, the only thing that writes. A refused confirm keeps what was entered.
 */
export function usePanelController(services = { changePanel }): PanelView {
  const [row, setRow] = useState<InterviewRow | null>(null);
  const [mode, setMode] = useState<'add' | 'withdraw'>('add');
  const [interviewerUserId, setInterviewer] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<'onPanel' | null>(null);
  const input = row && {
    interviewId: row.id,
    ...(mode === 'add' && { interviewerUserId }),
    reason,
  };
  return {
    row,
    mode,
    onOpen(opened, next) {
      setRow(opened);
      setMode(next);
      setInterviewer('');
      setReason('');
      setError(null);
    },
    onClose: () => setRow(null),
    interviewerUserId,
    onInterviewerChange: setInterviewer,
    reason,
    onReasonChange: setReason,
    canConfirm: !!input && panelChangeSchema.safeParse(input).success && (mode === 'withdraw' || !!interviewerUserId),
    error,
    async onConfirm() {
      if (!input) return;
      const result = await services.changePanel(input);
      if (!result.ok) {
        if (result.error === 'onPanel') setError('onPanel');
        throw new Error(result.error);
      }
      setRow(null);
    },
  };
}
