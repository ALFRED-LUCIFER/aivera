export function MetricBare({ metric }: { metric: { value: number | null } }) {
  return <span>{metric.value}</span>;
}
