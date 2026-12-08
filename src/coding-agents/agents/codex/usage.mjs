import { usageLimit, usageResult } from '../../native-usage.mjs';

export function codexUsage(result) {
  const buckets = result?.rateLimitsByLimitId ? Object.values(result.rateLimitsByLimitId) : [result?.rateLimits];
  const limits = buckets.flatMap((bucket, index) => ['primary', 'secondary'].flatMap(window => {
    const value = bucket?.[window];
    if (!value) return [];
    const minutes = value.windowDurationMins;
    return [usageLimit({ id: `${index}-${window}`, label: `${bucket.limitName || 'Account'} · ${minutes === 10080 ? 'Weekly' : minutes ? `${minutes / 60}h` : window}`,
      usedPercent: value.usedPercent, resetsAt: value.resetsAt * 1000, durationMs: minutes * 60000 })];
  }));
  return usageResult(limits);
}
