import { beforeEach, describe, expect, it, vi } from 'vitest';

// AIV-P2-077: the workspace logo route. The member's context, the branding and the clean file are stubbed.
const LOGO = '0190d4a2-0000-7000-8000-000000000001';
let reader: ((tx: unknown, workspaceId: string, fileId: string) => Promise<unknown>) | null;
let logoFileId: string | null;
vi.mock('@/server/files', () => ({ getCleanFileReader: () => reader }));
vi.mock('@/server/workspace', () => ({
  getWorkspaces: () => ({ getBranding: async () => ({ name: 'Gulf Talent Partners', accent: 'teal', logoFileId }) }),
  inActiveWorkspace: async <T>(fn: (ctx: unknown) => Promise<T>) => ({
    value: await fn({ tx: {}, workspaceId: 'w1', userId: 'u1', role: 'hiring_owner' }),
  }),
}));

const svg = { purpose: 'workspace_logo', contentType: 'image/svg+xml', data: Buffer.from('<svg viewBox="0 0 1 1"/>') };
const get = async () => (await import('./route')).GET();

beforeEach(() => {
  logoFileId = LOGO;
  reader = vi.fn(async () => svg);
});

describe('GET /api/branding/logo (AIV-P2-077)', () => {
  // SAFETY: mutation check: removed the sandbox CSP header -> this test failed (content-security-policy was null)
  it('serves the clean logo with a sandboxing CSP and nosniff, so an SVG opened on its own runs nothing', async () => {
    const answer = await get();
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('image/svg+xml');
    expect(answer.headers.get('content-security-policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await answer.text()).toBe('<svg viewBox="0 0 1 1"/>');
    expect(reader).toHaveBeenCalledWith({}, 'w1', LOGO);
  });

  // SAFETY: mutation check: dropped `file.purpose === 'workspace_logo'` -> this test failed (200 with the CV's bytes)
  it("is 404 for a clean file of another purpose: a logo id never opens a candidate's file", async () => {
    reader = vi.fn(async () => ({ purpose: 'cv', contentType: 'application/pdf', data: Buffer.from('%PDF') }));
    expect((await get()).status).toBe(404);
  });

  it('is 404 with no logo saved, a file not clean, or no storage', async () => {
    logoFileId = null;
    expect((await get()).status).toBe(404);
    logoFileId = LOGO;
    reader = vi.fn(async () => 'pending');
    expect((await get()).status).toBe(404);
    reader = null;
    expect((await get()).status).toBe(404);
  });
});
