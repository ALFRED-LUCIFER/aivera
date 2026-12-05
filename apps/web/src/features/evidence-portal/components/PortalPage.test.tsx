// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
    {
      competencyId: C1,
      itemId: 'item-1',
      names: ['Cost and reliability'],
      claim: 'I cut cost per request by 40%.',
      listedProfile: false,
    },
  ],
  answers: [],
  answered: false,
  confirmLogin: false,
  login: null,
};
const item = (over: Partial<ItemState> = {}): ItemState => ({
  link: '',
  note: '',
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
  onNote: vi.fn(),
  onFile: vi.fn(),
  onSave: vi.fn(),
  onSend: vi.fn(),
  login: '',
  loginError: false,
  onLogin: vi.fn(),
  ...over,
});
const show = (m: PortalModel, p = page) =>
  render(
    <IntlProvider {...intl}>
      <PortalPage page={p} model={m} />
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

// AIV-P1-210: a GitHub profile the CV lists that Credalent could not read is its own slot.
describe('Scenario: The candidate gives a repository link in its own slot', () => {
  const E1 = '0190d4a2-0000-7000-8000-0000000e0e01';
  const withProfile = {
    ...page,
    candidateName: 'Maria Santos',
    items: [
      ...page.items,
      {
        competencyId: C1.replace('e01', 'e02'),
        itemId: 'item-2',
        names: ['Arabic NLP'],
        claim: 'I built a Gulf Arabic evaluation set.',
        listedProfile: false,
      },
      { competencyId: E1, itemId: E1, names: [], claim: 'maria-santos-credalent-example', listedProfile: true },
    ],
  };
  const items = Object.fromEntries(withProfile.items.map((i) => [i.competencyId, item()]));

  it('the heading counts it, and item 3 has its title, "What you told us:", the note, a link field and the interview choice', () => {
    const m = model({ items });
    show(m, withProfile);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Maria, show us the work behind three things you told us',
    );
    const slot = screen.getByRole('region', { name: '3. A public repository of your own work' });
    expect(slot.textContent).toContain('What you told us:');
    expect(slot.textContent).toContain('GitHub profile github.com/maria-santos-credalent-example');
    expect(slot.textContent).toContain('Your CV lists a GitHub profile we could not open.');
    // A repository link, not a file.
    expect(slot.querySelector('input[type="file"]')).toBeNull();
    const link = within(slot).getByRole('textbox', { name: 'Link to the work' });
    fireEvent.change(link, { target: { value: 'https://github.com/maria-santos-credalent-example/rag-eval-harness' } });
    expect(m.onLink).toHaveBeenCalledWith(E1, 'https://github.com/maria-santos-credalent-example/rag-eval-harness');
    fireEvent.click(
      within(slot).getByRole('checkbox', {
        name: 'I cannot share this. I would rather walk through it in the interview.',
      }),
    );
    expect(m.onInterview).toHaveBeenCalledWith(E1, true);
    // The listed profile takes a link, not a note.
    expect(within(slot).queryByRole('textbox', { name: /short note/ })).toBeNull();
  });
});

describe('Scenario: The upload page note (AIV-P1-286)', () => {
  it('each item has an optional note field, labelled, with its limit and that it is read as her own account', () => {
    const m = model();
    show(m);
    const note = screen.getByRole('textbox', { name: 'A short note on how you did it (optional)' });
    expect(note.getAttribute('maxlength')).toBe('2000');
    expect(
      note.getAttribute('aria-describedby') &&
        document.getElementById(note.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('Up to 2,000 characters. A note is read as your own account until the work behind it is seen.');
    fireEvent.change(note, { target: { value: 'I built the eval harness for Gulf Arabic.' } });
    expect(m.onNote).toHaveBeenCalledWith(C1, 'I built the eval harness for Gulf Arabic.');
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

// AIV-P1-187: the GitHub login her CV lists, confirmed on the page; a login GitHub would refuse says so.
describe('Your GitHub login', () => {
  it('is the last item: one labelled field; a refused login shows the rule, tied to the field', () => {
    const onLogin = vi.fn();
    show(model({ login: '-maria', loginError: true, onLogin }), { ...page, confirmLogin: true });
    expect(screen.getByRole('heading', { level: 2, name: '2. Your GitHub login' })).toBeTruthy();
    const field = screen.getByRole('textbox', { name: 'GitHub login' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter a GitHub login: letters, numbers and single hyphens, up to 39 characters.').id).toBe(
      field.getAttribute('aria-describedby'),
    );
    fireEvent.change(field, { target: { value: 'maria-credalent-example' } });
    expect(onLogin).toHaveBeenCalledWith('maria-credalent-example');
  });

  it('is not shown on a request that does not ask for it', () => {
    show(model());
    expect(screen.queryByRole('textbox', { name: 'GitHub login' })).toBeNull();
  });
});
