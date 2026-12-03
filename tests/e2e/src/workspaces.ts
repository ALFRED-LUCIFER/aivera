import { createAudit } from '@credalent/audit/composition';
import { withWorkspace } from '@credalent/db';
import { createDb, type Db } from '@credalent/db/client';
import { createIdentity } from '@credalent/identity/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { expect, type Browser, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';

// Helpers for specs that sign up a fresh workspace through the app (AIV-P1-001) and decide it in the operator console
// (AIV-P2-039), or make one approved through the contracts. While "New workspaces need approval" is on (the default,
// migration ops 0001), a sign-up waits.

export const PIA = 'pia.platform@example.com';
export const WAITING =
  'A Credalent operator reviews every new workspace (your company’s private space in Credalent) before it opens. You can sign out and come back once it is ' +
  'approved: your desk opens when you sign in.';

/** A new synthetic address signs in, creates workspace `name` and lands on its waiting page; its own browser context. */
export async function signUpWorkspace(browser: Browser, baseURL: string, email: string, name: string) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signIn(page, { email });
  await page.getByLabel('Company').fill(name);
  await page.getByLabel('What do you hire for most?').selectOption({ label: 'AI and LLM engineering' });
  await page.getByRole('button', { name: 'Create your workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByText(WAITING)).toBeVisible();
  return { page, context };
}

/** The workspace's row on /ops/approvals; `page` must be signed in as an operator. */
export const approvalRow = (page: Page, name: string) =>
  page.getByRole('table', { name: 'Workspaces waiting for approval' }).getByRole('row').filter({ hasText: name });

/**
 * Workspace `name`, signed up by `creatorEmail` and approved by Pia, made through the modules' contracts as seed.ts
 * makes the cast. Through the screens, the sign-up and the approval took half of a 30 s spec on a CI runner;
 * ops-approvals.spec.ts proves those screens. The creator lands in it on sign-in.
 */
export async function approvedWorkspace(
  creatorEmail: string,
  name: string,
): Promise<{ workspaceId: string; creatorUserId: string }> {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const workspaces = createWorkspaces(db, createAudit(db));
    const creatorUserId = await syntheticUser(db, creatorEmail);
    const { id } = await workspaces.createWorkspace({
      name,
      company: name,
      hiringFocus: 'AI and LLM engineering',
      synthetic: true,
      needsApproval: true,
      creatorUserId,
    });
    await workspaces.changeStatus({
      operatorId: await syntheticUser(db, PIA),
      workspaceId: id,
      change: 'approve',
      reason: '',
    });
    return { workspaceId: id, creatorUserId };
  } finally {
    await db.$client.end();
  }
}

/**
 * The templates of the emails queued for the decision on `creatorEmail`'s workspace (AIV-P2-039), caused by its id: read
 * inside that workspace, as the app does. The creator's active workspace is the one they signed up.
 */
export async function decisionEmails(creatorEmail: string): Promise<string[]> {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const [user] = await db.execute<{ id: string }>(sql`select id from identity."user" where email = ${creatorEmail}`);
    const workspaceId = (await createWorkspaces(db, createAudit(db)).activeWorkspace(user?.id ?? '')) ?? '';
    const rows = await withWorkspace(db, workspaceId, (tx) =>
      tx.execute<{ template: string }>(
        sql`select template from notifications.message where caused_by = ${workspaceId}`,
      ),
    );
    return rows.map((row) => row.template);
  } finally {
    await db.$client.end();
  }
}

/** The synthetic user `email`, named as the mocked tenant names people (the email's local part), so a later sign-in renames nobody. */
export const syntheticUser = async (db: Db, email: string) =>
  (
    await createIdentity(db, { trustedIssuer: 'e2e-seed' }).upsertUserFromIdToken({
      issuer: 'e2e-seed',
      subject: email,
      email,
      emailVerified: true,
      displayName: email.slice(0, email.indexOf('@')),
    })
  ).id;
