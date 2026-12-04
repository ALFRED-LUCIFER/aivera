// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
/** Opens every collapsed competency (AIV-P1-257), as a recruiter would. */
const openAll = () => {
  // `hidden`: an open dialog hides the page behind it from the accessibility tree.
  for (const toggle of screen.getAllByRole('button', { name: /^Show the evidence for /, hidden: true }))
    fireEvent.click(toggle);
};
const draw = (v: DuplicateView) => {
  render(
    <IntlProvider {...intl}>
      <EvidenceCards
        cards={[card('c1', 'Retrieval and evaluation'), card('c2', 'Evaluation design')]}
        notes={[]}
        resolve={v}
      />
    </IntlProvider>,
  );
  openAll();
};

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
const drawRole = (highlighted: boolean) => {
  render(
    <IntlProvider {...intl}>
      <EvidenceCards cards={[role(highlighted)]} notes={[]} />
    </IntlProvider>,
  );
  openAll();
};
describe('EvidenceCards: a CV role with its dates', () => {
  // SAFETY: mutation check: `highlighted ?` -> `true ?` in `cited` (the check removed inside the opened card) -> this
  // test failed (the claim was highlighted after opening)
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

// AIV-P1-257: each competency is collapsed to its name, weight and state until its name is pressed.
const uncited: EvidenceCard = {
  ...card('c3', 'API and contract testing'),
  lead: null,
  items: [],
  sources: [],
  limits: [],
  duplicates: [],
};
const fold = (target?: string, onTargetClosed?: () => void) => (
  <IntlProvider {...intl}>
    <EvidenceCards
      cards={[card('c1', 'Retrieval and evaluation'), uncited]}
      notes={[]}
      target={target}
      onTargetClosed={onTargetClosed}
    />
  </IntlProvider>
);
describe('EvidenceCards: collapsed per competency', () => {
  it('Scenario: Each competency is collapsed, showing its name, weight and state; nothing cited says so', () => {
    render(fold());
    const closed = within(screen.getByRole('article', { name: 'Retrieval and evaluation' }));
    expect(closed.getByRole('heading', { level: 3 }).textContent).toBe('Retrieval and evaluation · weight 50%');
    expect(closed.getByText('Medium')).toBeTruthy();
    expect(closed.getByText('Sent by the candidate')).toBeTruthy();
    expect(screen.queryByText(/harness measured recall/)).toBeNull();
    expect(screen.queryByRole('list', { name: 'Sources' })).toBeNull();
    expect(screen.queryByText(/^Limit:/)).toBeNull();
    const empty = within(screen.getByRole('article', { name: 'API and contract testing' }));
    expect(empty.getByText('No evidence is cited for this competency yet.')).toBeTruthy();
    // Nothing to open, so no toggle.
    expect(empty.queryByRole('button')).toBeNull();
  });

  it.each(['{Enter}', ' '])(
    'Scenario: Opening a competency with the keyboard (%j) and closing it again',
    async (key) => {
      render(fold());
      const toggle = screen.getByRole('button', { name: 'Show the evidence for Retrieval and evaluation' });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      toggle.focus();
      await userEvent.keyboard(key);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(toggle.getAttribute('aria-label')).toBe('Hide the evidence for Retrieval and evaluation');
      expect(screen.getByText(/harness measured recall/).closest('mark')).not.toBeNull();
      expect(screen.getByRole('list', { name: 'Sources' })).toBeTruthy();
      expect(screen.getByText(/^Limit:/).parentElement?.textContent).toBe(
        'Limit: Shows the write-up, not who did the work.',
      );
      await userEvent.keyboard(key);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByText(/harness measured recall/)).toBeNull();
      expect(document.activeElement).toBe(toggle);
    },
  );

  it.each([
    ['a cited item', 'evidence-i1'],
    ['the competency', 'competency-c1'],
  ])('Scenario: A link to %s opens its competency, and its name still closes it', (_, target) => {
    const { rerender } = render(fold());
    expect(screen.queryByText(/harness measured recall/)).toBeNull();
    rerender(fold(target));
    const item = screen.getByText(/harness measured recall/).closest('li');
    expect(item?.id).toBe('evidence-i1');
    // Focusable, so the link can move focus to it.
    expect(item?.getAttribute('tabindex')).toBe('-1');
    fireEvent.click(screen.getByRole('button', { name: 'Hide the evidence for Retrieval and evaluation' }));
    expect(screen.queryByText(/harness measured recall/)).toBeNull();
  });

  it('closing the competency a link opened tells the page, so the same link opens it again; any other close does not', () => {
    const closed = vi.fn();
    const { rerender } = render(fold('evidence-i1', closed));
    fireEvent.click(screen.getByRole('button', { name: 'Hide the evidence for Retrieval and evaluation' }));
    expect(closed).toHaveBeenCalledTimes(1);
    // The page dropped the fragment; the same link names it again.
    rerender(fold('', closed));
    rerender(fold('evidence-i1', closed));
    expect(screen.getByText(/harness measured recall/)).toBeTruthy();
    cleanup();
    closed.mockClear();
    render(fold(undefined, closed));
    fireEvent.click(screen.getByRole('button', { name: 'Show the evidence for Retrieval and evaluation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide the evidence for Retrieval and evaluation' }));
    expect(closed).not.toHaveBeenCalled();
  });
});
