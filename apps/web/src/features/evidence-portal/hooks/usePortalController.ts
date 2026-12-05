import type { PortalView } from '@credalent/evidence';
import { useRef, useState } from 'react';
import { uploadDefaults, uploadFile } from '@/features/files';
import { acceptFor } from '@/features/files/domain/files.ts';
import {
  answersOf,
  isGitHubLogin,
  initialItems,
  PORTAL_MAX_BYTES,
  type ItemState,
  type Phase,
  type PortalModel,
} from '../domain/portal.ts';
import * as actions from '../services/portal.ts';

/**
 * The portal's fields (AIV-P1-041): a link, a file or the interview choice per item, saved against the link or sent.
 * Each item's upload goes straight to Blob storage through the files feature's `uploadFile`, authorised by the token.
 * With no token it is a recruiter's preview (AIV-P1-038): nothing is uploaded, saved or sent.
 */
export function usePortalController(
  token: string | null,
  page: PortalView,
  services: typeof actions = actions,
): PortalModel {
  const [items, setItems] = useState(() => initialItems(page));
  const [phase, setPhase] = useState<Phase>('editing');
  const [login, setLogin] = useState(page.login ?? '');
  const [loginError, setLoginError] = useState(false);
  // The latest upload per item: an older one's results are dropped when a newer file is chosen.
  const runs = useRef(new Map<string, number>());
  const busy = useRef(false);
  const update = (id: string, patch: Partial<ItemState>) =>
    setItems((all) => {
      const current = all[id];
      return current ? { ...all, [id]: { ...current, ...patch } } : all;
    });

  async function submit(send: boolean) {
    // A ref, not state: two presses in one tick both see the state from before.
    if (!token || busy.current) return;
    // A login GitHub would refuse is stopped here, and on the server again; nothing is saved (AIV-P1-187).
    const typed = login.trim();
    if (page.confirmLogin && typed !== '' && !isGitHubLogin(typed)) return setLoginError(true);
    setLoginError(false);
    busy.current = true;
    setPhase(send ? 'sending' : 'saving');
    const result = await services
      .savePortalAnswers({ token, answers: answersOf(items), send, login: page.confirmLogin && typed ? typed : null })
      .catch(() => 'failed' as const);
    busy.current = false;
    setPhase(result);
  }

  return {
    preview: token === null,
    items,
    phase,
    accept: acceptFor('portal'),
    onLink: (id, link) => update(id, { link }),
    onInterview: (id, interview) => update(id, { interview }),
    onNote: (id, note) => update(id, { note }),
    login,
    loginError,
    onLogin: setLogin,
    onFile(id, file) {
      if (!token) return;
      const mine = (runs.current.get(id) ?? 0) + 1;
      runs.current.set(id, mine);
      // Over 20 MB nothing is requested or uploaded; the server checks the size again.
      if (file.size > PORTAL_MAX_BYTES) return update(id, { tooLarge: true, upload: { phase: 'idle' } });
      update(id, { tooLarge: false, fileId: null });
      const alive = () => runs.current.get(id) === mine;
      void uploadFile(
        'portal',
        file,
        (next) =>
          alive() && update(id, next.phase === 'done' ? { upload: next, fileId: next.fileId } : { upload: next }),
        alive,
        {
          ...uploadDefaults,
          requestUpload: (input) => services.requestPortalUpload(token, input),
          completeUpload: (fileId) => services.completePortalUpload(token, fileId),
          uploadStatus: (fileId) => services.portalUploadStatus(token, fileId),
        },
      );
    },
    onSave: () => void submit(false),
    onSend: () => void submit(true),
  };
}
