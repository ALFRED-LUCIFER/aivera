import type { WorkspacePack } from '@credalent/decisions';

// AIV-P1-219: the Decision packs page, every pack the member may read across jobs. Opaque ids and counts only: no
// candidate name, score or contact detail reaches the browser (AGENTS.md 1.2, 1.9).

/** Where the pack's client links stand: none made, some still open, or every one expired or revoked. */
export type SharedState = { state: 'none' } | { state: 'active'; count: number } | { state: 'inactive' };

export type PacksListRow = {
  id: string;
  jobId: string;
  /** The job's title from the jobs contract. */
  job: string;
  name: string;
  members: number;
  /** ISO, shown in the viewer's time zone. */
  preparedAt: string;
  shared: SharedState;
  decided: boolean;
};

/** The table's columns, in order; the component adds each header from `packsList.columns`. */
export const PACKS_COLUMNS = ['job', 'pack', 'candidates', 'prepared', 'shared', 'decision'] as const;

export const sharedState = ({ active, expired, revoked }: WorkspacePack['links']): SharedState =>
  active > 0 ? { state: 'active', count: active } : expired + revoked > 0 ? { state: 'inactive' } : { state: 'none' };

/** A row per pack in the contract's order (newest first); `titles` maps job ids to titles. */
export const packsListRows = (packs: WorkspacePack[], titles: ReadonlyMap<string, string>): PacksListRow[] =>
  packs.map((p) => ({
    id: p.id,
    jobId: p.jobId,
    job: titles.get(p.jobId) ?? '',
    name: p.name,
    members: p.members,
    preparedAt: p.preparedAt.toISOString(),
    shared: sharedState(p.links),
    decided: p.status === 'decided',
  }));
