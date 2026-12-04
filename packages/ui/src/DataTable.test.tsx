import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BulkActionBar, type BulkAction } from './BulkActionBar.tsx';
import { DataTable, type DataTableColumn, type DataTableSort } from './DataTable.tsx';
import { FilterTabs } from './FilterTabs.tsx';

// Synthetic cast: docs/00-product/personas.md (Inbox arrivals).
type Application = { id: string; name: string; backed: number; needsAction: boolean; rubricApproved: boolean };

const inbox: Application[] = [
  { id: 'a1', name: 'Fatima Al Hammadi', backed: 52, needsAction: true, rubricApproved: true },
  { id: 'a2', name: 'Sneha Iyer', backed: 61, needsAction: false, rubricApproved: true },
  { id: 'a3', name: 'Anna Schmidt', backed: 47, needsAction: true, rubricApproved: true },
  { id: 'a4', name: 'Mark Reyes', backed: 58, needsAction: false, rubricApproved: false },
  { id: 'a5', name: 'Youssef Aziz', backed: 66, needsAction: false, rubricApproved: true },
  { id: 'a6', name: 'Paolo Garcia', backed: 39, needsAction: false, rubricApproved: true },
  { id: 'a7', name: 'Tarek Mansour', backed: 63, needsAction: false, rubricApproved: true },
];

const columns: DataTableColumn<Application>[] = [
  { id: 'name', header: 'Candidate', cell: (r) => r.name, sortable: true },
  { id: 'backed', header: 'Backed score', cell: (r) => r.backed, sortable: true, numeric: true },
];

type Preview = { title: string; ids: readonly string[] };

const filters = {
  all: () => true,
  needsAction: (r: Application) => r.needsAction,
  rubric: (r: Application) => !r.rubricApproved,
};

/** What a feature does: keeps filter, sort and selection, filters and sorts the rows, and opens the preview. */
function InboxHarness({ rows, onPreview }: { rows: Application[]; onPreview: (p: Preview) => void }) {
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [sort, setSort] = useState<DataTableSort>();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const shown = rows.filter(filters[filter]).toSorted((a, b) => {
    if (!sort) return 0;
    const key = sort.columnId as 'name' | 'backed';
    const order = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
    return sort.direction === 'ascending' ? order : -order;
  });
  const hidden = selectedIds.filter((id) => !shown.some((r) => r.id === id)).length;
  const actions: BulkAction<Preview>[] = ['Request evidence', 'Assess fully', 'Add to talent pool'].map((label) => ({
    id: label,
    label,
    preview: (ids) => ({ title: `Preview: ${label}`, ids }),
  }));
  return (
    <>
      <FilterTabs
        label="Filter applications"
        value={filter}
        onValueChange={(v) => setFilter(v as keyof typeof filters)}
        tabs={[
          { value: 'all', label: 'All', count: rows.length },
          { value: 'needsAction', label: 'Needs your action', count: rows.filter(filters.needsAction).length },
          { value: 'rubric', label: 'Rubric not approved', count: rows.filter(filters.rubric).length },
        ]}
      />
      <DataTable
        caption="Applications"
        columns={columns}
        rows={shown}
        getRowId={(r) => r.id}
        sort={sort}
        onSortChange={setSort}
        selection={{
          selectedIds,
          onSelectedIdsChange: setSelectedIds,
          allLabel: 'Select all shown',
          rowLabel: (r) => `Select ${r.name}`,
        }}
        emptyMessage="No applications yet."
      />
      <BulkActionBar
        label="Bulk actions"
        selectedIds={selectedIds}
        selectedLabel={`${selectedIds.length} selected`}
        hiddenLabel={hidden ? `${hidden} hidden by the filter` : undefined}
        previewNote="Bulk actions always show a preview first."
        actions={actions}
        onPreview={onPreview}
      />
    </>
  );
}

const bodyNames = () =>
  within(screen.getAllByRole('rowgroup')[1] as HTMLElement)
    .getAllByRole('row')
    .map((row) => within(row).getAllByRole('cell')[1]?.textContent);

describe('Scenario: Selecting rows reveals the bulk-action bar', () => {
  // SAFETY: mutation check: rendered the bar's actions when nothing is selected -> 'shows "2 selected", the three actions and the preview line' failed
  it('shows "2 selected", the three actions and the preview line', async () => {
    render(<InboxHarness rows={inbox} onPreview={vi.fn()} />);
    expect(screen.getAllByRole('row')).toHaveLength(8); // header + 7
    expect(screen.queryByRole('button', { name: 'Request evidence' })).toBeNull();
    expect(screen.queryByText('Bulk actions always show a preview first.')).toBeNull();
    expect(screen.queryByRole('region')).toBeNull(); // the closed bar is not an empty landmark

    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Youssef Aziz' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Paolo Garcia' }));

    expect(screen.getByRole('status').textContent).toBe('2 selected');
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toBeTruthy();
    for (const name of ['Request evidence', 'Assess fully', 'Add to talent pool']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    expect(screen.getByText('Bulk actions always show a preview first.')).toBeTruthy();
  });

  // SAFETY: mutation check: dropped the indeterminate assignment -> 'select-all is mixed while some rows are ticked, then ticks and clears every row' failed
  it('select-all is mixed while some rows are ticked, then ticks and clears every row', async () => {
    render(<InboxHarness rows={inbox} onPreview={vi.fn()} />);
    const all = screen.getByRole('checkbox', { name: 'Select all shown' }) as HTMLInputElement;
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Youssef Aziz' }));
    expect(all.indeterminate).toBe(true);
    expect(all.checked).toBe(false);

    await userEvent.click(all);
    expect(all.indeterminate).toBe(false);
    expect(screen.getByRole('status').textContent).toBe('7 selected');

    await userEvent.click(all);
    expect(screen.getAllByRole('checkbox').every((c) => !(c as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('');
  });

  // SAFETY: mutation check: dropped hiddenLabel from the bar's status -> 'select-all ticks only the rows shown…' failed
  it('select-all ticks only the rows shown, and the bar says how many selected rows the filter hides', async () => {
    render(<InboxHarness rows={inbox} onPreview={vi.fn()} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Youssef Aziz' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Needs your action 2' }));
    expect(screen.getByRole('status').textContent).toBe('1 selected · 1 hidden by the filter');

    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all shown' }));
    expect(screen.getByRole('status').textContent).toBe('3 selected · 1 hidden by the filter');

    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all shown' })); // clears the shown rows only
    expect(screen.getByRole('status').textContent).toBe('1 selected · 1 hidden by the filter');

    await userEvent.click(screen.getByRole('radio', { name: 'All 7' }));
    expect(screen.getByRole('status').textContent).toBe('1 selected');
  });

  it('each checkbox is inside a 40px label target', () => {
    render(<InboxHarness rows={inbox} onPreview={vi.fn()} />);
    const label = screen.getByRole('checkbox', { name: 'Select Youssef Aziz' }).closest('label');
    expect(label?.className.split(' ')).toEqual(expect.arrayContaining(['min-h-10', 'pointer-coarse:min-h-11']));
  });
});

const bar = (action: BulkAction<object>) => (
  <BulkActionBar
    label="Bulk actions"
    selectedIds={['a5']}
    selectedLabel="1"
    previewNote=""
    actions={[action]}
    onPreview={vi.fn()}
  />
);

describe('Scenario: A bulk action opens a preview, never a direct change', () => {
  // SAFETY: mutation check: called the action handler with [] instead of selectedIds -> 'hands the preview built from the selected ids to the caller and changes nothing' failed
  it('hands the preview built from the selected ids to the caller and changes nothing', async () => {
    const onPreview = vi.fn();
    render(<InboxHarness rows={inbox} onPreview={onPreview} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Youssef Aziz' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Paolo Garcia' }));
    await userEvent.click(screen.getByRole('button', { name: 'Request evidence' }));

    expect(onPreview).toHaveBeenCalledExactlyOnceWith({ title: 'Preview: Request evidence', ids: ['a5', 'a6'] });
    // The selection stays, so cancelling the preview loses nothing.
    expect(screen.getByRole('status').textContent).toBe('2 selected');
  });

  // Proven by `pnpm typecheck`, which checks each @ts-expect-error.
  // SAFETY: mutation check: dropped `& { then?: never }` from BulkPreviewHandler -> 'the handler type returns a preview; a mutation does not type-check' failed in tsc (unused @ts-expect-error)
  it('the handler type returns a preview; a mutation does not type-check', () => {
    const createRequest = vi.fn(async (_ids: readonly string[]) => {});
    // @ts-expect-error a handler that returns a promise is a direct change, not a preview
    bar({ id: 'x', label: 'Request evidence', preview: (ids) => createRequest(ids) });
    // @ts-expect-error a handler that returns nothing is a direct change, not a preview
    bar({ id: 'x', label: 'Request evidence', preview: (ids) => void createRequest(ids) });
    bar({ id: 'x', label: 'Request evidence', preview: (ids) => ({ ids }) });
    expect(createRequest).not.toHaveBeenCalled();
  });
});

describe('Scenario: Sorting is announced', () => {
  // SAFETY: mutation check: numeric columns sort ascending first, and aria-sort removed -> 'activating "Backed score" sorts descending…' failed
  it('activating "Backed score" sorts descending and sets aria-sort, a second press flips it', async () => {
    render(<InboxHarness rows={inbox} onPreview={vi.fn()} />);
    const header = screen.getByRole('columnheader', { name: 'Backed score' });
    expect(header.hasAttribute('aria-sort')).toBe(false);

    await userEvent.click(within(header).getByRole('button', { name: 'Backed score' }));
    expect(header.getAttribute('aria-sort')).toBe('descending');
    expect(bodyNames()[0]).toBe('Youssef Aziz');
    expect(bodyNames().at(-1)).toBe('Paolo Garcia');

    await userEvent.keyboard('{Enter}');
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    expect(bodyNames()[0]).toBe('Paolo Garcia');
  });

  it('a text column sorts ascending first and only the active column carries a direction', async () => {
    render(<InboxHarness rows={inbox} onPreview={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Candidate' }));
    expect(screen.getByRole('columnheader', { name: 'Candidate' }).getAttribute('aria-sort')).toBe('ascending');
    expect(screen.getByRole('columnheader', { name: 'Backed score' }).hasAttribute('aria-sort')).toBe(false);
    expect(bodyNames()[0]).toBe('Anna Schmidt');
  });
});

describe('Scenario: Filter tabs show counts and work by keyboard', () => {
  const five = inbox.slice(0, 5);

  // Native radios: the browser gives one Tab stop and the arrow keys (in the reading direction); this proves the wiring.
  // SAFETY: mutation check: dropped onValueChange from FilterTabs -> 'right arrow selects…' failed
  it('right arrow selects "Needs your action" and the table shows 2 rows', async () => {
    render(<InboxHarness rows={five} onPreview={vi.fn()} />);
    const group = screen.getByRole('radiogroup', { name: 'Filter applications' });
    const names = within(group)
      .getAllByRole('radio')
      .map((r) => r.closest('label')?.textContent);
    expect(names).toEqual(['All 5', 'Needs your action 2', 'Rubric not approved 1']);

    await userEvent.tab();
    expect(document.activeElement).toBe(within(group).getByRole('radio', { name: 'All 5' }));
    await userEvent.keyboard('{ArrowRight}');

    const needs = within(group).getByRole('radio', { name: 'Needs your action 2' });
    expect(needs).toHaveProperty('checked', true);
    expect(document.activeElement).toBe(needs);
    expect(screen.getAllByRole('row')).toHaveLength(3); // header + 2

    await userEvent.tab(); // one Tab stop: the next Tab leaves the tabs
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Select all shown' }));
  });

  it('draws the checked tab with the ink underline and keeps the 40px target', () => {
    render(<InboxHarness rows={five} onPreview={vi.fn()} />);
    const tab = screen.getByRole('radio', { name: 'All 5' });
    expect(tab.className).toContain('sr-only');
    expect(tab.closest('label')?.className.split(' ')).toEqual(
      expect.arrayContaining(['has-checked:border-action', 'min-h-10', 'pointer-coarse:min-h-11']),
    );
  });
});

describe('Scenario: Empty, loading and error states', () => {
  const base = {
    caption: 'Applications',
    columns,
    getRowId: (r: Application) => r.id,
    emptyMessage: 'No applications yet.',
    selection: {
      selectedIds: [],
      onSelectedIdsChange: vi.fn(),
      allLabel: 'Select all shown',
      rowLabel: () => 'Select',
    },
  };

  it('no rows: the caller’s empty message and no header checkbox', () => {
    render(<DataTable {...base} rows={[]} />);
    expect(screen.getByText('No applications yet.')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  // SAFETY: mutation check: SKELETON_ROWS 5 -> 3, dropped aria-busy, and emptied the loading status -> 'loading: 5 skeleton rows…' failed
  it('loading: 5 skeleton rows with aria-busy="true", and the loading label is announced', () => {
    const { rerender } = render(<DataTable {...base} rows={[]} loading loadingLabel="Loading applications" />);
    expect(screen.getByRole('status').textContent).toBe('Loading applications');
    const table = screen.getByRole('table', { name: 'Applications' });
    expect(table.getAttribute('aria-busy')).toBe('true');
    expect(within(screen.getAllByRole('rowgroup')[1] as HTMLElement).getAllByRole('row')).toHaveLength(5);
    expect(screen.queryByText('No applications yet.')).toBeNull();

    rerender(<DataTable {...base} rows={inbox} loadingLabel="Loading applications" />);
    expect(screen.getByRole('status').textContent).toBe('');
  });

  // SAFETY: mutation check: dropped role="alert" from the error message -> 'error: "Could not load this list."…' failed
  it('error: "Could not load this list." with a "Try again" button', async () => {
    const onRetry = vi.fn();
    render(
      <DataTable
        {...base}
        rows={inbox}
        error={{ message: 'Could not load this list.', retryLabel: 'Try again', onRetry }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe('Could not load this list.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.queryByText('Youssef Aziz')).toBeNull();
    expect(screen.getByRole('table').hasAttribute('aria-busy')).toBe(false);
  });
});

describe('DataTable structure', () => {
  it('is a real table named by its caption, with column headers, in its own scroll box, with a footer slot', () => {
    render(
      <DataTable
        caption="Applications"
        columns={columns}
        rows={inbox}
        getRowId={(r) => r.id}
        emptyMessage=""
        footer={<button type="button">Show more</button>}
      />,
    );
    const table = screen.getByRole('table', { name: 'Applications' });
    expect(table.tagName).toBe('TABLE');
    expect(screen.getAllByRole('columnheader').map((h) => h.getAttribute('scope'))).toEqual(['col', 'col']);
    expect(table.parentElement?.className).toContain('overflow-auto');
    expect(table.querySelector('thead')?.className).toContain('sticky');
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
    // Without onSortChange or selection there are no sort buttons and no checkbox column.
    expect(screen.queryAllByRole('button')).toHaveLength(1);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(within(screen.getAllByRole('row')[1] as HTMLElement).getAllByRole('cell')[1]?.className).toContain(
      'text-end',
    );
  });
});

const decade = (r: Application) => (r.backed < 50 ? `${Math.floor(r.backed / 10) * 10}` : null);

describe('Grouped rows (AIV-P1-244)', () => {
  it('puts each run of rows with one key in its own <tbody>, headed by a row-group header; ungrouped rows have none', () => {
    render(
      <DataTable
        caption="Applications"
        columns={columns}
        rows={inbox.toSorted((a, b) => b.backed - a.backed)}
        getRowId={(r) => r.id}
        group={{ key: decade, heading: (r) => `Up to ${decade(r)}s` }}
        emptyMessage=""
      />,
    );
    const bodies = screen.getAllByRole('rowgroup').slice(1);
    expect(bodies.map((body) => within(body).queryByRole('rowheader')?.textContent ?? null)).toEqual([
      null,
      'Up to 40s',
      'Up to 30s',
    ]);
    const header = within(bodies[1] as HTMLElement).getByRole('rowheader');
    expect([header.getAttribute('scope'), header.getAttribute('colspan')]).toEqual(['rowgroup', '2']);
    expect(
      within(bodies[1] as HTMLElement)
        .getAllByRole('row')
        .map((row) => row.textContent),
    ).toEqual(['Up to 40s', 'Anna Schmidt47']);
  });
});

describe('Scenario: A table wider than its box can be scrolled by keyboard', () => {
  let width = 1200;
  const resized: (() => void)[] = [];
  beforeEach(() => {
    width = 1200;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {
          resized.at(-1)?.();
        }
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() => width);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 800);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // mutation check: `if (scrolls)` -> `if (false)` -> this test failed (no region named "Applications")
  it('the scroll box takes focus and is a named region only while the table overflows it', () => {
    render(
      <DataTable caption="Applications" columns={columns} rows={inbox} getRowId={(r) => r.id} emptyMessage="None" />,
    );
    expect(screen.getByRole('region', { name: 'Applications' }).tabIndex).toBe(0);
    width = 600;
    act(() => resized.forEach((update) => update()));
    expect(screen.queryByRole('region')).toBeNull();
  });

  // mutation check: dropped the focusable-descendant check -> this test failed (a region beside the sort buttons)
  it('adds no tab stop when the table has controls of its own to scroll it by', () => {
    render(
      <DataTable
        caption="Applications"
        columns={columns}
        rows={inbox}
        getRowId={(r) => r.id}
        sort={{ columnId: 'name', direction: 'ascending' }}
        onSortChange={() => {}}
        emptyMessage="None"
      />,
    );
    expect(screen.queryByRole('region')).toBeNull();
  });
});
