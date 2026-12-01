import { useAzureMonitor } from '@azure/monitor-opentelemetry';
import { describe, expect, it, vi } from 'vitest';
import { initTelemetry, samplingRatio } from './init.ts';
import { redactingLogRecordProcessor, redactingSpanProcessor } from './redact.ts';

vi.mock('@azure/monitor-opentelemetry', () => ({ useAzureMonitor: vi.fn() }));

describe('initTelemetry', () => {
  it('stays off without a connection string (local development, tests)', () => {
    initTelemetry('web', undefined);
    expect(useAzureMonitor).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: dropped spanProcessors from the options -> this test failed
  it('exports every trace through the redacting processors, with Live Metrics off', () => {
    initTelemetry('web', 'InstrumentationKey=00000000-0000-0000-0000-000000000000');
    expect(process.env['APPLICATION_INSIGHTS_NO_STATSBEAT']).toBe('true');
    expect(useAzureMonitor).toHaveBeenCalledWith(
      expect.objectContaining({
        samplingRatio: 1,
        tracesPerSecond: 0,
        enableLiveMetrics: false,
        spanProcessors: [redactingSpanProcessor],
        logRecordProcessors: [redactingLogRecordProcessor],
      }),
    );
  });
});

describe('Scenario: Sampling is set per environment and rates stay right (AIV-P1-124)', () => {
  it('reads TELEMETRY_SAMPLING_RATIO, every trace when unset', () => {
    expect(samplingRatio(undefined)).toBe(1);
    expect(samplingRatio('0.5')).toBe(0.5);
    expect(samplingRatio('1')).toBe(1);
  });

  it.each(['0', '-0.1', '1.5', 'half', '', 'NaN'])('rejects %j', (value) => {
    expect(() => samplingRatio(value)).toThrow('TELEMETRY_SAMPLING_RATIO');
  });

  it('passes the ratio to the distro', () => {
    process.env['TELEMETRY_SAMPLING_RATIO'] = '0.5';
    try {
      initTelemetry('worker', 'InstrumentationKey=00000000-0000-0000-0000-000000000000');
      expect(useAzureMonitor).toHaveBeenLastCalledWith(expect.objectContaining({ samplingRatio: 0.5 }));
    } finally {
      delete process.env['TELEMETRY_SAMPLING_RATIO'];
    }
  });
});
