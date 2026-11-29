import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useDirectUpload } from '@/features/files';
import { jobPageHref } from '@/features/job-header/domain/jobHeader.ts';
import {
  addedOf,
  completeMapping,
  isWaiting,
  POLL_MS,
  type Added,
  type SheetActionError,
  type SheetField,
  type SheetImportView,
} from '../domain/sheetImport.ts';
import * as actions from '../services/sheetImport.ts';

/**
 * One sheet import on a job (AIV-P1-103): the file uploaded through the files module, then the import started and its
 * id put in the URL; the page reloads while the worker reads it, the recruiter confirms the mapping, the page reloads
 * while the worker checks the rows and fetches the CV links, and "Add N people to this job" adds them. `view` is the
 * page's read of the import, null before one is started.
 */
export function useSheetImportController(jobId: string, view: SheetImportView | null, services = actions) {
  const upload = useDirectUpload('candidate_sheet');
  const router = useRouter();
  const started = useRef<string | null>(null);
  const [mapping, setMapping] = useState(view?.mapping ?? null);
  // The import and its step: the header row arrives with `mapping` after `reading` (AIV-P1-172), so a step change on a
  // refresh reseeds the proposal too, not only another import.
  const step = view && `${view.id}:${view.status}`;
  const [mappingOf, setMappingOf] = useState(step);
  const [confirmed, setConfirmed] = useState(false);
  // Counted before adding: once added, the stored import no longer holds its rows (AGENTS.md 1.9).
  const [added, setAdded] = useState<Added | null>(null);
  const [error, setError] = useState<SheetActionError | null>(null);
  const [pending, startTransition] = useTransition();

  // Another import, or another step of this one, arrived: start from its mapping and an unticked box.
  if (step !== mappingOf) {
    setMappingOf(step);
    setMapping(view?.mapping ?? null);
    setConfirmed(false);
  }

  const status = view?.status;
  useEffect(() => {
    if (!isWaiting(status)) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [status, router]);

  // Once per clean upload: start the import and keep its id in the URL, so a reload finds it.
  useEffect(() => {
    if (upload.state.phase !== 'done' || started.current === upload.state.fileId) return;
    const fileId = (started.current = upload.state.fileId);
    startTransition(async () => {
      const result = await services
        .startSheetImport({ jobId, fileId })
        .catch(() => ({ ok: false, error: 'failed' }) as const);
      if (!result.ok) return setError(result.error);
      router.replace(`${jobPageHref(jobId, 'import')}/sheet?import=${result.sheetImportId}` as Route);
    });
  }, [upload.state, jobId, router, services]);

  const submittable = mapping && completeMapping(mapping);

  return {
    view,
    upload: upload.state,
    accept: upload.accept,
    onSelectFile(file: File) {
      setError(null);
      void upload.onSelect(file);
    },
    mapping,
    onMappingChange(field: SheetField, column: number | null) {
      setError(null);
      setMapping((current) => current && { ...current, [field]: column });
    },
    canConfirmMapping: Boolean(submittable) && !pending,
    onConfirmMapping() {
      if (!view || !submittable) return;
      startTransition(async () => {
        const result = await services
          .confirmSheetMapping({ sheetImportId: view.id, mapping: submittable })
          .catch(() => ({ ok: false, error: 'failed' }) as const);
        if (!result.ok) return setError(result.error);
        router.refresh();
      });
    },
    confirmed,
    onConfirmedChange: setConfirmed,
    /** The preview's confirm: rejects on a refusal, so the preview says nothing changed. */
    async onAdd() {
      if (!view) return;
      const outcome = addedOf(view);
      const result = await services.addSheetImport({ sheetImportId: view.id, rightToProcessConfirmed: true });
      if (!result.ok) throw new Error(result.error);
      setAdded(outcome);
      router.refresh();
    },
    added,
    /** Back to choosing a file; the abandoned import adds nobody. */
    onStartOver() {
      upload.reset();
      setError(null);
      router.replace(`${jobPageHref(jobId, 'import')}/sheet` as Route);
    },
    pending,
    error,
  };
}

export type SheetImportController = ReturnType<typeof useSheetImportController>;
