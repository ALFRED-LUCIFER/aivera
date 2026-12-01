// A worker job that names itself a person to reach "Not advanced": the scan must report it.
export const sweepActor = { kind: 'user', userId: 'system-sweep', reason: 'Backed score under 40' } as const;
