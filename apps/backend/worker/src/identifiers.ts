import { readPersonAsSystem } from '@credalent/candidates/composition';

// A candidate's identifiers, read only to remove them from sources before a model sees them (ADR-006 point 7).
export const identifiersOf = async (
  tx: Parameters<typeof readPersonAsSystem>[0],
  workspaceId: string,
  candidateId: string,
) => {
  const person = await readPersonAsSystem(tx, workspaceId, candidateId);
  // The intake placeholder is no name: redacting it would hide nothing (AIV-P1-090).
  return person && { names: person.unnamed ? [] : [person.displayName], emails: person.emails, phones: person.phones };
};
