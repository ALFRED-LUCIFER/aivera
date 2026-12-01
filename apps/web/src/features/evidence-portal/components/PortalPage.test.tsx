// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ItemState, PortalModel, SentModel } from '../domain/portal.ts';
import { PortalPage, PortalSent } from './PortalPage.tsx';

// AIV-P1-041: the portal's lines for a link already answered and for a link past its cap of files. Synthetic cast only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const C1 = '0190d4a2-0000-7000-8000-0000000c0e01';
const page = {
  jobTitle: 'Senior AI Engineer',
  candidateName: 'Youssef Aziz',
  items: [
    { competencyId: C1, itemId: 'item-1', names: ['Cost and reliability'], claim: 'I cut cost per request by 40%.' },
  ],
  answers: [],
  answered: false,
};
const item = (over: Partial<ItemState> = {}): ItemState => ({
  link: '',
  interview: false,
  fileId: null,
  upload: { phase: 'idle' },
  tooLarge: false,
  ...over,
});
const model = (over: Partial<PortalModel> = {}): PortalModel => ({
  preview: false,
  items: { [C1]: item() },
  phase: 'editing',
  accept: '.pdf',
  onLink: vi.fn(),
  onInterview: vi.fn(),
  onFile: vi.fn(),
  onSave: vi.fn(),
  onSend: vi.fn(),
  ...over,
});
const show = (m: PortalModel) =>
  render(
    <IntlProvider {...intl}>
      <PortalPage page={page} model={m} />
    </IntlProvider>,
  );

describe('the portal page', () => {
  it('a send after the request was answered says so, and shows no thank-you', () => {
    show(model({ phase: 'answered' }));
    expect(
      screen.getByText('Your evidence has already gone to the hiring team. You do not need to send it again.'),
    ).toBeTruthy();
    expect(screen.queryByText(/^Thank you/)).toBeNull();
  });

  it('an upload past the link\'s cap of files shows the "share a link instead" message', () => {
    show(model({ items: { [C1]: item({ upload: { phase: 'error', message: 'tooMany' } }) } }));
    expect(screen.getByText('This request has taken as many files as it can. Share a link instead.')).toBeTruthy();
  });
});

const sentModel = (over: Partial<SentModel> = {}): SentModel => ({
  phase: 'idle',
  onAsk: vi.fn(),
  onCancel: vi.fn(),
  onConfirm: vi.fn(),
  ...over,
});

describe('Scenario: Deletion on request (AIV-P1-042): a link already answered', () => {
  const sent = { ...page, answered: true, answers: [{ competencyId: C1, link: null, fileId: 'f1', interview: false }] };
  const showSent = (m: SentModel, p = sent) =>
    render(
      <IntlProvider {...intl}>
        <PortalSent page={p} model={m} />
      </IntlProvider>,
    );

  it('offers only "Delete what I sent", and nothing of what was sent', () => {
    const m = sentModel();
    showSent(m);
    expect(screen.getByRole('heading', { level: 1, name: 'Your evidence has gone to the hiring team' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send to the hiring team' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete what I sent' }));
    expect(m.onAsk).toHaveBeenCalled();
  });

  it('asks before deleting: "Delete it" confirms, "Keep it" goes back', () => {
    const m = sentModel({ phase: 'confirming' });
    showSent(m);
    expect(screen.getByRole('group', { name: 'Delete what you sent? This cannot be undone.' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete it' }));
    expect(m.onConfirm).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(m.onCancel).toHaveBeenCalled();
  });

  it('once deleted, says so and offers nothing more; so does a link whose answers were deleted before', () => {
    showSent(sentModel({ phase: 'deleted' }));
    expect(screen.getByRole('status').textContent).toBe('What you sent has been deleted.');
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    showSent(sentModel(), { ...sent, answers: [] });
    expect(screen.getByRole('status').textContent).toBe('What you sent has been deleted.');
  });

  it('a failed deletion says so in words', () => {
    showSent(sentModel({ phase: 'failed' }));
    expect(screen.getByText('That did not go through. Try again in a moment.')).toBeTruthy();
  });
});
