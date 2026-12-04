// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PacksListRow } from '../domain/packsList.ts';
import { PacksList, type PacksListView } from './PacksList.tsx';

// AIV-P1-219: the Decision packs table. Synthetic cast only (personas.md).
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const show = (view: PacksListView) =>
  render(
    <IntlProvider {...intl}>
      <PacksList view={view} />
    </IntlProvider>,
  );

const JOB = '0190d4a2-0000-7000-8000-000000000b01';
const PACK = '0190d4a2-0000-7000-8000-000000000a01';
const row = (over: Partial<PacksListRow>): PacksListRow => ({
  id: PACK,
  jobId: JOB,
  job: 'Senior AI Engineer',
  name: 'Round 2 shortlist: Senior AI Engineer',
  members: 3,
  preparedAt: '2026-11-17T08:00:00.000Z',
  shared: { state: 'none' },
  decided: false,
  ...over,
});

const cells = (r: HTMLElement) =>
  within(r)
    .getAllByRole('cell')
    .map((c) => c.textContent);

describe('PacksList', () => {
  it('Scenario: Every pack in the workspace: the columns, a row per pack and its link by opaque ids', () => {
    show({
      status: 'ready',
      rows: [
        row({}),
        row({ id: 'p2', name: 'Shortlist', members: 1, shared: { state: 'active', count: 2 }, decided: true }),
        row({ id: 'p3', name: 'Old shortlist', shared: { state: 'inactive' } }),
      ],
    });
    const table = screen.getByRole('table', { name: 'Decision packs in this workspace' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Job', 'Pack', 'Candidates', 'Prepared', 'Shared', 'Decision']);
    const [, first, second, third] = within(table).getAllByRole('row');
    expect(cells(first as HTMLElement)).toEqual([
      'Senior AI Engineer',
      'Round 2 shortlist: Senior AI Engineer',
      '3 candidates',
      '17 Nov 2026',
      'Not shared yet',
      'Waiting for decisions',
    ]);
    expect(cells(second as HTMLElement).slice(2)).toEqual(['1 candidate', '17 Nov 2026', 'Shared with 2', 'Decided']);
    expect(cells(third as HTMLElement)[4]).toBe('No active link');
    expect(
      within(table).getByRole('link', { name: 'Round 2 shortlist: Senior AI Engineer' }).getAttribute('href'),
    ).toBe(`/app/jobs/${JOB}/packs/${PACK}`);
  });

  it('Scenario: Empty workspace: says how packs are made and links to the jobs', () => {
    show({ status: 'ready', rows: [] });
    expect(
      screen.getByText(
        'No decision packs yet. In a job’s ranking, tick the candidates to decide on, then choose “Add to decision pack”.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to jobs' }).getAttribute('href')).toBe('/app/jobs');
  });

  it('Scenario: Loading and error: says so, with no partial table, and retries', async () => {
    show({ status: 'loading' });
    expect(screen.getByText('Loading decision packs…')).toBeTruthy();
    cleanup();
    const onRetry = vi.fn();
    show({ status: 'error', onRetry });
    expect(screen.getByText('We could not load decision packs. Try again.')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });
});
