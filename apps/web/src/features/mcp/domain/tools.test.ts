import { describe, expect, it } from 'vitest';
import { clientOf } from './tools';

describe('clientOf: the assistant behind a grant, from its client id', () => {
  it.each([
    ['https://chatgpt.com/oauth/client.json', 'ChatGPT'],
    ['https://claude.ai/oauth/mcp-client-metadata.json', 'Claude'],
    ['https://mcp.anthropic.com/client.json', 'Claude'],
    // SAFETY: mutation check: matched with endsWith(name) without the dot -> this case failed (named Claude)
    ['https://notclaude.ai/client.json', 'other'],
    ['https://claude.ai.credalent.example/client.json', 'other'],
    ['b7f0c1d2-random-dcr-id', 'other'],
  ])('%s is %s', (clientId, client) => {
    expect(clientOf(clientId)).toBe(client);
  });
});
