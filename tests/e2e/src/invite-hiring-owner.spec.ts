import { expect, test } from '@playwright/test';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-280, J1: Add a job, then "Invite a hiring owner" for it; the job header then reads the invitation. A fresh
// workspace with no hiring owner, its creator the admin. This project has outbound email on, so the invitation is
// emailed; the copy-link path with email off is InviteOwnerDialog.test.tsx, the server action memberActions.test.ts,
// and the one-job grant, the interviewer's refusal and the audit entry tests/integration/src/workspaces.test.ts.
// The fake model drafts from tests/e2e/ai-fixtures.json (the job-save.spec.ts description). Synthetic cast only.

const DESCRIPTION =
  'You will ship and run LLM assistants and retrieval systems that real merchants use every day. You will build ' +
  'the eval sets and retrieval metrics that decide what we ship. You will write production Python services, with ' +
  'tests, and deploy them yourself. You keep latency, cost per request and incidents in check. ' +
  'The assistant answers merchants in Arabic and English.';
const INVITED = /Hiring owner: invited Huda Client, not yet accepted/;

for (const theme of themes) {
  test(`Scenario: Invite from Add a job, then from the job header, from the keyboard (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    const admin = `recruit.super.${theme}.${Date.now()}@example.com`;
    await approvedWorkspace(admin, `RECRUIT-SUPER ${theme} ${Date.now()}`);
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: admin });
    await page.waitForURL(/\/app/);
    await page.goto('/app/jobs/new');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const title = `Senior QA Automation Engineer (E2E run 6 Dec) ${theme}`;
    await page.getByLabel('Job type').selectOption({ label: 'AI and LLM engineering' });
    await page.getByLabel('Job title').fill(title);
    await page.getByLabel('Job description').fill(DESCRIPTION);
    await page.getByRole('button', { name: 'Draft competencies' }).click();
    await expect(page.getByText('Weights total 100%')).toBeVisible();
    await page.getByRole('button', { name: 'Save job and scoring guide' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Job saved');

    // Scenario: Invite from Add a job.
    const open = page.getByRole('button', { name: 'Invite a hiring owner' });
    await open.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Invite a hiring owner' });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'Invite' })).toBeDisabled();
    await dialog.getByLabel('Name').fill('Huda Client');
    await dialog.getByLabel('Email').fill('huda@example.com');
    await expect(dialog.getByLabel('Reason, recorded in the audit log')).toHaveValue('Signs off the hire for this job');
    await expect(
      dialog.getByText(`Huda Client gets access to ${title} only, as its hiring owner, once they accept.`),
    ).toBeVisible();
    await expect(dialog.getByText('Credalent emails them the invitation link.')).toBeVisible();
    await expectAccessible(page);
    await dialog.getByRole('button', { name: 'Invite' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Invitation emailed to huda@example.com.')).toBeVisible();
    // The URL carries opaque ids only (AGENTS.md 1.2).
    expect(page.url()).not.toContain('huda');

    // The header reads the invitation, and the recruiter can still approve the scoring guide herself.
    await page.getByRole('link', { name: 'Review and approve the scoring guide' }).click();
    await expect(page.getByText(INVITED)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve scoring guide' })).toBeVisible();
    // Emailed, so there is no link to copy again.
    await expect(page.getByRole('button', { name: 'Copy the link again' })).toHaveCount(0);
    await expectAccessible(page);

    // Scenario: Invite from the job header: the same dialog, this job pre-granted.
    await page.getByRole('button', { name: 'Invite someone new' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Name').fill('Rana Owner');
    await expect(dialog.getByText(`Rana Owner gets access to ${title} only`, { exact: false })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Invite someone new' })).toBeFocused();
    await expect(page.getByText(INVITED)).toBeVisible();
  });
}
