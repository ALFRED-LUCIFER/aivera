import { useRef, useState } from 'react';
import { uploadDefaults, uploadFile } from '@/features/files';
import { acceptFor, type DirectUpload } from '@/features/files/domain/files.ts';
import { applyErrors, filledLinks, type ApplyModel, type ApplyPhase, type ApplyPrefill } from '../domain/apply.ts';
import * as actions from '../services/apply.ts';

/**
 * The apply form's fields, the CV's direct upload and the send (AIV-P3-008). The CV goes straight to Blob storage through
 * the files feature's `uploadFile`, as this form's own key (a random id made here, which is all a guest has). The send is
 * validated here for the messages and again on the server. A refused send keeps everything typed.
 */
export function useApplyController(
  slug: string,
  prefill: ApplyPrefill,
  services: typeof actions = actions,
): ApplyModel {
  const [applyKey] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState<ApplyModel['values']>({ ...prefill, workLinks: ['', ''], consent: false });
  const [upload, setUpload] = useState<DirectUpload>({ phase: 'idle' });
  const [errors, setErrors] = useState<ApplyModel['errors']>({});
  const [failure, setFailure] = useState<ApplyModel['failure']>(null);
  const [phase, setPhase] = useState<ApplyPhase>('editing');
  // The latest upload: an older one's results are dropped when a newer file is chosen.
  const run = useRef(0);
  // A ref, not state: two presses in one tick both see the state from before.
  const busy = useRef(false);

  const cvFileId = upload.phase === 'done' ? upload.fileId : null;
  const input = { slug, applyKey, ...values, cvFileId, consent: values.consent as true };

  async function send() {
    const found = applyErrors(input);
    setErrors(found ?? {});
    setFailure(null);
    if (found || busy.current) return;
    busy.current = true;
    setPhase('sending');
    const result = await services.sendApplication(input).catch(() => ({ ok: false, error: 'failed' }) as const);
    busy.current = false;
    if (result.ok) return setPhase('sent');
    setPhase('editing');
    // A CV the server will not take is shown at the picker and dropped, so the next send does not carry it.
    if (result.error === 'cvNotAccepted') setUpload({ phase: 'error', message: 'notAccepted' });
    else setFailure(result.error);
  }

  return {
    phase,
    values,
    errors,
    failure,
    upload,
    accept: acceptFor('cv'),
    onChange: (field, value) => setValues((v) => ({ ...v, [field]: value })),
    onLink: (index, value) =>
      setValues((v) => ({ ...v, workLinks: v.workLinks.map((l, i) => (i === index ? value : l)) as [string, string] })),
    onConsent: (consent) => setValues((v) => ({ ...v, consent })),
    onFile(file) {
      const mine = ++run.current;
      const alive = () => run.current === mine;
      void uploadFile('cv', file, (next) => alive() && setUpload(next), alive, {
        ...uploadDefaults,
        requestUpload: (request) => services.requestApplyUpload(slug, applyKey, request),
        completeUpload: (fileId) => services.completeApplyUpload(slug, applyKey, fileId),
        uploadStatus: (fileId) => services.applyUploadStatus(slug, applyKey, fileId),
      });
    },
    onSend: () => void send(),
    sentWithoutLinks: filledLinks(values.workLinks).length === 0,
  };
}
