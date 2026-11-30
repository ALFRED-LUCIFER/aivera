import { meetingUrlSchema } from '@credalent/interviews';
import { useState } from 'react';
import type { InterviewRow } from '../domain/interviews.ts';
import type { MeetingLinkError, MeetingLinkView } from '../domain/meetingLink.ts';
import * as actions from '../services/setMeetingLink.ts';

/**
 * The meeting-link dialog on the Interviews page (AIV-P1-197): one field, Save and Remove. The same rule as the
 * server's runs first, so a refused link never leaves the browser; a refusal keeps the dialog open with what was typed.
 */
export function useMeetingLinkController(services: Pick<typeof actions, 'setMeetingLink'> = actions): MeetingLinkView {
  const [row, setRow] = useState<InterviewRow | null>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState<MeetingLinkError | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<'saved' | 'removed' | null>(null);

  async function post(next: string | null) {
    if (!row) return;
    if (next !== null && !meetingUrlSchema.safeParse(next).success) return setError('refused');
    setPending(true);
    try {
      const result = await services.setMeetingLink({ interviewId: row.id, url: next });
      if (result.ok) {
        setRow(null);
        setDone(next === null ? 'removed' : 'saved');
      } else setError(result.error);
    } catch {
      setError('failed');
    } finally {
      setPending(false);
    }
  }

  return {
    row,
    onOpen(opened) {
      setRow(opened);
      setUrl(opened.meetingUrl ?? '');
      setError(null);
      setDone(null);
    },
    onClose: () => setRow(null),
    url,
    onUrlChange(value) {
      setUrl(value);
      setError(null);
    },
    error,
    pending,
    onSave: () => void post(url.trim()),
    onRemove: () => void post(null),
    done,
  };
}
