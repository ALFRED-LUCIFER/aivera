// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EvidenceMatrixView, EvidenceRow } from '../domain/jobEvidence.ts';
import { EvidenceMatrix } from './EvidenceMatrix.tsx';

// AIV-P1-105: the Evidence page's states, most of which the e2e spec does not reach. Synthetic cast only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const JOB = '0190d4a2-0000-7000-9000-000000001051';
const arabic = { competencyId: 'arabic', name: 'Arabic and bilingual NLP', needed: 2 };
const columns = [{ competencyId: 'llm', name: 'LLM systems in production', needed: 4 }, arabic];
const rows: EvidenceRow[] = [
  {
    personId: 'sara',
    name: 'Sara Al Qahtani',
    cells: { llm: 'strong', arabic: 'claim' },
    request: { status: 'sent', sentAt: '2026-11-18T06:00:00.000Z' },
  },
  {
    personId: 'omar',
    name: 'Omar Al Suwaidi',
    cells: { llm: 'supporting', arabic: null },
    request: { status: 'quiet', sentAt: '2026-11-10T06:00:00.000Z' },
  },
  { personId: 'arjun', name: 'Arjun Menon', cells: { llm: 'strong', arabic: 'claim' }, request: { status: 'none' } },
  { personId: 'priya', name: 'Priya Nair', cells: { llm: 'medium' }, request: { status: 'draft', sentAt: null } },
];
const view = (over: Partial<EvidenceMatrixView> = {}): EvidenceMatrixView => ({
  status: 'ready',
  jobId: JOB,
  jobTitle: 'Senior AI Engineer',
  columns,
  rows,
  requests: true,
  total: 64,
  thinnest: { column: arabic, backed: 2, top: 10 },
  topReady: false,
  onShowAll: () => {},
  ...over,
});
const show = (
  v: Parameters<typeof EvidenceMatrix>[0]['view'],
  request?: Parameters<typeof EvidenceMatrix>[0]['request'],
) =>
  render(
    <IntlProvider {...intl}>
      <EvidenceMatrix view={v} request={request} />
    </IntlProvider>,
  );

describe('EvidenceMatrix', () => {
  it("reads each row's strength words, request line and the footer", () => {
    show(view());
    expect(screen.getByRole('columnheader', { name: 'LLM systems in production needs 4' })).toBeTruthy();
    const sara = within(screen.getByRole('row', { name: /Sara Al Qahtani/ }));
    expect(sara.getByRole('link', { name: 'Sara Al Qahtani, LLM systems in production: Strong' })).toBeTruthy();
    expect(sara.getByText('Sent 18 Nov')).toBeTruthy();
    expect(screen.getByText('Sent 10 Nov · no reply')).toBeTruthy();
    expect(screen.getByText('Not needed yet')).toBeTruthy();
    expect(screen.getByText('Draft ready')).toBeTruthy();
    expect(
      screen.getByText('Showing 4 of 64. Thinnest column: Arabic and bilingual NLP, backed for 2 of the top 10.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show all 64' })).toBeTruthy();
  });

  it("opens a cell's competency on the candidate's evidence profile for this job", () => {
    show(view());
    expect(
      screen.getByRole('link', { name: 'Omar Al Suwaidi, Arabic and bilingual NLP: No evidence' }).getAttribute('href'),
    ).toBe(`/app/candidates/omar?job=${JOB}#competency-arabic`);
  });

  it('draws a claim and nothing cited as a gap in neutral ink, never an error colour or "fail"', () => {
    const { container } = show(view());
    const claim = screen.getByRole('link', { name: 'Sara Al Qahtani, Arabic and bilingual NLP: Claim' });
    expect(claim.querySelectorAll('.bg-text')).toHaveLength(0);
    expect(container.innerHTML).not.toMatch(/\b(err|danger|destructive|red)-|fail/i);
  });

  it('leaves the request column out for a member who may not read requests', () => {
    show(view({ requests: false, rows: rows.map(({ personId, name, cells }) => ({ personId, name, cells })) }));
    expect(screen.queryByRole('columnheader', { name: 'Evidence request' })).toBeNull();
  });

  it('offers the next step once the top 10 are ranked', () => {
    show(view({ topReady: true }));
    expect(screen.getByRole('link', { name: 'See the ranking' }).getAttribute('href')).toBe(
      `/app/jobs/${JOB}/candidates`,
    );
  });

  it('says nobody is assessed yet, loads, and offers a retry on error', async () => {
    show(view({ rows: [], total: 0, thinnest: null }));
    expect(
      screen.getByText("No one is assessed yet. Each candidate's evidence shows here once it is assessed."),
    ).toBeTruthy();
    cleanup();
    show({ status: 'loading' });
    expect(screen.getByText('Loading the evidence…')).toBeTruthy();
    cleanup();
    const onRetry = vi.fn();
    show({ status: 'error', onRetry });
    expect(screen.getByText('We could not load the evidence. Try again.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('Scenario: Preview, then send (AIV-P1-107): "Request evidence from 3" opens the preview it is given', async () => {
    const onPreview = vi.fn();
    show(view(), { count: 3, onPreview, preview: <p>the shared preview</p> });
    await userEvent.click(screen.getByRole('button', { name: 'Request evidence from 3' }));
    expect(onPreview).toHaveBeenCalledOnce();
    expect(screen.getByText('the shared preview')).toBeTruthy();
    expect(screen.queryByText('No drafted requests')).toBeNull();
  });

  it('Scenario: No drafts: "Request evidence", disabled with "No drafted requests"', () => {
    show(view(), { count: 0, onPreview: vi.fn(), preview: null });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Request evidence' });
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'No drafted requests',
    );
  });

  it('offers no request button to a member who may not send requests (a hiring owner)', () => {
    show(view({ requests: false }));
    expect(screen.queryByRole('button', { name: /Request evidence/ })).toBeNull();
  });
});
