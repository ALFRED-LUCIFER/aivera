// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DuplicateNote, DuplicateView } from '../domain/duplicates.ts';
import type { EvidenceCard } from '../domain/evidenceCards.ts';
import { EvidenceCards } from './EvidenceCards.tsx';

// AIV-P1-133: a source cited on two competencies carries its "Also submitted by another applicant" note on both cards,
// and "Resolve" opens one dialog. Synthetic cast only (docs/00-product/personas.md).
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const FLAG = '0190d4a2-0000-7000-8000-0000000f1a90';
const note: DuplicateNote = {
  flagId: FLAG,
  kind: 'portal_submission',
  label: 'Retrieval evaluation harness',
  name: 'Maria Santos',
  capturedAt: new Date('2026-11-14T08:00:00.000Z'),
  href: null,
  resolution: null,
};
const card = (competencyId: string, name: string): EvidenceCard => ({
  competencyId,
  name,
  weightPercent: 50,
  lead: { strength: 'medium', provenance: 'submitted' },
  items: [{ id: 'i1', excerpt: 'In week 1 the harness measured recall.', date: null, highlighted: true, own: null }],
  sources: [{ key: 's1', kind: 'text', text: 'Evaluating retrieval' }],
  claimOnly: false,
  limits: ['Shows the write-up, not who did the work.'],
  duplicates: [note],
});
const view = (over: Partial<DuplicateView> = {}): DuplicateView => ({
  flagId: null,
  onOpenChange: vi.fn(),
  resolution: null,
  onResolutionChange: vi.fn(),
  pending: false,
  failed: false,
  onConfirm: vi.fn(),
  ...over,
});
const draw = (v: DuplicateView) =>
  render(
    <IntlProvider {...intl}>
      <EvidenceCards
        cards={[card('c1', 'Retrieval and evaluation'), card('c2', 'Evaluation design')]}
        notes={[]}
        resolve={v}
      />
    </IntlProvider>,
  );

describe('EvidenceCards: a flagged source cited on two competencies', () => {
  // SAFETY: mutation check: each note mounted its own Dialog with open={view.flagId === flagId} -> this test failed (2 dialogs)
  it('shows the note on both cards, and "Resolve" on either opens one dialog', async () => {
    const closed = view();
    draw(closed);
    const resolves = screen.getAllByRole('button', { name: 'Resolve' });
    expect(resolves).toHaveLength(2);
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(resolves[1] as HTMLElement);
    expect(closed.onOpenChange).toHaveBeenCalledWith(FLAG, true);

    cleanup();
    draw(view({ flagId: FLAG }));
    const [dialog, ...more] = screen.getAllByRole('dialog');
    expect(more).toHaveLength(0);
    expect(within(dialog as HTMLElement).getAllByRole('radio')).toHaveLength(3);
  });
});

// AIV-P1-251: a CV role reads with its dates, each its own excerpt; a highlighted item marks both, a claim neither.
const role = (highlighted: boolean): EvidenceCard => ({
  ...card('c1', 'Test automation'),
  items: [{ id: 'r1', excerpt: 'Test Automation Lead', date: 'Mar 2022 – Present', highlighted, own: null }],
  sources: [{ key: 's1', kind: 'text', text: 'CV, page 1' }],
});
const drawRole = (highlighted: boolean) =>
  render(
    <IntlProvider {...intl}>
      <EvidenceCards cards={[role(highlighted)]} notes={[]} />
    </IntlProvider>,
  );
describe('EvidenceCards: a CV role with its dates', () => {
  it('reads "Test Automation Lead · Mar 2022 – Present" with the CV page; a claim is not highlighted', () => {
    drawRole(false);
    const row = screen.getByText(/Test Automation Lead/).closest('li');
    expect(row?.textContent).toBe('Test Automation Lead · Mar 2022 – Present');
    expect(row?.querySelectorAll('mark')).toHaveLength(0);
    expect(screen.getByText('CV, page 1')).toBeTruthy();
  });

  it('marks the role and its dates each as their own cited excerpt when the item backs the proven level', () => {
    drawRole(true);
    const marks = [
      ...(screen
        .getByText(/Test Automation Lead/)
        .closest('li')
        ?.querySelectorAll('mark') ?? []),
    ];
    expect(marks.map((mark) => mark.textContent)).toEqual([
      expect.stringContaining('Test Automation Lead'),
      expect.stringContaining('Mar 2022 – Present'),
    ]);
  });
});
