import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { BlobServiceClient, StorageSharedKeyCredential } from '@azure/storage-blob';
import { AzuriteContainer, type StartedAzuriteContainer } from '@testcontainers/azurite';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import { createBlobStore, createCleanFileReader, createFiles } from '@credalent/files/composition';
import {
  ForbiddenError,
  SettingsError,
  type Branding,
  type WorkspaceContext,
  type WorkspacesContract,
} from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P2-077 acceptance scenarios against real PostgreSQL (as the non-owner aivera_app role) and Azurite: workspace
// branding saved and read, admins only, audited last, and invisible to another workspace. Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin of Gulf Talent Partners
const ZAID = '0190d4a2-0000-7000-8000-0000000077a1'; // recruiter
const OWNER = '0190d4a2-0000-7000-8000-0000000077a2';
const PANEL = '0190d4a2-0000-7000-8000-0000000077a3';
const OMAR = '0190d4a2-0000-7000-8000-00000000a1e2'; // admin of W2

let pg: StartedPostgreSqlContainer;
let azurite: StartedAzuriteContainer;
let admin: Db;
let app: Db;
let audit: AuditContract;
let workspaces: WorkspacesContract;
let w1: string;
let w2: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${pg.getHost()}:${pg.getPort()}/${pg.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const entries = async (workspaceId: string) =>
  (await audit.listFor(workspaceId, { type: 'workspace', id: workspaceId })).filter(
    (e) => e.action === 'workspace.settings_changed',
  );

/** A synthetic 512 by 512 PNG: the signature and an IHDR chunk, as the logo rules read it. */
function png512() {
  const bytes = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(bytes);
  bytes.writeUInt32BE(512, 16);
  bytes.writeUInt32BE(512, 20);
  return bytes;
}

beforeAll(async () => {
  [pg, azurite] = await Promise.all([
    new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start(),
    new AzuriteContainer('mcr.microsoft.com/azure-storage/azurite:3.35.0')
      .withInMemoryPersistence()
      .withSkipApiVersionCheck()
      .start(),
  ]);
  admin = createDb(pg.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
  audit = createAudit(app);
  workspaces = createWorkspaces(app, audit);
  const create = (name: string, creatorUserId: string) =>
    workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId });
  w1 = (await create('Gulf Talent Partners', ALEX)).id;
  w2 = (await create('Oasis Talent', OMAR)).id;
  for (const [userId, role] of [
    [ZAID, 'recruiter'],
    [OWNER, 'hiring_owner'],
    [PANEL, 'interviewer'],
  ] as const)
    await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status)
        values (${w1}, ${userId}, ${role}, 'active')`),
    );
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await Promise.all([pg?.stop(), azurite?.stop()]);
});

describe('AIV-P2-077: workspace branding', () => {
  it('Scenario: No logo yet: a workspace that saved nothing reads its name, no logo and the default ink accent', async () => {
    expect(await as(ZAID, w1, (ctx) => workspaces.getBranding(ctx))).toEqual({
      name: 'Gulf Talent Partners',
      accent: 'ink',
      logoFileId: null,
    });
  });

  // SAFETY: mutation check: removed store.audit from saveBranding -> this test failed (no settings_changed entry)
  it('Scenario: Set the accent and logo: a clean 512 px PNG logo and "Deep teal" are saved, read by every member, audited with old and new values', async () => {
    const sharedKey = new StorageSharedKeyCredential(azurite.getAccountName(), azurite.getAccountKey());
    // In Azure the containers are infra/modules/storage.bicep's.
    const storage = new BlobServiceClient(azurite.getBlobEndpoint(), sharedKey);
    for (const name of ['uploads-quarantine', 'evidence']) await storage.createContainer(name);
    const blobs = createBlobStore({ url: azurite.getBlobEndpoint(), sharedKey });
    const files = createFiles({ db: app, workspaces, audit, blobs, malwareScanning: false });
    const logo = png512();
    const ticket = await as(ALEX, w1, (ctx) =>
      files.requestUpload(ctx, {
        purpose: 'workspace_logo',
        fileName: 'gulf-talent.png',
        contentType: 'image/png',
        size: logo.length,
      }),
    );
    const stored = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      body: new Uint8Array(logo),
      headers: { 'x-ms-blob-type': 'BlockBlob', 'x-ms-blob-content-type': 'image/png' },
    });
    expect(stored.status).toBe(201);
    expect(await as(ALEX, w1, (ctx) => files.markCleanWithoutScan(ctx, ticket.fileId))).toBe('clean');
    // What /api/branding/logo and "Save branding" read: the clean logo's bytes, in the member's own transaction.
    const read = await as(OWNER, w1, (ctx) => createCleanFileReader(blobs)(ctx.tx, w1, ticket.fileId));
    expect(read).toMatchObject({ purpose: 'workspace_logo', contentType: 'image/png' });
    expect(typeof read !== 'string' && read.data.readUInt32BE(16)).toBe(512);

    const next: Branding = { name: 'Gulf Talent Partners', accent: 'teal', logoFileId: ticket.fileId };
    expect(await as(ALEX, w1, (ctx) => workspaces.saveBranding(ctx, next))).toEqual(next);
    for (const userId of [ZAID, OWNER, PANEL])
      expect(await as(userId, w1, (ctx) => workspaces.getBranding(ctx))).toEqual(next);
    const [entry, ...more] = await entries(w1);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({
      actor: { type: 'user', id: ALEX },
      before: { accent: 'ink', logoFileId: null },
      after: { accent: 'teal', logoFileId: ticket.fileId },
    });
    expect(entry?.occurredAt).toBeInstanceOf(Date);
  });

  it('the workspace name is edited and audited; a save that changes nothing writes nothing', async () => {
    const current = await as(ALEX, w1, (ctx) => workspaces.getBranding(ctx));
    await as(ALEX, w1, (ctx) => workspaces.saveBranding(ctx, { ...current, name: 'Gulf Talent Partners LLC' }));
    expect((await as(ALEX, w1, (ctx) => workspaces.getWorkspace(ctx)))?.name).toBe('Gulf Talent Partners LLC');
    expect((await entries(w1)).at(-1)).toMatchObject({
      before: { name: 'Gulf Talent Partners' },
      after: { name: 'Gulf Talent Partners LLC' },
    });
    await as(ALEX, w1, (ctx) => workspaces.saveBranding(ctx, { ...current, name: 'Gulf Talent Partners' }));
    const count = (await entries(w1)).length;
    await as(ALEX, w1, (ctx) => workspaces.saveBranding(ctx, { ...current, name: 'Gulf Talent Partners' }));
    expect(await entries(w1)).toHaveLength(count);
  });

  it('a raw hex accent or an empty name is refused, nothing saved or audited', async () => {
    const [before, count] = [await as(ALEX, w1, (ctx) => workspaces.getBranding(ctx)), (await entries(w1)).length];
    for (const bad of [
      { ...before, accent: '#0B3D5C' },
      { ...before, name: '  ' },
    ])
      await expect(as(ALEX, w1, (ctx) => workspaces.saveBranding(ctx, bad as Branding))).rejects.toThrow(SettingsError);
    expect(await as(ALEX, w1, (ctx) => workspaces.getBranding(ctx))).toEqual(before);
    expect(await entries(w1)).toHaveLength(count);
    // The database refuses an accent outside the four, whatever the application sends.
    await expect(
      withWorkspace(app, w1, (tx) => tx.execute(sql`update workspaces.branding set accent = '#0B3D5C'`)),
    ).rejects.toThrow(expect.objectContaining({ code: '23514', constraint: 'branding_accent_check' }));
  });

  // SAFETY: mutation check: removed authorize from saveBranding -> the recruiter, hiring_owner and interviewer rows failed (saved)
  it.each([
    ['recruiter', ZAID],
    ['hiring_owner', OWNER],
    ['interviewer', PANEL],
  ])('Scenario: Only admins change branding: a %s saving gets 403 and nothing changes', async (_role, userId) => {
    const before = await as(ALEX, w1, (ctx) => workspaces.getBranding(ctx));
    const result = await as(userId, w1, (ctx) => workspaces.saveBranding(ctx, { ...before, accent: 'amber' })).then(
      () => 'saved',
      (error: unknown) => (error instanceof ForbiddenError ? '403' : String(error)),
    );
    expect(result).toBe('403');
    expect(await as(ALEX, w1, (ctx) => workspaces.getBranding(ctx))).toEqual(before);
  });

  // SAFETY: mutation check: removed the workspace_logo admin check from requestUpload -> this test failed (the recruiter got a ticket)
  it('only an admin may upload a workspace logo: a recruiter asking for a logo upload gets 403 and nothing is recorded', async () => {
    const files = createFiles({
      db: app,
      workspaces,
      audit,
      blobs: createBlobStore({ url: azurite.getBlobEndpoint() }),
      malwareScanning: false,
    });
    const count = async () =>
      Number(
        (
          await withWorkspace(app, w1, (tx) =>
            tx.execute<{ n: number }>(sql`select count(*)::int as n from files.file`),
          )
        )[0]?.n,
      );
    const before = await count();
    await expect(
      as(ZAID, w1, (ctx) =>
        files.requestUpload(ctx, {
          purpose: 'workspace_logo',
          fileName: 'logo.png',
          contentType: 'image/png',
          size: 64,
        }),
      ),
    ).rejects.toThrow(ForbiddenError);
    expect(await count()).toBe(before);
  });

  // SAFETY: mutation check: wrote the audit entry before writeBranding and swallowed its failure -> this test failed (saved with nothing on record)
  it('the audit write is last in its transaction: when it fails, the branding is not saved', async () => {
    const failing = createWorkspaces(app, { ...audit, record: async () => Promise.reject(new Error('audit down')) });
    const before = await as(ALEX, w1, (ctx) => workspaces.getBranding(ctx));
    await expect(
      failing.withWorkspace({ userId: ALEX }, w1, (ctx) =>
        failing.saveBranding(ctx, { ...before, accent: 'mulberry' }),
      ),
    ).rejects.toThrow('audit down');
    expect(await as(ALEX, w1, (ctx) => workspaces.getBranding(ctx))).toEqual(before);
  });

  // SAFETY: mutation check: NO FORCE + DISABLE ROW LEVEL SECURITY on workspaces.branding -> this test failed (W2 saw W1's row)
  // SAFETY: mutation check: NO FORCE alone -> the forced-RLS table list in workspaces.test.ts failed (branding forced: false)
  it("Scenario: Another workspace's branding is invisible: W2 reading with the repository filter removed gets nothing of W1's", async () => {
    await as(OMAR, w2, (ctx) =>
      workspaces.saveBranding(ctx, { name: 'Oasis Talent', accent: 'amber', logoFileId: null }),
    );
    const rows = await withWorkspace(app, w2, (tx) =>
      tx.execute<{ workspace_id: string }>(sql`select workspace_id from workspaces.branding`),
    );
    expect(rows.map((r) => r.workspace_id)).toEqual([w2]);
    expect([...(await app.execute(sql`select * from workspaces.branding`))]).toEqual([]);
  });
});
