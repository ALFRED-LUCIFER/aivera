import type { Tx } from '@credalent/db';
import type { WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import { PackError, type DecisionPack } from '../domain/pack.ts';
import {
  carriesRawFileOrContact,
  CLIENT_NAME_MAX,
  shareExpiry,
  shareState,
  type ClientView,
  type PackShare,
  type ShareState,
} from '../domain/share.ts';
import type { Ports as PackPorts } from './packs.ts';

/** The share store over one workspace-scoped transaction. Every method filters by `workspaceId`. */
export type ShareStore = {
  insert(share: PackShare): Promise<void>;
  /** With `lock`, holds the row until commit. */
  find(workspaceId: string, shareId: string, lock?: boolean): Promise<PackShare | null>;
  /** Newest first. */
  listForPack(workspaceId: string, packId: string): Promise<PackShare[]>;
  revoke(workspaceId: string, shareId: string, by: string, at: Date): Promise<void>;
  markOpened(workspaceId: string, shareId: string, at: Date): Promise<void>;
};

export type SharePorts = Pick<PackPorts, 'storeFor' | 'authorize' | 'job' | 'newId' | 'now'> & {
  shareStoreFor(tx: Tx): ShareStore;
  /** The workspace's `clientShareLinkDays` setting (AIV-P1-051), read now: a change applies to links made after it. */
  shareDays(ctx: WorkspaceContext): Promise<number>;
  /** A fresh random token and its SHA-256 hash. */
  newToken(): { token: string; hash: string };
  /** `pack.shared` (the pack; the client's name as the note), last. */
  auditShared(ctx: WorkspaceContext, pack: DecisionPack, share: PackShare): Promise<void>;
  /** `pack.share_revoked` (the pack), last. */
  auditRevoked(ctx: WorkspaceContext, pack: DecisionPack, share: PackShare): Promise<void>;
};

/** Validated in the use case, whatever the caller checked (AGENTS.md 3.7). */
export const shareInputSchema = z.strictObject({
  packId: z.uuid(),
  clientName: z.string().trim().min(1).max(CLIENT_NAME_MAX),
  clientEmail: z.email().max(254),
  view: z.record(z.string(), z.unknown()),
});
export type ShareInput = z.input<typeof shareInputSchema>;

/** A share as the pack page lists it: never the token or the view. */
export type ShareSummary = Pick<
  PackShare,
  'id' | 'clientName' | 'clientEmail' | 'sharedAt' | 'expiresAt' | 'revokedAt' | 'lastOpenedAt'
> & { state: ShareState };

/** Runs before the audit write in the share's transaction: the caller queues the email with the link there. */
export type Alongside = (share: { id: string; expiresAt: Date }, token: string) => Promise<void>;

export function shareUseCases(ports: SharePorts) {
  const { storeFor, shareStoreFor, authorize, now } = ports;

  /** The pack, locked until commit, when the context sees its job and may prepare packs on it (`pack.prepare`). */
  async function preparing(ctx: WorkspaceContext, packId: string, lock = true) {
    const pack = z.uuid().safeParse(packId).success
      ? await storeFor(ctx.tx).findPack(ctx.workspaceId, packId, lock)
      : null;
    const job = pack && (await ports.job(ctx, pack.jobId));
    if (!pack || !job) throw new PackError('pack_not_found');
    await authorize(ctx, 'pack.prepare', job);
    return pack;
  }

  return {
    async sharePack(
      ctx: WorkspaceContext,
      raw: ShareInput,
      alongside?: Alongside,
    ): Promise<{ shareId: string; token: string; expiresAt: Date }> {
      const input = shareInputSchema.parse(raw);
      const pack = await preparing(ctx, input.packId);
      // SAFETY: a view with a file link or a contact detail is never shared (AGENTS.md 1.9).
      if (carriesRawFileOrContact(input.view as ClientView)) throw new PackError('raw_data_in_view');
      const { token, hash } = ports.newToken();
      const sharedAt = now();
      const share: PackShare = {
        id: ports.newId(),
        workspaceId: ctx.workspaceId,
        packId: pack.id,
        tokenHash: hash,
        clientName: input.clientName,
        clientEmail: input.clientEmail,
        view: input.view,
        sharedBy: ctx.userId,
        sharedAt,
        expiresAt: shareExpiry(sharedAt, await ports.shareDays(ctx)),
        revokedAt: null,
        revokedBy: null,
        lastOpenedAt: null,
      };
      await shareStoreFor(ctx.tx).insert(share);
      await alongside?.(share, token);
      await ports.auditShared(ctx, pack, share);
      return { shareId: share.id, token, expiresAt: share.expiresAt };
    },

    async listShares(ctx: WorkspaceContext, packId: string): Promise<ShareSummary[]> {
      const pack = await preparing(ctx, packId, false);
      const at = now();
      return (await shareStoreFor(ctx.tx).listForPack(ctx.workspaceId, pack.id)).map(
        ({ id, clientName, clientEmail, sharedAt, expiresAt, revokedAt, lastOpenedAt }) => ({
          id,
          clientName,
          clientEmail,
          sharedAt,
          expiresAt,
          revokedAt,
          lastOpenedAt,
          state: shareState({ expiresAt, revokedAt }, at),
        }),
      );
    },

    /** Ends the link at once; revoking a revoked link changes and audits nothing. */
    async revokeShare(ctx: WorkspaceContext, shareId: string): Promise<void> {
      const store = shareStoreFor(ctx.tx);
      const share = z.uuid().safeParse(shareId).success ? await store.find(ctx.workspaceId, shareId, true) : null;
      if (!share) throw new PackError('share_not_found');
      const pack = await preparing(ctx, share.packId);
      if (share.revokedAt) return;
      const at = now();
      await store.revoke(ctx.workspaceId, share.id, ctx.userId, at);
      await ports.auditRevoked(ctx, pack, { ...share, revokedAt: at, revokedBy: ctx.userId });
    },
  };
}

/** What the client's link opens: the view while the link is active, otherwise only why not (no candidate data). */
export type OpenedShare =
  | {
      status: 'open';
      shareId: string;
      clientName: string;
      view: ClientView;
      sharedAt: Date;
      expiresAt: Date;
    }
  | { status: 'expired' | 'revoked' | 'unknown' };

export type ClientSharePorts = {
  hash(token: string): string;
  /** The link with this hash, read across workspaces as aivera_public (its workspace and id only). */
  findToken(hash: string): Promise<{ workspaceId: string; id: string } | null>;
  inWorkspace<T>(workspaceId: string, work: (tx: Tx) => Promise<T>): Promise<T>;
  workspaceActive(tx: Tx, workspaceId: string): Promise<boolean>;
  shareStoreFor(tx: Tx): ShareStore;
  /** `pack.share_opened` as the client (`{ type: 'client', id: shareId }`), last. */
  auditOpened(tx: Tx, share: PackShare): Promise<void>;
  now(): Date;
};

/** 32 random bytes, base64url: 256 bits (AIV-P2-013 asks for at least 128). */
export const shareToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/**
 * The client page (AIV-P2-013). No session: the token is the only credential. Only its hash is looked up, and every read
 * and write after that runs in the link's workspace under row-level security.
 */
export function clientShareUseCases(p: ClientSharePorts) {
  /** The live share a token opens, in its workspace's transaction, or why it opens nothing. */
  async function scoped<T>(
    token: string,
    work: (tx: Tx, share: PackShare) => Promise<T>,
  ): Promise<{ status: 'open'; value: T } | { status: 'expired' | 'revoked' | 'unknown' }> {
    if (!shareToken.safeParse(token).success) return { status: 'unknown' };
    const found = await p.findToken(p.hash(token));
    if (!found) return { status: 'unknown' };
    return p.inWorkspace(found.workspaceId, async (tx) => {
      const share = await p.shareStoreFor(tx).find(found.workspaceId, found.id, true);
      if (!share) return { status: 'unknown' as const };
      // A suspended workspace takes no new work (AIV-P2-037): its links read as no longer active.
      const state = (await p.workspaceActive(tx, found.workspaceId)) ? shareState(share, p.now()) : 'revoked';
      // SAFETY: an expired or revoked link opens nothing.
      if (state !== 'active') return { status: state };
      return { status: 'open' as const, value: await work(tx, share) };
    });
  }

  return {
    /** The client's view of the pack; each open is recorded on the share and audited. */
    async openShare(token: string): Promise<OpenedShare> {
      const opened = await scoped(token, async (tx, share) => {
        await p.shareStoreFor(tx).markOpened(share.workspaceId, share.id, p.now());
        await p.auditOpened(tx, share);
        return share;
      });
      if (opened.status !== 'open') return opened;
      const { id, clientName, view, sharedAt, expiresAt } = opened.value;
      return { status: 'open', shareId: id, clientName, view, sharedAt, expiresAt };
    },
  };
}
