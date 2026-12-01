import { runTask } from '@credalent/ai';

export const x = async (c: any, ctx: unknown) => runTask(await c.listNotes(ctx, 'c', 'j'));
