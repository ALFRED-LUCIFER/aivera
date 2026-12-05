// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { UploadLink, UploadLinkFailed } from './UploadLink.tsx';

// AIV-P1-231: the CV upload link's page from plain props: open, after its batch, and unavailable. Synthetic only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const upload: ComponentProps<typeof UploadLink>['upload'] = {
  open: true,
  onOpenChange: () => {},
  source: '',
  onSourceChange: () => {},
  accept: '.pdf,.docx',
  onSelectCvs: () => {},
  rows: [],
  over: 0,
  readyCount: 0,
  unsavedCount: 0,
  failedCount: 0,
  check: { files: 0, people: 0, merged: 0, submitted: 0, repeats: new Set() },
  checking: false,
  checkError: null,
  onRemove: () => {},
  onRetry: () => {},
  confirmed: false,
  onConfirmedChange: () => {},
  canSubmit: false,
  pending: false,
  result: null,
  failure: null,
  onSubmit: () => {},
  rankingHref: null,
  sheetHref: '/app/jobs/j1/import/sheet',
};
const show = (props: Partial<ComponentProps<typeof UploadLink>>) =>
  render(
    <IntlProvider {...intl}>
      <UploadLink jobTitle="Platform Engineer" added={null} upload={upload} {...props} />
    </IntlProvider>,
  );

describe('the CV upload link page (AIV-P1-231)', () => {
  it('opens the Add CVs dialog from the Import page’s CV card, without the spreadsheet link', () => {
    show({ upload: { ...upload, open: false } });
    expect(screen.getByRole('heading', { name: 'From CV files' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add CVs' })).toBeTruthy();
    cleanup();
    // Open, the modal hides the page behind it from assistive technology.
    show({});
    expect(screen.getByRole('dialog', { name: 'Add CVs' })).toBeTruthy();
    // The link adds CVs only: the dialog's spreadsheet link is left out.
    expect(screen.queryByRole('link', { name: 'From a CSV or Excel file' })).toBeNull();
  });

  it('says how many CVs the batch added, and asks the assistant for the ranking', () => {
    show({ added: 12, upload: { ...upload, open: false } });
    expect(screen.getByRole('status').textContent).toBe(
      '12 CVs added to Platform Engineer. Credalent is reading them. Ask the assistant for the ranking when they are assessed.',
    );
    expect(screen.queryByRole('button', { name: 'Add CVs' })).toBeNull();
  });

  it('shows one sentence, and no job or upload, for an expired, used or other member’s link', () => {
    show({ jobTitle: null, upload: { ...upload, open: false } });
    expect(screen.getByRole('alert').textContent).toBe(
      'This upload link has expired or is not yours. Ask the assistant for a new one.',
    );
    expect(screen.queryByRole('button', { name: 'Add CVs' })).toBeNull();
    expect(screen.queryByText(/Platform Engineer/)).toBeNull();
  });

  it('says the link could not be read, with a way to try again, when the page fails', async () => {
    const onRetry = vi.fn();
    render(
      <IntlProvider {...intl}>
        <UploadLinkFailed onRetry={onRetry} />
      </IntlProvider>,
    );
    expect(screen.getByRole('alert').textContent).toContain('This upload link could not be opened. Try again.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
