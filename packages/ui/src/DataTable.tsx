'use client';

import { useCallback, type ReactNode } from 'react';
import { Button } from './Button.tsx';
import { Skeleton } from './Card.tsx';
import { Checkbox } from './Checkbox.tsx';
import { cx } from './cx.ts';

/** Built in the feature's component, where headers come from t() (ADR-003 keeps React and i18n out of `domain/`). */
export type DataTableColumn<Row> = {
  id: string;
  header: string;
  cell: (row: Row) => ReactNode;
  sortable?: boolean;
  /** Right-aligned tabular figures; sorts descending first (highest score on top). */
  numeric?: boolean;
};

export type SortDirection = 'ascending' | 'descending';
export type DataTableSort = { columnId: string; direction: SortDirection };

export type DataTableSelection<Row> = {
  selectedIds: readonly string[];
  onSelectedIdsChange: (ids: string[]) => void;
  /**
   * Names the select-all checkbox. Select-all means "all rows shown": it ticks or clears the visible rows only, and ids
   * the filter hides stay as they are. Say so in the label, e.g. "Select all 7 shown", and tell the bulk bar about
   * hidden selected rows (BulkActionBar `hiddenLabel`) or clear the selection when the filter changes.
   */
  allLabel: string;
  /** Names a row's checkbox, e.g. "Select Youssef Aziz". */
  rowLabel: (row: Row) => string;
};

export type DataTableProps<Row> = {
  /** Names the table for assistive technology. */
  caption: string;
  columns: DataTableColumn<Row>[];
  rows: Row[];
  getRowId: (row: Row) => string;
  /** Controlled by the caller, which sorts the rows (often on the server). */
  sort?: DataTableSort | undefined;
  onSortChange?: (sort: DataTableSort) => void;
  /** Adds the "Select" checkbox column. */
  selection?: DataTableSelection<Row>;
  /**
   * Consecutive rows with the same non-null key are one <tbody>, headed by a row-group header naming them (a ranking's
   * tied band, AIV-P1-244). Rows with a null key are not grouped. The caller orders the rows.
   */
  group?: { key: (row: Row) => string | null; heading: (row: Row) => ReactNode };
  /** Shown when there are no rows. */
  emptyMessage: ReactNode;
  loading?: boolean;
  /** Announced while loading, e.g. "Loading applications", from i18n. */
  loadingLabel?: string | undefined;
  error?: { message: string; retryLabel: string; onRetry: () => void };
  /** Under the table: "Showing 7 of 64 …" and the caller's "Show more" button. */
  footer?: ReactNode;
  /** For layout; give a max height here to keep the sticky header in view inside the box. */
  className?: string;
};

const SKELETON_ROWS = 5;
const cellBase = 'border-b border-border px-3 py-2.5 align-middle';

/**
 * A real <table> in its own scroll box, so a wide table scrolls inside the box at phone width, never the page.
 * Empty, loading and error replace the body; the header stays so the columns are still announced.
 */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  getRowId,
  sort,
  onSortChange,
  selection,
  group,
  emptyMessage,
  loading = false,
  loadingLabel,
  error,
  footer,
  className,
}: DataTableProps<Row>) {
  // WCAG 2.1.1: a table wider or taller than its box scrolls inside it. With nothing focusable inside to scroll it by
  // keyboard, the box then takes focus and is named, as a region (axe scrollable-region-focusable); otherwise no tab stop.
  const focusWhenScrolling = useCallback(
    (box: HTMLDivElement | null) => {
      if (!box || typeof ResizeObserver === 'undefined') return;
      const update = () => {
        const scrolls =
          (box.scrollWidth > box.clientWidth || box.scrollHeight > box.clientHeight) &&
          !box.querySelector('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])');
        for (const [name, value] of [
          ['tabindex', '0'],
          ['role', 'region'],
          ['aria-label', caption],
        ] as const)
          if (scrolls) box.setAttribute(name, value);
          else box.removeAttribute(name);
      };
      const observer = new ResizeObserver(update);
      observer.observe(box);
      if (box.firstElementChild) observer.observe(box.firstElementChild);
      return () => observer.disconnect();
    },
    [caption],
  );
  const ids = rows.map(getRowId);
  const selected = new Set(selection?.selectedIds);
  const selectedHere = ids.filter((id) => selected.has(id)).length;
  // Empty means nothing to select: no select-all box (Gherkin: "no header checkbox").
  const showSelect = selection && !loading && !error && rows.length > 0;
  const span = columns.length + (showSelect ? 1 : 0);

  const toggleAll = () =>
    selection?.onSelectedIdsChange(
      selectedHere === ids.length
        ? [...selected].filter((id) => !ids.includes(id))
        : [...new Set([...selected, ...ids])],
    );
  const toggleRow = (id: string) =>
    selection?.onSelectedIdsChange(selected.has(id) ? [...selected].filter((s) => s !== id) : [...selected, id]);

  const nextSort = (column: DataTableColumn<Row>): DataTableSort => {
    const first: SortDirection = column.numeric ? 'descending' : 'ascending';
    const flip: SortDirection = sort?.direction === 'ascending' ? 'descending' : 'ascending';
    return { columnId: column.id, direction: sort?.columnId === column.id ? flip : first };
  };

  let body: ReactNode;
  // Runs of consecutive rows with the same group key (null: not grouped), each its own <tbody>.
  const runs: { key: string | null; rows: Row[] }[] = [];
  if (error) {
    body = (
      <tr>
        <td colSpan={span} className={cx(cellBase, 'py-6 text-center')}>
          <p role="alert" className="mb-3 text-body text-text">
            {error.message}
          </p>
          <Button onClick={error.onRetry}>{error.retryLabel}</Button>
        </td>
      </tr>
    );
  } else if (loading) {
    body = Array.from({ length: SKELETON_ROWS }, (_, i) => (
      <tr key={i}>
        {columns.map((column) => (
          <td key={column.id} className={cellBase}>
            <Skeleton className="h-4" />
          </td>
        ))}
      </tr>
    ));
  } else if (rows.length === 0) {
    body = (
      <tr>
        <td colSpan={span} className={cx(cellBase, 'py-6 text-center text-text-2')}>
          {emptyMessage}
        </td>
      </tr>
    );
  } else {
    for (const row of rows) {
      const key = group?.key(row) ?? null;
      const last = runs.at(-1);
      if (last?.key === key) last.rows.push(row);
      else runs.push({ key, rows: [row] });
    }
  }
  const rowsOf = (run: Row[]) =>
    run.map((row) => {
      const id = getRowId(row);
      return (
        <tr key={id} className="hover:bg-surface-subtle has-checked:bg-surface-subtle">
          {showSelect && (
            <td className={cx(cellBase, 'w-12 py-0')}>
              <Checkbox
                checked={selected.has(id)}
                onChange={() => toggleRow(id)}
                label={<span className="sr-only">{selection.rowLabel(row)}</span>}
                className="w-full justify-center"
              />
            </td>
          )}
          {columns.map((column) => (
            <td key={column.id} className={cx(cellBase, column.numeric ? 'text-end tabular-nums' : 'text-start')}>
              {column.cell(row)}
            </td>
          ))}
        </tr>
      );
    });

  return (
    <div
      className={cx('flex flex-col overflow-hidden rounded-card border border-border bg-surface shadow-1', className)}
    >
      {/* The status stays mounted so a change of its text is announced; the table carries aria-busy. */}
      {loadingLabel && <output className="sr-only">{loading ? loadingLabel : ''}</output>}
      <div ref={focusWhenScrolling} className="min-h-0 overflow-auto">
        <table aria-busy={loading || undefined} className="w-full border-separate border-spacing-0 text-body text-text">
          <caption className="sr-only">{caption}</caption>
          {/* shortcut: the header sticks inside the table's own scroll box only, so it stays in view only when the caller
              gives the table a max height; upgrade to a page-level sticky header when a screen needs it without one. */}
          <thead className="sticky top-0 z-10 bg-surface-subtle text-meta font-semibold text-text-2">
            <tr>
              {showSelect && (
                <th scope="col" className={cx(cellBase, 'w-12 py-0')}>
                  <Checkbox
                    checked={selectedHere === ids.length}
                    ref={(input) => {
                      if (input) input.indeterminate = selectedHere > 0 && selectedHere < ids.length;
                    }}
                    onChange={toggleAll}
                    label={<span className="sr-only">{selection.allLabel}</span>}
                    className="w-full justify-center"
                  />
                </th>
              )}
              {columns.map((column) => {
                const sortable = column.sortable && onSortChange;
                const active = sortable && sort?.columnId === column.id;
                const align = column.numeric ? 'text-end' : 'text-start';
                return (
                  <th
                    key={column.id}
                    scope="col"
                    // APG sortable table: aria-sort only on the sorted header.
                    // shortcut: a sort change is not announced live (some screen readers ignore an aria-sort change),
                    // upgrade with a polite status message if user testing shows people miss it.
                    aria-sort={active ? sort?.direction : undefined}
                    className={cx(cellBase, align, sortable && 'py-0')}
                  >
                    {sortable ? (
                      <button
                        type="button"
                        onClick={() => onSortChange(nextSort(column))}
                        className={cx(
                          'inline-flex min-h-10 cursor-pointer items-center gap-1 font-semibold pointer-coarse:min-h-11',
                          'hover:text-text',
                          active && 'text-text',
                        )}
                      >
                        {column.header}
                        <SortIcon direction={active ? sort?.direction : undefined} />
                      </button>
                    ) : (
                      column.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          {runs.length === 0 ? (
            <tbody>{body}</tbody>
          ) : (
            runs.map(({ key, rows: run }, i) => (
              <tbody key={`${key ?? 'rows'}-${i}`}>
                {key !== null && group && run[0] !== undefined && (
                  <tr>
                    <th
                      scope="rowgroup"
                      colSpan={span}
                      className={cx(cellBase, 'bg-surface-subtle text-start text-meta font-semibold text-text')}
                    >
                      {group.heading(run[0])}
                    </th>
                  </tr>
                )}
                {rowsOf(run)}
              </tbody>
            ))
          )}
        </table>
      </div>
      {footer && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-meta text-text-2">
          {footer}
        </div>
      )}
    </div>
  );
}

const sortPaths = { ascending: 'm4 10 4-4 4 4', descending: 'm4 6 4 4 4-4', none: 'm5 6 3-3 3 3M5 10l3 3 3-3' };

function SortIcon({ direction }: { direction: SortDirection | undefined }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
    >
      <path d={sortPaths[direction ?? 'none']} />
    </svg>
  );
}
