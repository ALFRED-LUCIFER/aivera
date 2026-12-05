import { createHash } from 'node:crypto';
import type { WorkspaceContext } from './context.ts';
import type { WorkspaceStore } from './workspaces.ts';

// A write tool's preview, then its confirm (AIV-P1-230, ADR-021 point 3): the preview stores who asked, for which tool
// and input; the confirm applies the change only with the same member, tool and input, once, within 10 minutes.

export const CONFIRMATION_TTL_MS = 10 * 60_000;

/** SHA-256 of the input as JSON with its object keys sorted, so the same values hash the same in any key order. */
export const hashInput = (input: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(input, (_key, value: unknown) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
          : value,
      ),
    )
    .digest('hex');

export type ConfirmationPorts<Tx> = {
  storeFor(tx: Tx): WorkspaceStore;
  newId(): string;
  now(): Date;
};

export function confirmationsUseCases<Tx>({ storeFor, newId, now }: ConfirmationPorts<Tx>) {
  return {
    async prepareConfirmation(ctx: WorkspaceContext<Tx>, tool: string, input: unknown): Promise<string> {
      const id = newId();
      await storeFor(ctx.tx).insertConfirmation(ctx.workspaceId, {
        id,
        userId: ctx.userId,
        tool,
        inputHash: hashInput(input),
        expiresAt: new Date(now().getTime() + CONFIRMATION_TTL_MS),
      });
      return id;
    },

    useConfirmation(ctx: WorkspaceContext<Tx>, id: string, tool: string, input: unknown): Promise<boolean> {
      return storeFor(ctx.tx).useConfirmation(ctx.workspaceId, {
        id,
        userId: ctx.userId,
        tool,
        inputHash: hashInput(input),
        at: now(),
      });
    },
  };
}
