import { RANKING_URI } from './domain/ranking.ts';
import { RANKING_HTML } from './generated/ranking.ts';

/** The MCP Apps widgets the MCP server serves as `ui://` resources (AIV-P1-238), each built by build.ts. */
export const widgets = [{ name: 'ranking', uri: RANKING_URI, html: RANKING_HTML }] as const;

export { RANKING_HTML, RANKING_URI };
