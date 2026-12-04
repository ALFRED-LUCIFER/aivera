'use client';
// AIV-P1-228: "Connected apps" on the member's account page. There is no artboard; it follows the Settings pages'
// pattern (the Members table: a heading, the shared DataTable, a compact button per row and a Dialog to confirm).
// Deviations, until the canvas draws it:
// - the page is /app/account, reached from the avatar in the top bar (now a link), not from a menu: the shell has no
//   account menu, and a sidebar entry would move the shell's artboard layout;
// - one row per connection, its name ("ChatGPT", "Claude") as text from the hosts' allowlist, never a remote logo;
//   "connected" and "last used" on a line under it, in the workspace time zone, named;
// - "Disconnect" asks in a plain Dialog, not the preview-confirm card: it is the member's own change, not the
//   assistant's or a bulk action (DESIGN.md).

import { useTimeZone, useTranslations } from '@credalent/i18n/react';
import { Button, DataTable, Dialog, type DataTableColumn } from '@credalent/ui';
import { useRef, type ReactNode } from 'react';
import type { ConnectedApp, ConnectedAppsView } from '../domain/connectedApps.ts';

function AppCell({ app }: { app: ConnectedApp }) {
  const t = useTranslations('connectedApps');
  const timeZone = useTimeZone();
  return (
    <div className="flex flex-col">
      <span className="font-semibold text-text">{app.name}</span>
      <span className="text-meta text-text-2">
        {t('detail', { connectedAt: new Date(app.connectedAt), lastUsedAt: new Date(app.lastUsedAt), timeZone })}
      </span>
    </div>
  );
}

type Row = ConnectedApp & { action: ReactNode };

// Module-level cell renderers (stable across renders); the component adds the translated headers.
const cells: (Omit<DataTableColumn<Row>, 'header'> & { id: 'app' | 'actions' })[] = [
  { id: 'app', cell: (row) => <AppCell app={row} /> },
  { id: 'actions', cell: (row) => row.action },
];

export function ConnectedAppsSection({ view }: { view: ConnectedAppsView }) {
  const t = useTranslations('connectedApps');
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const columns = cells.map((column) => ({ ...column, header: t(column.id) }));
  const rows = view.apps.map((app) => ({
    ...app,
    action: (
      <Button
        size="compact"
        aria-label={t('disconnectFor', { app: app.name })}
        onClick={(event) => {
          trigger.current = event.currentTarget;
          view.onDisconnect(app.id);
        }}
      >
        {t('disconnect')}
      </Button>
    ),
  }));
  const { confirming } = view;
  return (
    <section aria-labelledby="connected-apps-title" className="flex max-w-3xl flex-col gap-3">
      <h2 id="connected-apps-title" ref={heading} tabIndex={-1} className="font-display text-section text-text">
        {t('title')}
      </h2>
      <p className="text-meta text-text-2">{t('intro')}</p>
      <output className="text-body text-text">
        {view.disconnected && t('disconnected', { app: view.disconnected })}
      </output>
      <DataTable
        caption={t('caption')}
        columns={columns}
        rows={rows}
        getRowId={(app) => app.id}
        emptyMessage={t('empty')}
      />
      {confirming && (
        <Dialog
          open
          // Kept open while the disconnect runs, so its outcome is shown.
          onOpenChange={(next) => !next && !view.pending && view.onCancel()}
          // Back to the row's button; after a disconnect its row is gone, so to the section heading instead.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (trigger.current?.isConnected ? trigger.current : heading.current)?.focus();
          }}
          closeLabel={t('close')}
          closeDisabled={view.pending}
          title={t('dialogTitle', { app: confirming.name })}
          description={t('dialogBody', { app: confirming.name })}
        >
          <div className="mt-4 flex flex-col gap-4">
            {view.failed && (
              <p role="alert" className="text-body text-err-text">
                {t('failed', { app: confirming.name })}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" disabled={view.pending} onClick={view.onCancel}>
                {t('cancel')}
              </Button>
              <Button type="button" variant="primary" disabled={view.pending} onClick={() => void view.onConfirm()}>
                {t('disconnect')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
