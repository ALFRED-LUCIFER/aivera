import { getCleanFileReader } from '@/server/files';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';

// The active workspace's logo (AIV-P2-077, ADR-016 point 2), for its signed-in members: the decision pack, its preview
// and Settings. Read from the clean stored file in the member's workspace-scoped transaction, never through a storage
// link. `v` is the file id, so a new logo has a new address and the browser may keep this one.
export async function GET(): Promise<Response> {
  const read = getCleanFileReader();
  if (!read) return new Response(null, { status: 404 });
  const result = await inActiveWorkspace(async (ctx) => {
    const { logoFileId } = await getWorkspaces().getBranding(ctx);
    const file = logoFileId ? await read(ctx.tx, ctx.workspaceId, logoFileId) : null;
    return file && typeof file !== 'string' && file.purpose === 'workspace_logo' ? file : null;
  });
  if (!result?.value) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(result.value.data), {
    headers: {
      'content-type': result.value.contentType,
      // An SVG opened on its own runs nothing: no script, no fetch, sandboxed (ADR-016 point 2).
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=86400',
    },
  });
}
