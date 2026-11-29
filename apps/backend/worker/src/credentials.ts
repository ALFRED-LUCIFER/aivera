import { DefaultAzureCredential, ManagedIdentityCredential, type TokenCredential } from '@azure/identity';

const credentials = new Map<string, TokenCredential>();

/**
 * One credential per identity for the whole worker (AIV-P1-172): Service Bus, Document Intelligence, the model and Blob
 * share it, and its token cache, instead of each building a cold one. In Azure (a client id) it is the managed identity
 * itself: DefaultAzureCredential would try EnvironmentCredential first on every token and record a
 * CredentialUnavailableError each time. Locally (no client id) it is DefaultAzureCredential, so `az login` works.
 */
export function credentialFor(clientId: string | undefined): TokenCredential {
  const key = clientId ?? '';
  let credential = credentials.get(key);
  if (!credential)
    credentials.set(
      key,
      (credential = clientId ? new ManagedIdentityCredential({ clientId }) : new DefaultAzureCredential()),
    );
  return credential;
}
