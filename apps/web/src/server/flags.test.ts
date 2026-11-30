import { beforeEach, describe, expect, it, vi } from 'vitest';
import { candidateSite, enabledFlags } from './flags';

const mode = vi.hoisted(() => ({ PILOT_MODE: 'on' }));
vi.mock('./env', () => ({ env: () => mode }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404');
  },
}));

beforeEach(() => {
  mode.PILOT_MODE = 'on';
});

describe('flags (AIV-P2-094)', () => {
  it('holds pilotMode only while PILOT_MODE=on, and no other flag either way', () => {
    expect([...enabledFlags()]).toEqual(['pilotMode']);
    mode.PILOT_MODE = 'off';
    expect([...enabledFlags()]).toEqual([]);
  });

  it('candidateSite() answers not-found while pilot mode is on and returns when off', () => {
    expect(candidateSite).toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    mode.PILOT_MODE = 'off';
    expect(candidateSite()).toBeUndefined();
  });
});
