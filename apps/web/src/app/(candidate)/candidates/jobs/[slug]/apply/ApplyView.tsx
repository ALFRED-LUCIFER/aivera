'use client';

import type { ApplyPrefill } from '@/features/candidate-apply/domain/apply.ts';
import { ApplyForm, ApplySent } from '@/features/candidate-apply/components/ApplyForm.tsx';
import { useApplyController } from '@/features/candidate-apply/hooks/useApplyController.ts';

type Props = {
  title: string;
  slug: string;
  competencies: { name: string; evidenceExpected: string }[];
  signedIn: boolean;
  competencyCount: number;
  prefill: ApplyPrefill;
};

// The client boundary: the controller owns the fields, the CV upload and the send.
export function ApplyView({ title, slug, competencies, signedIn, competencyCount, prefill }: Props) {
  const model = useApplyController(slug, prefill);
  return model.phase === 'sent' ? (
    <ApplySent title={title} slug={slug} competencyCount={competencyCount} withoutLinks={model.sentWithoutLinks} />
  ) : (
    <ApplyForm title={title} slug={slug} competencies={competencies} signedIn={signedIn} model={model} />
  );
}
