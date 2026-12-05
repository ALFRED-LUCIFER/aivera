import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { uploadFile } from '@/features/files';
import { acceptFor, type DirectUpload } from '@/features/files/domain/files.ts';
import { jobPageHref } from '@/features/job-header/domain/jobHeader.ts';
import { saveFailure, type SaveFailure } from '@/features/shell/domain/saveFailure.ts';
import {
  summariseCheck,
  withinSave,
  type AddApplicantsResult,
  type CheckCvsResult,
  type CvRow,
  type UploadSource,
} from '../domain/addApplicants.ts';
import { addApplicants, checkCvs } from '../services/addApplicants.ts';

// A few uploads at a time: each is a handful of server actions plus a status poll every 2 s, and Next.js runs a tab's
// server actions one after another, so 30 at once would queue every other request of the tab behind them. One queue
// serves every pick of the dialog session, so a second pick does not double it.
// shortcut: a slot is held through the malware scan's polling, so with scanning on 30 CVs take about ten scan rounds;
// CVs already clean can be saved meanwhile. Free the slot once the file is stored if pilot uploads prove slow.
const AT_ONCE = 3;

// One object for every render: the check's effect depends on it, so a fresh default would rerun it on each render.
const SERVICES = { addApplicants, checkCvs, uploadFile };

/**
 * The Add CVs dialog for one job (AIV-P1-019, AIV-P1-165): several CVs per pick, each uploaded straight to Blob storage
 * through the files module and listed by its name with its own result, then the clean ones filed with the chosen
 * source in one save of up to 200. The file names stay in the browser for the list only. Each clean CV is checked
 * before it can be added (AIV-P1-102): duplicates, other jobs and earlier submissions to this client, and nothing is
 * added until the recruiter confirms.
 */
export function useAddApplicantsController(jobId: string, services = SERVICES) {
  const router = useRouter();
  // Bumped when the dialog closes: uploads still running stop, and their results are dropped.
  const session = useRef(0);
  const keys = useRef(0);
  const queue = useRef<{ key: string; file: File }[]>([]);
  // Each listed file by its row, so "Try again" can send it again; never stored beyond this dialog session.
  const chosen = useRef(new Map<string, File>());
  const workers = useRef(0);
  const [open, setOpen] = useState(false);
  // No default: the recruiter says where these CVs came from (AIV-P1-165).
  const [source, setSource] = useState<UploadSource | null>(null);
  const [rows, setRows] = useState<CvRow[]>([]);
  const [over, setOver] = useState(0);
  // Ticked once, it stays ticked for this dialog session, every save a batch of its own; reopened, it is unticked.
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState<AddApplicantsResult | null>(null);
  // The save threw (a 403, the network): the CVs and source stay chosen (AIV-P2-064).
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [pending, startTransition] = useTransition();
  // One check at a time; a ref, so starting one is not a render of its own.
  const checking = useRef(false);
  // A refused or thrown check is not retried by itself; a new pick or reopening tries again.
  const [checkError, setCheckError] = useState<Exclude<CheckCvsResult, { ok: true }>['error'] | null>(null);
  // The save's idempotency key, kept for exactly these files: a second confirm of them adds nobody (AIV-P1-102).
  const batch = useRef<{ files: string; id: string } | null>(null);

  const ready = rows.flatMap((r) =>
    r.upload.phase === 'done' && !r.added ? [{ key: r.key, fileId: r.upload.fileId }] : [],
  );
  // The rows the next save is about: not yet added (AIV-P1-111's status line).
  const unsaved = rows.filter((r) => !r.added);
  const unchecked = rows.flatMap((r) => (r.upload.phase === 'done' && !r.added && !r.check ? [r.upload.fileId] : []));
  const uncheckedKey = unchecked.join(',');
  // The CVs ready meanwhile wait for the next round, so a pick of 30 is checked in a few calls, not 30.
  useEffect(() => {
    if (checking.current || checkError || !uncheckedKey) return;
    const mine = session.current;
    checking.current = true;
    services
      .checkCvs({ jobId, fileIds: uncheckedKey.split(',') })
      .then((outcome) => {
        if (session.current !== mine) return;
        checking.current = false;
        if (!outcome.ok) return setCheckError(outcome.error);
        const byFile = new Map(outcome.checks.map((c) => [c.fileId, c]));
        setRows((list) =>
          list.map((r) => {
            const check = r.upload.phase === 'done' ? byFile.get(r.upload.fileId) : undefined;
            return check ? { ...r, check } : r;
          }),
        );
      })
      .catch((error: unknown) => {
        if (session.current !== mine) return;
        checking.current = false;
        // A thrown check (the network, a 403) is shown and not retried by itself either.
        setCheckError('failed');
        setFailure(saveFailure(error));
      });
  }, [jobId, services, uncheckedKey, checkError]);
  const busy = rows.some(
    (r) => r.upload.phase === 'idle' || r.upload.phase === 'uploading' || r.upload.phase === 'checking',
  );

  /** Uploads each file in turn, a few at a time, for this dialog session only. */
  function enqueue(files: { key: string; file: File }[]) {
    setResult(null);
    setFailure(null);
    setCheckError(null);
    for (const { key, file } of files) chosen.current.set(key, file);
    const mine = session.current;
    const alive = () => session.current === mine;
    const patch = (key: string) => (upload: DirectUpload) => {
      if (alive()) setRows((list) => list.map((r) => (r.key === key ? { ...r, upload } : r)));
    };
    queue.current.push(...files);
    const worker = async () => {
      workers.current++;
      try {
        while (alive()) {
          const next = queue.current.shift();
          if (!next) return;
          await services.uploadFile('cv', next.file, patch(next.key), alive);
        }
      } finally {
        workers.current--;
      }
    };
    for (let i = workers.current; i < AT_ONCE; i++) void worker();
  }

  return {
    open,
    onOpenChange(next: boolean) {
      setOpen(next);
      if (!next) {
        session.current++;
        queue.current = [];
        chosen.current.clear();
        setSource(null);
        setRows([]);
        setOver(0);
        setConfirmed(false);
        setResult(null);
        setFailure(null);
        checking.current = false;
        setCheckError(null);
        batch.current = null;
      }
    },
    source: source ?? '',
    onSourceChange: (value: string) => setSource(value as UploadSource),
    accept: acceptFor('cv'),
    onSelectCvs(files: File[]) {
      const { take, over: left } = withinSave(files, rows);
      const picked = take.map((file) => ({ key: String(keys.current++), file }));
      const listed: CvRow[] = picked.map(({ key, file }) => ({ key, name: file.name, upload: { phase: 'idle' } }));
      setRows((list) => [...list, ...listed]);
      setOver(left);
      enqueue(picked);
    },
    // An upload that did not finish (the network, storage) goes again; the other rows keep their state (AIV-P1-267).
    onRetry(key: string) {
      const file = chosen.current.get(key);
      if (!file) return;
      setRows((list) => list.map((r) => (r.key === key ? { ...r, upload: { phase: 'idle' } } : r)));
      enqueue([{ key, file }]);
    },
    rows,
    over,
    readyCount: ready.length,
    unsavedCount: unsaved.length,
    failedCount: unsaved.filter((r) => r.upload.phase === 'error').length,
    // A failed row goes on Remove (AIV-P1-111), or "Try again" when its upload did not finish (onRetry).
    onRemove(key: string) {
      chosen.current.delete(key);
      setRows((list) => list.filter((r) => r.key !== key));
    },
    confirmed,
    onConfirmedChange: setConfirmed,
    check: summariseCheck(rows),
    // A ready CV without its check is being checked, or waits for the round in flight.
    checking: unchecked.length > 0 && !checkError,
    checkError,
    // CVs already clean can be saved while others are still uploading, once the ready ones are checked; each save takes
    // the ready ones.
    canSubmit: ready.length > 0 && unchecked.length === 0 && source !== null && confirmed && !pending,
    pending,
    result,
    failure,
    // After a save, with nothing new waiting, the one primary action is the ranking (AIV-P1-165).
    sheetHref: `${jobPageHref(jobId, 'import')}/sheet`,
    rankingHref: rows.some((r) => r.added) && ready.length === 0 && !busy ? jobPageHref(jobId, 'candidates') : null,
    onSubmit() {
      if (!source) return;
      const files = ready.map((r) => r.fileId).join(',');
      if (batch.current?.files !== files) batch.current = { files, id: crypto.randomUUID() };
      const batchId = batch.current.id;
      startTransition(async () => {
        setFailure(null);
        let outcome;
        try {
          outcome = await services.addApplicants({
            jobId,
            rightToProcessConfirmed: true,
            source,
            fileIds: ready.map((r) => r.fileId),
            batchId,
          });
        } catch (error) {
          return setFailure(saveFailure(error));
        }
        setResult(outcome);
        if (!outcome.ok) return;
        // Intake answers in the order the CVs were sent.
        const added = new Map(
          ready.map((r, i) => [r.key, outcome.applications[i]?.created === false ? 'sourceAdded' : 'created'] as const),
        );
        setRows((list) =>
          list.map((r) => {
            const outcomeOf = added.get(r.key);
            return outcomeOf ? { ...r, added: outcomeOf } : r;
          }),
        );
        // The job header's Add CVs count, and the ranking, read the new applicants (AIV-P1-101).
        router.refresh();
      });
    },
  };
}

export type AddApplicantsController = ReturnType<typeof useAddApplicantsController>;
