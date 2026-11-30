/** @vitest-environment jsdom */
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DraftPreview, OpenOutcome, SendOutcome } from '../domain/request.ts';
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
  listedProfile: false,
  ...over,
});
const ready = (over?: Partial<DraftPreview>): OpenOutcome => ({ status: 'ready', draft: draft(over) });

function setup(
  open: () => Promise<OpenOutcome>,
  save = vi.fn(async () => ({ ok: true })),
  send = vi.fn(async (): Promise<SendOutcome> => ({ status: 'sent', count: 1 })),
) {
  const openEvidenceRequest = vi.fn(open);
  const { result } = renderHook(
    () =>
      useEvidenceRequestController(
        { candidateId: 'sara', jobId: 'job', name: 'Sara Al Qahtani', jobTitle: 'Senior AI Engineer', canSend: true },
        { openEvidenceRequest, saveEvidenceRequestMessage: save, sendEvidenceRequests: send } as never,
      ),
    { wrapper },
  );
  return { result, openEvidenceRequest, save, send };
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

  it('Send sends the message as shown and the follow-up choice, then shows it sent; a refusal says why', async () => {
    const { result, send } = setup(async () => ready());
    await act(() => result.current.onOpen());
    act(() => result.current.onMessageChange('r1', 'Hi Sara, the dashboard please.'));
    act(() => result.current.onFollowUpChange(false));
    await act(() => result.current.onSend());
    expect(send).toHaveBeenCalledWith({
      requests: [{ requestId: 'r1', message: 'Hi Sara, the dashboard please.' }],
      followUp: false,
    });
    expect(result.current.status).toBe('sent');
    const refused = setup(
      async () => ready(),
      undefined,
      vi.fn(async (): Promise<SendOutcome> => ({ status: 'noEmail' })),
    );
    await act(() => refused.result.current.onOpen());
    await act(() => expect(refused.result.current.onSend()).rejects.toThrow('noEmail'));
    expect(refused.result.current.sendError).toBe('noEmail');
    expect(refused.result.current.status).toBe('ready');
  });

  it("the template's ask is kept for the unedited check; a model draft has none", async () => {
    const template = setup(async () => ready({ drafted: null }));
    await act(() => template.result.current.onOpen());
    expect(template.result.current.people[0]?.templateAsk).toContain('(1) “Cut the cost per request by 40%.”');
    const drafted = setup(async () => ready());
    await act(() => drafted.result.current.onOpen());
    expect(drafted.result.current.people[0]?.templateAsk).toBeNull();
  });

  // SAFETY: mutation check: computed templateAsk only when draft.saved === null -> this test failed
  it('a saved edit of the template that changed only the greeting keeps its ask, so Send stays off as on the server', async () => {
    const saved = setup(async () => ready({ drafted: null, saved: 'Dear Sara,' }));
    await act(() => saved.result.current.onOpen());
    expect(saved.result.current.people[0]?.source).toBe('saved');
    expect(saved.result.current.people[0]?.templateAsk).toContain('(1) “Cut the cost per request by 40%.”');
    expect(saved.result.current.people[0]?.templateAsk).toContain('shows the work behind this point?');
  });

  it('AIV-P1-204: with sending off, confirming shows the link once; copy, and "Make a new link" replaces it', async () => {
    const copyText = vi.fn(async () => undefined);
    const reissue = vi.fn(async () => ({ status: 'linked' as const, path: '/r/tok_new', message: 'Hi Sara,' }));
    const services = {
      openEvidenceRequest: vi.fn(async (): Promise<OpenOutcome> => ready()),
      saveEvidenceRequestMessage: vi.fn(),
      sendEvidenceRequests: vi.fn(async (): Promise<SendOutcome> => ({
        status: 'linked',
        path: '/r/tok_abc',
        message: 'Hi Sara,',
      })),
      reissueEvidenceRequestLink: reissue,
      absoluteUrl: (path: string) => `https://credalent.example${path}`,
      copyText,
    };
    const props = {
      candidateId: 'sara',
      jobId: 'job',
      name: 'Sara Al Qahtani',
      jobTitle: 'Senior AI Engineer',
      canSend: false,
    };
    const { result } = renderHook(() => useEvidenceRequestController(props, services as never), { wrapper });
    await act(() => result.current.onOpen());
    await act(() => result.current.onSend());
    expect(result.current.status).toBe('linked');
    expect(result.current.link).toEqual({ url: 'https://credalent.example/r/tok_abc', message: 'Hi Sara,' });
    await act(() => result.current.onCopy('link'));
    expect(copyText).toHaveBeenCalledWith('https://credalent.example/r/tok_abc');
    expect(result.current.copied).toBe('link');
    copyText.mockRejectedValueOnce(new Error('denied'));
    await act(() => result.current.onCopy('message'));
    expect(result.current.copied).toBe('failed');
    // Closed without copying: the link is gone from the page and is never shown again.
    act(() => result.current.onCancel());
    expect(result.current.link).toBeNull();

    services.openEvidenceRequest.mockResolvedValueOnce({ status: 'linkSent', requestId: 'r1' });
    await act(() => result.current.onOpen());
    expect(result.current.status).toBe('linkSent');
    expect(result.current.people[0]?.name).toBe('Sara Al Qahtani');
    act(() => result.current.onReissuePreview());
    expect(reissue).not.toHaveBeenCalled();
    await act(() => result.current.onReissue());
    expect(reissue).toHaveBeenCalledWith({ requestId: 'r1' });
    expect(result.current.link?.url).toBe('https://credalent.example/r/tok_new');
    reissue.mockResolvedValueOnce({ status: 'failed' } as never);
    await act(() => expect(result.current.onReissue()).rejects.toThrow('failed'));
  });
});
