// @vitest-environment jsdom
import type { PortalView } from '@credalent/evidence';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type * as actions from '../services/portal.ts';
import { usePortalController } from './usePortalController.ts';

vi.mock('@/features/files', () => ({ uploadDefaults: {}, uploadFile: vi.fn() }));

// AIV-P1-187: the GitHub login field on the upload page. Synthetic logins only.
const TOKEN = 'a'.repeat(43);
const page: PortalView = {
  jobTitle: 'QA Automation Engineer',
  candidateName: 'Maria Santos',
  items: [],
  answers: [],
  answered: false,
  confirmLogin: true,
  login: null,
};
const services = () => {
  const savePortalAnswers = vi.fn(async () => 'saved' as const);
  return { savePortalAnswers } as unknown as typeof actions & { savePortalAnswers: typeof savePortalAnswers };
};

describe('usePortalController: the GitHub login', () => {
  // SAFETY: mutation check: removed the isGitHubLogin guard from submit in usePortalController -> this test failed (the refused login was sent)
  it.each(['-maria', 'maria--santos', 'https://github.com/maria-credalent-example'])(
    'a login GitHub would refuse (%j) is flagged and nothing is saved',
    async (login) => {
      const s = services();
      const { result } = renderHook(() => usePortalController(TOKEN, page, s));
      act(() => result.current.onLogin(login));
      await act(async () => result.current.onSend());
      expect(result.current.loginError).toBe(true);
      expect(s.savePortalAnswers).not.toHaveBeenCalled();
    },
  );

  it('a login she confirms is sent as typed; the server keeps it lower-cased', async () => {
    const s = services();
    const { result } = renderHook(() => usePortalController(TOKEN, page, s));
    act(() => result.current.onLogin('Maria-Credalent-Example'));
    await act(async () => result.current.onSave());
    expect(result.current.loginError).toBe(false);
    expect(s.savePortalAnswers).toHaveBeenCalledWith({
      token: TOKEN,
      answers: [],
      send: false,
      login: 'Maria-Credalent-Example',
    });
  });
});
