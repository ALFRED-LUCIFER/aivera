// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ItemState, PortalModel } from '../domain/portal.ts';
import { PortalPage } from './PortalPage.tsx';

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
