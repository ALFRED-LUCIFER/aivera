// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NotesView } from '../domain/notes.ts';
import { NotesPanel } from './NotesPanel.tsx';

// AIV-P1-208: the Notes panel in its states. Synthetic cast only (Ayesha Perera, Hassan Barakat).
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const view = (over: Partial<NotesView> = {}): NotesView => ({
  notes: [],
  draft: '',
  onDraftChange: vi.fn(),
  tooLong: false,
  pending: false,
  failed: false,
  onAdd: vi.fn(),
  confirming: null,
  onConfirmChange: vi.fn(),
  onDelete: vi.fn(),
  ...over,
});

const draw = (v: NotesView) =>
  render(
    <IntlProvider {...intl}>
      <NotesPanel view={v} />
    </IntlProvider>,
  );

describe('NotesPanel', () => {
  it('says notes are not evidence, and that the job has none yet', () => {
    draw(view());
    expect(
      screen.getByText('Notes are for your team. They are not evidence and do not change the score.'),
    ).toBeTruthy();
    expect(screen.getByText('No notes yet for this job.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add note' }).className).not.toContain('bg-action');
  });

  it('lists each note with its author and the time in the workspace time zone; Delete only on the own note', () => {
    draw(
      view({
        notes: [
          {
            id: 'n2',
            body: 'Referee confirmed the dates.',
            authorName: 'Hassan Barakat',
            at: '2026-12-01T10:30:00.000Z',
            mine: false,
          },
          {
            id: 'n1',
            body: 'Phone screen: available from January.',
            authorName: 'Ayesha Perera',
            at: '2026-12-01T09:00:00.000Z',
            mine: true,
          },
        ],
      }),
    );
    const items = screen.getAllByRole('listitem');
    expect(items[0]?.textContent).toContain('Hassan Barakat');
    expect(items[1]?.textContent).toContain('Ayesha Perera');
    expect(items[1]?.textContent).toContain('13:00 (Asia/Dubai)');
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(1);
  });

  it('a 2,001-character draft names the limit on the field', () => {
    draw(view({ draft: 'a'.repeat(2001), tooLong: true }));
    const field = screen.getByLabelText('Add a note for this job');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('A note can be up to 2,000 characters.')).toBeTruthy();
  });

  it('Add note submits the draft', async () => {
    const v = view({ draft: 'Phone screen: available from January.' });
    draw(v);
    await userEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(v.onAdd).toHaveBeenCalled();
  });
});
