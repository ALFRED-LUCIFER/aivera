// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EditDetailsView } from '../domain/editDetails.ts';
import { EditJobDetails } from './EditJobDetails.tsx';

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const view: EditDetailsView = {
  open: true,
  onOpenChange: vi.fn(),
  values: {
    title: 'Senior AI Engineer',
    description: 'Builds LLM features.',
    location: 'DIFC, Dubai',
    deadlineOn: '2026-11-21',
    deadlineKind: 'shortlist',
  },
  onChange: vi.fn(),
  titleError: false,
  pending: false,
  failed: null,
  onSave: vi.fn(),
};

const show = (published: boolean) =>
  render(
    <IntlProvider {...intl}>
      <EditJobDetails view={view} jobId="0190d4a2-0000-7000-8000-000000000003" published={published} />
    </IntlProvider>,
  );

describe('Edit job details (AIV-P1-207)', () => {
  it('Scenario: the form says the scoring guide does not change, and links to it', () => {
    show(false);
    expect(screen.getByText(/Your scoring guide does not change\. To change what counts,/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'edit the scoring guide.' }).getAttribute('href')).toBe(
      '/app/jobs/0190d4a2-0000-7000-8000-000000000003/rubric',
    );
    expect(screen.queryByText('This job is on Credalent jobs. Candidates see the change.')).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Job title' }) as HTMLInputElement).value).toBe('Senior AI Engineer');
  });

  it('Scenario: A published job says candidates will see the change', () => {
    show(true);
    expect(screen.getByText('This job is on Credalent jobs. Candidates see the change.')).toBeTruthy();
  });
});
