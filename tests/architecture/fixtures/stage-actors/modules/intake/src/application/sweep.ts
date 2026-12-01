// Worker jobs that name themselves a person to reach "Not advanced": the scan must report each one.
const sweep = 'system-sweep';
const worker = 'system-worker';
const batch = 'system-batch';
export const plain = { kind: 'user', userId: sweep, reason: 'Backed score under 40' } as const;
export const shorthand = (userId: string) => ({ kind: 'user', userId, reason: 'Backed score under 40' }) as const;
export const reordered = { userId: worker, kind: 'user', reason: 'Backed score under 40' } as const;
export const asConst = { kind: 'user' as const, userId: batch, reason: 'Backed score under 40' };
