import type { WorkspaceContext } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveBranding } from './saveBranding.ts';

// AIV-P2-077: "Save branding" re-checks the stored logo's bytes, so a file id sent straight to the action cannot set a
// logo the browser would have refused. The workspace context, the module and the stored file are faked; synthetic ids.
const W1 = '0190d4a2-0000-7000-8000-000000000001';
const LOGO = '0190d4a2-0000-7000-8000-0000000000f1';
const ctx = { userId: 'u1', workspaceId: W1, role: 'admin', status: 'active', tx: {} } as WorkspaceContext;

const fake = vi.hoisted(() => ({ authorize: vi.fn(), saveBranding: vi.fn(), read: vi.fn() }));
vi.mock('@credalent/observability', () => ({
  annotateSpan: vi.fn(),
  withSpan: (_: string, fn: () => unknown) => fn(),
}));
vi.mock('@/server/auth', () => ({ getSessionUserId: async () => 'u1', getIdentity: () => ({}) }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
vi.mock('@credalent/audit/composition', () => ({ createAudit: () => ({}) }));
vi.mock('@credalent/workspaces/composition', () => ({
  createWorkspaces: () => ({
    activeWorkspace: async () => W1,
    withWorkspace: (_s: unknown, _w: string, fn: (c: WorkspaceContext) => unknown) => fn(ctx),
    authorize: fake.authorize,
    getBranding: async () => ({ name: 'Gulf Talent Partners', accent: 'ink', logoFileId: null }),
    saveBranding: fake.saveBranding,
  }),
}));
vi.mock('@/server/files', () => ({ getCleanFileReader: () => fake.read }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

/** A PNG of `width` by `height` as the logo rules read it: the signature and its IHDR chunk. */
function png(width: number, height: number) {
  const data = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(data);
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return { purpose: 'workspace_logo', contentType: 'image/png', data };
}
const input = { name: 'Gulf Talent Partners', accent: 'teal' as const, logoFileId: LOGO };

beforeEach(() => {
  vi.resetAllMocks();
  fake.authorize.mockResolvedValue(undefined);
  fake.saveBranding.mockImplementation(async (_c: unknown, b: unknown) => b);
});

describe('saveBranding (AIV-P2-077)', () => {
  it('saves a clean 512 px square PNG logo', async () => {
    fake.read.mockResolvedValue(png(512, 512));
    expect(await saveBranding(input)).toEqual({ ok: true, branding: input });
    expect(fake.read).toHaveBeenCalledWith(ctx.tx, W1, LOGO);
    expect(fake.authorize).toHaveBeenCalledWith(ctx, 'workspace.settings', undefined);
  });

  // SAFETY: mutation check: removed the logoProblem re-check from the action -> the 128 px, 600 by 300 and GIF rows failed (saved)
  it.each([
    ['a 128 px square PNG', png(128, 128), 'shape'],
    ['a 600 by 300 px PNG', png(600, 300), 'shape'],
    [
      'a GIF stored under a PNG type',
      { ...png(512, 512), data: Buffer.from('GIF89a\u0000\u0002\u0000\u0002') },
      'type',
    ],
    ["a clean CV's id", { purpose: 'cv', contentType: 'application/pdf', data: Buffer.from('%PDF') }, 'type'],
    ['a file still pending', 'pending', 'type'],
  ])('refuses %s sent straight to the action, and saves nothing', async (_name, stored, error) => {
    fake.read.mockResolvedValue(stored);
    expect(await saveBranding(input)).toEqual({ ok: false, error });
    expect(fake.saveBranding).not.toHaveBeenCalled();
  });
});
