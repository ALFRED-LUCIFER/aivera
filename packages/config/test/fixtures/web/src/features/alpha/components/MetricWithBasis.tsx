import { StatTile } from '@credalent/ui';

export function MetricWithBasis({ label, figure }: { label: string; figure: string | null }) {
  return <StatTile label={label} value={figure} basis="observed" basisLabel={label} notAvailableLabel={label} />;
}
