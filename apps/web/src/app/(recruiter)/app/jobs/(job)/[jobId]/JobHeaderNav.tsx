'use client';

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

export function JobHeaderNav({ view, canImport }: { view: JobHeaderView; canImport: boolean }) {
  const ownerChange = view.ownerChange ?? { currentUserId: null, options: [] };
  const owner = useChangeOwnerController(view.jobId, ownerChange);
  const addCvs = useAddApplicantsController(view.jobId);
  const close = useCloseJobController(view.jobId, view.closed);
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
