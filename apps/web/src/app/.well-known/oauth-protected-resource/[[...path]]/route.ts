import { oauthServer } from '@/server/oauth';
import { publicEntry } from '@/server/publicEntry';

// RFC 9728 metadata of the MCP endpoint (AIV-P1-224), at the root and at the resource's own path
// (/.well-known/oauth-protected-resource/api/mcp), the two places clients look.
export const GET = publicEntry(
  'protected resource metadata (RFC 9728): public by definition, it names the resource and its authorization server',
  async (_request: Request, { params }: RouteContext<'/.well-known/oauth-protected-resource/[[...path]]'>) => {
    const server = oauthServer();
    const { path = [] } = await params;
    if (!server || !['', 'api/mcp'].includes(path.join('/')))
      return Response.json({ error: 'not_found' }, { status: 404 });
    return Response.json({
      resource: server.resource,
      authorization_servers: [server.issuer],
      bearer_methods_supported: ['header'],
    });
  },
);
