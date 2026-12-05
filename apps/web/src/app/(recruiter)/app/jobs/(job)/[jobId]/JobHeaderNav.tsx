'use client';

import { useTranslations } from '@credalent/i18n/react';
import { AddApplicantsDialog, useAddApplicantsController } from '@/features/add-applicants';
import { ChangeHiringOwner } from '@/features/job-header/components/ChangeHiringOwner.tsx';
import { CloseJob } from '@/features/job-header/components/CloseJob.tsx';
import { EditJobDetails } from '@/features/job-header/components/EditJobDetails.tsx';
import { AddCvsButton, JobHeader } from '@/features/job-header/components/JobHeader.tsx';
import { addCvsIsNext, type JobHeaderView } from '@/features/job-header/domain/jobHeader.ts';
import { useChangeOwnerController } from '@/features/job-header/hooks/useChangeOwnerController.ts';
import { useCloseJobController } from '@/features/job-header/hooks/useCloseJobController.ts';
import { useEditDetailsController } from '@/features/job-header/hooks/useEditDetailsController.ts';
import { useCurrentJobPage } from '@/features/job-header/hooks/useCurrentJobPage.ts';

/** `hired`: a hire is recorded on the job, which the close confirm's default reason says (AIV-P1-290). */
export function JobHeaderNav({ view, canImport, hired }: { view: JobHeaderView; canImport: boolean; hired: boolean }) {
  const t = useTranslations('jobHeader');
  const job = view.title;
  const ownerChange = view.ownerChange ?? { currentUserId: null, options: [] };
  // Each confirm's reason starts from an editable default naming the action (AIV-P1-290); the person still confirms.
  const owner = useChangeOwnerController(
    view.jobId,
    ownerChange,
    t(view.hiringOwner === null ? 'owner.defaultReasonAssign' : 'owner.defaultReason', { job }),
  );
  const addCvs = useAddApplicantsController(view.jobId);
  const close = useCloseJobController(
    view.jobId,
    view.closed,
    t(view.closed ? 'reopen.defaultReason' : hired ? 'close.defaultReasonHired' : 'close.defaultReason', { job }),
  );
  const details = useEditDetailsController(view.jobId, {
    title: view.title,
    description: view.description,
    location: view.location ?? '',
    deadlineOn: view.nextDeadline?.on ?? '',
    deadlineKind: view.nextDeadline?.kind ?? 'shortlist',
  });
  const current = useCurrentJobPage();
  return (
    <JobHeader
      view={view}
      current={current}
      // Adding CVs, editing and closing are all for admins and recruiters (`candidate.create`, `job.edit_details`,
      // `job.change_stage`); each action checks its own again.
      jobActions={
        canImport && (
          <>
            <EditJobDetails view={details} jobId={view.jobId} published={view.published} />
            <CloseJob view={close} reopen={view.closed} />
          </>
        )
      }
      addCvs={
        canImport && (
          <AddApplicantsDialog
            {...addCvs}
            jobTitle={view.title}
            trigger={<AddCvsButton primary={addCvsIsNext(view.rubric, current)} />}
          />
        )
      }
      ownerAction={
        view.ownerChange && (
          <ChangeHiringOwner
            view={owner}
            options={view.ownerChange.options}
            hasOwner={view.hiringOwner !== null}
            jobTitle={view.title}
          />
        )
      }
    />
  );
}
