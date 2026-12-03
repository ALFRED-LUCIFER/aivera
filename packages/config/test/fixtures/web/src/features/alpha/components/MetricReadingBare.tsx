export function MetricReadingBare({ reading }: { reading: { projection: { value: number | null } } }) {
  return <span>{String(reading.projection.value)}</span>;
}
