import { CANDIDATE_URI } from './domain/candidate.ts';
import { RANKING_URI } from './domain/ranking.ts';
import { CANDIDATE_HTML } from './generated/candidate.ts';
import { RANKING_HTML } from './generated/ranking.ts';

/** The MCP Apps widgets the MCP server serves as `ui://` resources (AIV-P1-238, AIV-P1-239), each built by build.ts. */
export const widgets = [
  { name: 'ranking', uri: RANKING_URI, html: RANKING_HTML },
  { name: 'candidate', uri: CANDIDATE_URI, html: CANDIDATE_HTML },
] as const;
