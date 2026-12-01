// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CvRow } from '../domain/addApplicants.ts';
import { AddApplicantsDialog } from './AddApplicantsDialog.tsx';

// AIV-P1-111: the Add CVs list in every row state, from plain props. Synthetic file names and opaque ids only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const ID = '0190d4a2-0000-7000-8000-0000000000f1';
const rows: CvRow[] = [
  { key: '0', name: 'cv-sample-0.pdf', upload: { phase: 'idle' } },
  { key: '1', name: 'cv-sample-1.pdf', upload: { phase: 'uploading', percent: 40 } },
  { key: '2', name: 'cv-sample-2.pdf', upload: { phase: 'checking' } },
  { key: '3', name: 'cv-sample-3.pdf', upload: { phase: 'done', fileId: ID } },
  { key: '4', name: 'cv-sample-4.pdf', upload: { phase: 'error', message: 'limits.cv' } },
  { key: '5', name: 'cv-sample-5.pdf', upload: { phase: 'error', message: 'notAccepted' } },
];

const props: ComponentProps<typeof AddApplicantsDialog> = {
  open: true,
  onOpenChange: () => {},
  source: 'email',
  onSourceChange: () => {},
  accept: '.pdf,.docx',
  onSelectCvs: () => {},
  rows,
  over: 0,
  readyCount: 1,
  unsavedCount: 6,
  failedCount: 2,
  onRemove: () => {},
  jobTitle: 'Senior AI Engineer',
  confirmed: true,
  onConfirmedChange: () => {},
  canSubmit: true,
  pending: false,
  result: null,
  failure: null,
  onSubmit: () => {},
  rankingHref: null,
  sheetHref: '/app/jobs/j1/import/sheet',
};
const show = (p: Partial<typeof props> = {}) =>
  render(
    <IntlProvider {...intl}>
      <AddApplicantsDialog {...props} {...p} />
    </IntlProvider>,
  );

describe('Add CVs list (AIV-P1-111)', () => {
  it('lists each row with its state; only the uploading row has a progress bar, only failed rows a Remove button', () => {
    show();
    const list = screen.getByRole('list', { name: '6 files' });
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'cv-sample-0.pdf · waiting',
      'cv-sample-1.pdf · uploading 40%',
      'cv-sample-2.pdf · checking',
      'cv-sample-3.pdf · ready',
      'cv-sample-4.pdf · not added: PDF or Word, up to 10 MB.Remove',
      'cv-sample-5.pdf · not added: We cannot use this file. Try a different file.Remove',
    ]);
    expect(list.querySelectorAll('progress')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^Remove/ }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Remove cv-sample-4.pdf',
      'Remove cv-sample-5.pdf',
    ]);
  });

  it('one polite status line gives the totals; the rows are not live regions', () => {
    show();
    expect(screen.getByText('1 of 6 ready · 2 could not be used').tagName).toBe('OUTPUT');
    expect(screen.getByRole('list', { name: '6 files' }).querySelector('[role="status"], output, [aria-live]')).toBe(
      null,
    );
    cleanup();
    show({ readyCount: 48, unsavedCount: 48, failedCount: 0, rows: rows.slice(3, 4) });
    expect(screen.getByText('48 of 48 ready').tagName).toBe('OUTPUT');
  });

  it('Remove drops the row and moves focus to the next Remove button, then to the list', async () => {
    const onRemove = vi.fn();
    show({ onRemove });
    await userEvent.click(screen.getByRole('button', { name: 'Remove cv-sample-4.pdf' }));
    expect(onRemove).toHaveBeenCalledWith('4');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove cv-sample-5.pdf' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove cv-sample-5.pdf' }));
    expect(document.activeElement).toBe(screen.getByRole('list', { name: '6 files' }));
  });

  it('removing the last row moves focus to the dialog, not the page', async () => {
    show({ rows: rows.slice(4, 5), readyCount: 0, unsavedCount: 1, failedCount: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Remove cv-sample-4.pdf' }));
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
  });

  it('the add button counts the ready CVs, disabled until they can be saved', () => {
    show({ canSubmit: false, readyCount: 0 });
    expect(screen.getByRole('button', { name: 'Add CVs' })).toHaveProperty('disabled', true);
    cleanup();
    show({ readyCount: 47 });
    expect(screen.getByRole('button', { name: 'Add 47 CVs' })).toHaveProperty('disabled', false);
  });

  it('past 200 per save, says how many were left out', () => {
    show({ over: 10 });
    expect(screen.getByRole('alert').textContent).toBe(
      '10 more CVs were not added: 200 per save. Add them in another save.',
    );
  });
});
