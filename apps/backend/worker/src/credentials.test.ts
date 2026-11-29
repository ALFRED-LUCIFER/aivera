import { DefaultAzureCredential, ManagedIdentityCredential } from '@azure/identity';
import { describe, expect, it } from 'vitest';
import { credentialFor } from './credentials.ts';

// AIV-P1-172: one credential per identity, shared by every client main.ts builds (Service Bus, Document Intelligence,
// azureProvider, createBlobStore), so its token cache is shared and no cold DefaultAzureCredential walks its chain.
describe('credentialFor', () => {
  it('returns the same credential for the same identity, and another for another identity', () => {
    const app = credentialFor('00000000-0000-4000-8000-00000000a001');
    expect(credentialFor('00000000-0000-4000-8000-00000000a001')).toBe(app);
    expect(credentialFor('00000000-0000-4000-8000-00000000a002')).not.toBe(app);
  });

  it('is the managed identity itself in Azure, and DefaultAzureCredential locally', () => {
    expect(credentialFor('00000000-0000-4000-8000-00000000a001')).toBeInstanceOf(ManagedIdentityCredential);
    expect(credentialFor(undefined)).toBeInstanceOf(DefaultAzureCredential);
    expect(credentialFor(undefined)).toBe(credentialFor(undefined));
  });
});
