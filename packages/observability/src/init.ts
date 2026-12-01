import { useAzureMonitor } from '@azure/monitor-opentelemetry';
import { redactingLogRecordProcessor, redactingSpanProcessor } from './redact.ts';

/**
 * The share of traces kept, from TELEMETRY_SAMPLING_RATIO (infra/ sets it per environment; AIV-P1-124): 0 < r <= 1,
 * every trace when unset. Anything else stops the process at start rather than silently sampling wrongly.
 */
export function samplingRatio(value: string | undefined): number {
  if (value === undefined) return 1;
  const ratio = Number(value);
  if (value.trim() === '' || !(ratio > 0 && ratio <= 1)) throw new Error('TELEMETRY_SAMPLING_RATIO must be in (0, 1]');
  return ratio;
}

/**
 * Exports traces, metrics and logs to Application Insights with the Azure Monitor OpenTelemetry distro. No connection
 * string (local development, tests) leaves telemetry off. Call once, at process start, before other imports.
 */
export function initTelemetry(service: 'web' | 'worker', connectionString: string | undefined): void {
  if (!connectionString) return;
  // The cloud role name in Application Insights.
  process.env['OTEL_SERVICE_NAME'] ??= `credalent-${service}`;
  // Statsbeat (the SDK's own usage counters) goes to a West US endpoint, outside the region (AGENTS.md 1.10). The
  // legacy name turns all of it off; the current one only the non-essential part.
  // shortcut: the distro still polls settings.sdk.monitor.azure.com for its config; no switch exists in 1.20.1, recheck on upgrade
  process.env['APPLICATION_INSIGHTS_NO_STATSBEAT'] ??= 'true';
  process.env['APPLICATIONINSIGHTS_STATSBEAT_DISABLED'] ??= 'true';
  useAzureMonitor({
    azureMonitorExporterOptions: { connectionString },
    // A fixed ratio (the distro's default is a 5-per-second rate limit); each kept item carries its itemCount, which
    // the alert and workbook queries sum so rates stay right (infra/monitoring).
    samplingRatio: samplingRatio(process.env['TELEMETRY_SAMPLING_RATIO']),
    tracesPerSecond: 0,
    // Live Metrics reads spans before the processors below run; off, so nothing reaches Azure unredacted.
    enableLiveMetrics: false,
    spanProcessors: [redactingSpanProcessor],
    logRecordProcessors: [redactingLogRecordProcessor],
  });
}
