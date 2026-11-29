import { useState, useTransition } from 'react';
import { factErrors, factsForm, factsOf, type FactsForm, type FactsView, type PackPage } from '../domain/pack.ts';
import * as actions from '../services/packFacts.ts';

/**
 * "Add what you know" / "Edit what you know" on each member of a pack (AIV-P1-174): one dialog open at a time, filled
 * from what is stored. Save is the only thing that writes; a refused or failed save keeps the dialog open with what was
 * typed. The action's revalidation brings the stored facts back to the page.
 */
export function useMemberFactsController(
  pack: Pick<PackPage, 'packId' | 'members'>,
  services: Pick<typeof actions, 'setMemberFacts'> = actions,
): FactsView {
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [form, setForm] = useState<FactsForm>(factsForm(null));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();
  return {
    openFor,
    onOpenChange(candidateId, open) {
      if (pending) return;
      setOpenFor(open ? candidateId : null);
      if (!open) return;
      setForm(factsForm(pack.members.find((m) => m.candidateId === candidateId)?.facts ?? null));
      setErrors({});
      setFailed(false);
    },
    form,
    onFieldChange: (field, value) => setForm((now) => ({ ...now, [field]: value })),
    errors,
    failed,
    pending,
    onSave: () =>
      start(async () => {
        if (!openFor) return;
        const facts = factsOf(form);
        const refused = factErrors(facts);
        setErrors(refused);
        if (Object.keys(refused).length > 0) return;
        // A throw would reach the error boundary and take what was typed with it.
        const result = await services
          .setMemberFacts({ packId: pack.packId, candidateId: openFor, facts })
          .catch(() => ({ ok: false, error: 'failed' }) as const);
        if (!result.ok && result.error === 'invalid') setErrors({ [result.field.split('.')[1] ?? '']: result.message });
        setFailed(!result.ok && result.error === 'failed');
        if (result.ok) setOpenFor(null);
      }),
  };
}
