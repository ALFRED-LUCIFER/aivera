/** @vitest-environment jsdom */
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DraftPreview, OpenOutcome } from '../domain/request.ts';
import { useEvidenceRequestController } from './useEvidenceRequestController.ts';

// AIV-P1-038: opening, editing and cancelling the evidence request preview. Server actions are stubbed; synthetic cast.
vi.mock('../services/evidenceRequest.ts', () => ({}));

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
const wrapper = ({ children }: { children: ReactNode }) => <IntlProvider {...intl}>{children}</IntlProvider>;

const draft = (over: Partial<DraftPreview> = {}): DraftPreview => ({
  requestId: 'r1',
  saved: null,
  claims: ['Cut the cost per request by 40%.'],
  drafted: { phrases: ['the cost-per-request reduction'], examples: ['a dashboard export', 'a document'] },
  ...over,
});
const ready = (over?: Partial<DraftPreview>): OpenOutcome => ({ status: 'ready', draft: draft(over) });

function setup(open: () => Promise<OpenOutcome>, save = vi.fn(async () => ({ ok: true }))) {
  const openEvidenceRequest = vi.fn(open);
  const { result } = renderHook(
    () =>
      useEvidenceRequestController(
        { candidateId: 'sara', jobId: 'job', name: 'Sara Al Qahtani', jobTitle: 'Senior AI Engineer' },
        { openEvidenceRequest, saveEvidenceRequestMessage: save } as never,
      ),
    { wrapper },
  );
  return { result, openEvidenceRequest, save };
}

describe('useEvidenceRequestController', () => {
  it('opens the drafted message, saves only a changed field, and labels who wrote it', async () => {
    const { result, save } = setup(async () => ready());
    await act(() => result.current.onOpen());
    expect(result.current.status).toBe('ready');
    const [sara] = result.current.people;
    expect(sara?.source).toBe('model');
    expect(sara?.message).toMatch(/^Hi Sara,\n\n.*\(1\) the cost-per-request reduction, for example/);
    await act(() => result.current.onMessageBlur('r1'));
    expect(save).not.toHaveBeenCalled();
    act(() => result.current.onMessageChange('r1', '  '));
    await act(() => result.current.onMessageBlur('r1'));
    expect(save).not.toHaveBeenCalled();
    act(() => result.current.onMessageChange('r1', 'Hi Sara, a shorter note.'));
    await act(() => result.current.onMessageBlur('r1'));
    expect(save).toHaveBeenCalledWith({ requestId: 'r1', message: 'Hi Sara, a shorter note.' });
    expect(result.current.saved).toBe(true);
  });

  it('a saved edit reopens as "saved", a template as "template"', async () => {
    const saved = setup(async () => ready({ saved: 'Hi Sara,' }));
    await act(() => saved.result.current.onOpen());
    expect(saved.result.current.people[0]?.source).toBe('saved');
    const template = setup(async () => ready({ drafted: null }));
    await act(() => template.result.current.onOpen());
    expect(template.result.current.people[0]?.source).toBe('template');
  });

  it('a draft that arrives after Cancel is dropped; a second press while drafting asks nothing', async () => {
    const pending = Promise.withResolvers<OpenOutcome>();
    const { result, openEvidenceRequest } = setup(() => pending.promise);
    let opening: Promise<void> = Promise.resolve();
    act(() => {
      opening = result.current.onOpen();
    });
    await act(() => result.current.onOpen());
    expect(openEvidenceRequest).toHaveBeenCalledTimes(1);
    act(() => result.current.onCancel());
    await act(async () => {
      pending.resolve(ready());
      await opening;
    });
    expect(result.current.status).toBe('idle');
  });

  it('a failed action is "failed" on open and "could not be saved" on save, never a stuck preview', async () => {
    const failing = setup(async () => Promise.reject(new Error('offline')));
    await act(() => failing.result.current.onOpen());
    expect(failing.result.current.status).toBe('failed');
    const { result } = setup(
      async () => ready(),
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );
    await act(() => result.current.onOpen());
    act(() => result.current.onMessageChange('r1', 'Hi Sara, edited.'));
    await act(() => result.current.onMessageBlur('r1'));
    await waitFor(() => expect(result.current.saved).toBe(false));
  });
});
