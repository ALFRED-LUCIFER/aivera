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
  confirmLogin: false,
  saved: null,
  claims: ['Cut the cost per request by 40%.'],
  drafted: { phrases: ['the cost-per-request reduction'], examples: ['a dashboard export', 'a document'] },
  listedProfile: false,
  ...over,
});
const ready = (over?: Partial<DraftPreview>): OpenOutcome => ({ status: 'ready', draft: draft(over) });
const SARA = [{ candidateId: 'sara', name: 'Sara Al Qahtani' }];

const policy = { afterDays: 2, maxCount: 2 };

function setup(
  open: (input: { candidateId: string }) => Promise<OpenOutcome>,
  save = vi.fn(async () => ({ ok: true })),
  send = vi.fn(async (): Promise<SendOutcome> => ({ status: 'sent', count: 1 })),
) {
  const openEvidenceRequest = vi.fn(open);
  const { result } = renderHook(
    () =>
      useEvidenceRequestController({ jobId: 'job', jobTitle: 'Senior AI Engineer', canSend: true, policy }, {
        openEvidenceRequest,
        saveEvidenceRequestMessage: save,
        sendEvidenceRequests: send,
      } as never),
    { wrapper },
  );
  return { result, openEvidenceRequest, save, send };
}

describe('useEvidenceRequestController', () => {
  it('opens the drafted message, saves only a changed field, and labels who wrote it', async () => {
    const { result, save } = setup(async () => ready());
    await act(() => result.current.onOpen(SARA));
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

  it('AIV-P1-286: one candidate with no email on file previews the copied link, though sending is on', async () => {
    const { result } = setup(async () => ready({ noEmail: true }));
    await act(() => result.current.onOpen(SARA));
    expect(result.current.canSend).toBe(false);
    const other = setup(async () => ready());
    await act(() => other.result.current.onOpen(SARA));
    expect(other.result.current.canSend).toBe(true);
  });

  it('AIV-P1-036: several selected open one preview of every ready draft, sent together in one call', async () => {
    const { result, openEvidenceRequest, send } = setup(async ({ candidateId }) =>
      candidateId === 'omar' ? { status: 'nothing' } : ready({ requestId: `r-${candidateId}` }),
    );
    await act(() =>
      result.current.onOpen([
        { candidateId: 'sara', name: 'Sara Al Qahtani' },
        { candidateId: 'arjun', name: 'Arjun Menon' },
        { candidateId: 'huda', name: 'Huda Al Mansoori' },
        { candidateId: 'omar', name: 'Omar Al Suwaidi' },
      ]),
    );
    expect(openEvidenceRequest).toHaveBeenCalledTimes(4);
    expect(result.current.status).toBe('ready');
    // Omar has nothing to ask for, so he is left out, and named with why; each message greets its own person.
    expect(result.current.skipped).toEqual([{ name: 'Omar Al Suwaidi', outcome: 'nothing' }]);
    expect(result.current.people.map((p) => [p.requestId, p.name, p.message.split('\n')[0]])).toEqual([
      ['r-sara', 'Sara Al Qahtani', 'Hi Sara,'],
      ['r-arjun', 'Arjun Menon', 'Hi Arjun,'],
      ['r-huda', 'Huda Al Mansoori', 'Hi Huda,'],
    ]);
    // Opening sends nothing: only the preview's confirm does.
    expect(send).not.toHaveBeenCalled();
    await act(() => result.current.onSend());
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      requests: ['r-sara', 'r-arjun', 'r-huda'].map((requestId) => expect.objectContaining({ requestId })),
      followUp: true,
    });

    const none = setup(async () => ({ status: 'nothing' }));
    await act(() => none.result.current.onOpen([...SARA, { candidateId: 'omar', name: 'Omar Al Suwaidi' }]));
    expect(none.result.current.status).toBe('nothing');
  });

  it('a saved edit reopens as "saved", a template as "template"', async () => {
    const saved = setup(async () => ready({ saved: 'Hi Sara,' }));
    await act(() => saved.result.current.onOpen(SARA));
    expect(saved.result.current.people[0]?.source).toBe('saved');
    const template = setup(async () => ready({ drafted: null }));
    await act(() => template.result.current.onOpen(SARA));
    expect(template.result.current.people[0]?.source).toBe('template');
  });

  it('a draft that arrives after Cancel is dropped; a second press while drafting asks nothing', async () => {
    const pending = Promise.withResolvers<OpenOutcome>();
    const { result, openEvidenceRequest } = setup(() => pending.promise);
    let opening: Promise<void> = Promise.resolve();
    act(() => {
      opening = result.current.onOpen(SARA);
    });
    await act(() => result.current.onOpen(SARA));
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
    await act(() => failing.result.current.onOpen(SARA));
    expect(failing.result.current.status).toBe('failed');
    const { result } = setup(
      async () => ready(),
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );
    await act(() => result.current.onOpen(SARA));
    act(() => result.current.onMessageChange('r1', 'Hi Sara, edited.'));
    await act(() => result.current.onMessageBlur('r1'));
    await waitFor(() => expect(result.current.saved).toBe(false));
  });

  it('Send sends the message as shown and the follow-up choice, then shows it sent; a refusal says why', async () => {
    const { result, send } = setup(async () => ready());
    await act(() => result.current.onOpen(SARA));
    act(() => result.current.onMessageChange('r1', 'Hi Sara, the dashboard please.'));
    act(() => result.current.onFollowUpChange(false));
    await act(() => result.current.onSend());
    expect(send).toHaveBeenCalledWith({
      requests: [{ requestId: 'r1', message: 'Hi Sara, the dashboard please.' }],
      followUp: false,
    });
    expect(result.current.status).toBe('sent');
    // AIV-P1-210: the listed-profile item, kept unless the person leaves it out, and then sent without it.
    const listed = setup(async () => ready({ listedProfile: true }));
    await act(() => listed.result.current.onOpen(SARA));
    expect(listed.result.current.people[0]?.listedProfile).toBe(true);
    act(() => listed.result.current.onListedProfileChange('r1', false));
    await act(() => listed.result.current.onSend());
    expect(listed.send).toHaveBeenCalledWith({
      requests: [expect.objectContaining({ requestId: 'r1', withoutListedProfile: true })],
      followUp: true,
    });
    const refused = setup(
      async () => ready(),
      undefined,
      vi.fn(async (): Promise<SendOutcome> => ({ status: 'noEmail' })),
    );
    await act(() => refused.result.current.onOpen(SARA));
    await act(() => expect(refused.result.current.onSend()).rejects.toThrow('noEmail'));
    expect(refused.result.current.sendError).toBe('noEmail');
    expect(refused.result.current.status).toBe('ready');
  });

  it("the template's ask is kept for the unedited check; a model draft has none", async () => {
    const template = setup(async () => ready({ drafted: null }));
    await act(() => template.result.current.onOpen(SARA));
    expect(template.result.current.people[0]?.templateAsk).toContain('(1) “Cut the cost per request by 40%.”');
    const drafted = setup(async () => ready());
    await act(() => drafted.result.current.onOpen(SARA));
    expect(drafted.result.current.people[0]?.templateAsk).toBeNull();
  });

  // SAFETY: mutation check: computed templateAsk only when draft.saved === null -> this test failed
  it('a saved edit of the template that changed only the greeting keeps its ask, so Send stays off as on the server', async () => {
    const saved = setup(async () => ready({ drafted: null, saved: 'Dear Sara,' }));
    await act(() => saved.result.current.onOpen(SARA));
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
    const props = { jobId: 'job', jobTitle: 'Senior AI Engineer', canSend: false, policy };
    const { result } = renderHook(() => useEvidenceRequestController(props, services as never), { wrapper });
    await act(() => result.current.onOpen(SARA));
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
    await act(() => result.current.onOpen(SARA));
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
