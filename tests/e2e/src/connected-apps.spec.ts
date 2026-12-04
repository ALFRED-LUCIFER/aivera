import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P1-228, a J1 step: Ayesha Perera opens her account from the avatar and sees the assistants connected as her,
// Claude since 3 Dec 2026 and ChatGPT since 4 Dec 2026, in the workspace time zone; she disconnects Claude, and its
// token and refresh token stop at once, audited. Rami Panel, an interviewer, has none. Grants are rows written here with
// known tokens (the OAuth flow itself is oauth.spec.ts). Another person's grant id refused by the server action is
// apps/web/src/features/connected-apps/services/disconnect.test.ts and tests/integration/src/oauth.test.ts; the page's
// load failure is apps/web/src/app/(recruiter)/app/account/error.test.tsx. Serial: the list runs see both grants,
// before one is disconnected.
test.describe.configure({ mode: 'serial' });

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CLIENT_ID = 'https://claude.ai/oauth/client-metadata.json';
const secret = () => randomBytes(32).toString('base64url');
const sha256 = (value: string) => createHash('sha256').update(value).digest('base64url');

let ayesha: string;
let rami: string;
let workspaceId: string;
let ayeshaId: string;
const claude = { id: randomUUID(), accessToken: secret(), refreshToken: secret() };

/** A grant exchanged at `connectedAt`, live for 30 days from now, with a 10-minute access token and its refresh token. */
async function grant(
  userId: string,
  redirect: string,
  connectedAt: string,
  baseURL: string,
  tokens = { id: randomUUID(), accessToken: secret(), refreshToken: secret() },
) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    await db.execute(
      sql`insert into identity.oauth_grant (id, user_id, client_id, redirect_uri, resource, code_challenge, code_hash,
            code_expires_at, code_used_at, ends_at, access_token_hash, access_token_expires_at)
          values (${tokens.id}, ${userId}, ${CLIENT_ID}, ${redirect}, ${`${baseURL}/api/mcp`}, ${sha256(secret())},
            ${sha256(secret())}, ${connectedAt}, ${connectedAt}, now() + interval '30 days', ${sha256(tokens.accessToken)},
            now() + interval '10 minutes')`,
    );
    await db.execute(
      sql`insert into identity.oauth_refresh_token (token_hash, grant_id) values (${sha256(tokens.refreshToken)}, ${tokens.id})`,
    );
  } finally {
    await db.$client.end();
  }
}

/** The connector's audit entries about Ayesha, read in this spec's workspace. */
async function audited() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => [
      ...(await tx.execute<{ action: string; actor_id: string; note: string; after: unknown }>(
        sql`select action, actor_id, note, after from audit.entry where action = 'connector.grant_revoked'`,
      )),
    ]);
  } finally {
    await db.$client.end();
  }
}

test.beforeAll(async ({ baseURL }) => {
  const stamp = Date.now();
  ayesha = `ap+apps-${stamp}@example.com`;
  rami = `rami+apps-${stamp}@example.com`;
  ({ workspaceId, creatorUserId: ayeshaId } = await approvedWorkspace(ayesha, `Meridian Talent ${stamp}`));
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const ramiId = await syntheticUser(db, rami);
    await withWorkspace(db, workspaceId, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status)
          values (${workspaceId}, ${ramiId}, 'interviewer', 'active')`,
      ),
    );
  } finally {
    await db.$client.end();
  }
  await grant(ayeshaId, CLAUDE, '2026-12-03T06:00:00Z', baseURL ?? '', claude);
  await grant(ayeshaId, CHATGPT, '2026-12-04T06:00:00Z', baseURL ?? '');
});

async function open(page: Page, context: BrowserContext, baseURL: string | undefined, email: string, theme = 'light') {
  await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
  await signIn(page, { email });
  await page
    .getByRole('banner')
    .getByRole('link', { name: /^Your account, signed in as / })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your account' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Connected apps' })).toBeVisible();
}

const table = (page: Page) => page.getByRole('table', { name: 'Apps connected to your account' });
const disconnect = (page: Page, app: string) => page.getByRole('button', { name: `Disconnect ${app}`, exact: true });
const dialog = (page: Page, app: string) => page.getByRole('dialog', { name: `Disconnect ${app}?` });
const mcpCall = (request: APIRequestContext, token: string) =>
  request.post('/api/mcp', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });

for (const theme of themes)
  test(`Scenario: The list shows each connection, accessible in both themes and by keyboard (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL, ayesha, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const rows = table(page).getByRole('row');
    await expect(rows.nth(1)).toContainText('Claude');
    await expect(rows.nth(1)).toContainText(
      /connected 3 Dec 2026 · last used \d{1,2} \w{3} \d{4}, \d{2}:\d{2} \(Asia\/Dubai\)/,
    );
    await expect(rows.nth(2)).toContainText('ChatGPT');
    await expect(rows.nth(2)).toContainText('connected 4 Dec 2026 · last used ');
    // Each "Disconnect" is a real button named for its app.
    await expect(disconnect(page, 'Claude')).toHaveJSProperty('tagName', 'BUTTON');
    await expect(disconnect(page, 'ChatGPT')).toBeVisible();
    await expectAccessible(page);
    // Keyboard: Enter opens the confirmation; Escape closes it and focus returns to the row's button. Retried until
    // React has hydrated: before that Enter reaches no handler.
    await expect(async () => {
      await disconnect(page, 'Claude').focus();
      await page.keyboard.press('Enter');
      await expect(dialog(page, 'Claude')).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expectAccessible(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page, 'Claude')).toBeHidden();
    await expect(disconnect(page, 'Claude')).toBeFocused();
    expect(await audited()).toEqual([]);
  });

test('Scenario: Empty state: Rami Panel, an interviewer, has never connected an assistant', async ({
  page,
  context,
  baseURL,
}) => {
  await open(page, context, baseURL, rami);
  await expect(table(page)).toContainText('No apps are connected to your account.');
  await expect(page.getByRole('button', { name: /^Disconnect/ })).toHaveCount(0);
  await expectAccessible(page);
});

test('Scenario: Disconnect stops the assistant; a failed disconnect changes nothing and says so', async ({
  page,
  context,
  baseURL,
  request,
}) => {
  expect((await mcpCall(request, claude.accessToken)).status()).not.toBe(401);
  await open(page, context, baseURL, ayesha);

  // The server cannot be reached: the confirmation stays open with the reason, and nothing changed.
  await page.route('**/app/account', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.fallback(),
  );
  await expect(async () => {
    await disconnect(page, 'Claude').click();
    await expect(dialog(page, 'Claude')).toBeVisible({ timeout: 1000 });
  }).toPass();
  await dialog(page, 'Claude').getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(dialog(page, 'Claude').getByRole('alert')).toHaveText(
    'Claude could not be disconnected. Nothing was changed. Try again.',
  );
  expect((await mcpCall(request, claude.accessToken)).status()).not.toBe(401);
  await page.unroute('**/app/account');

  // Confirmed by keyboard.
  await dialog(page, 'Claude').getByRole('button', { name: 'Disconnect', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page, 'Claude')).toBeHidden();
  await expect(page.getByRole('status')).toHaveText('Claude is disconnected.');
  await expect(table(page).getByText('Claude', { exact: true })).toHaveCount(0);
  await expect(table(page).getByText('ChatGPT', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Connected apps' })).toBeFocused();

  // Claude's next tool call gets 401 and its refresh is refused.
  expect((await mcpCall(request, claude.accessToken)).status()).toBe(401);
  const refreshed = await request.post('/oauth/token', {
    form: { grant_type: 'refresh_token', refresh_token: claude.refreshToken, client_id: CLIENT_ID },
  });
  expect(refreshed.status()).toBe(400);
  expect(await refreshed.json()).toEqual({ error: 'invalid_grant' });
  expect(await audited()).toEqual([
    { action: 'connector.grant_revoked', actor_id: ayeshaId, note: 'user_revoked', after: { grantId: claude.id } },
  ]);

  await page.reload();
  await expect(table(page).getByText('Claude', { exact: true })).toHaveCount(0);
});
