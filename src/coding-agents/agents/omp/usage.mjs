import { finite, usageLimit, usageResult } from '../../native-usage.mjs';

export async function ompUsage(context) {
  const model = context.models?.current ? context.models.current() : context.model;
  const registry = context.modelRegistry;
  if (!model?.provider || !registry.authStorage?.usage?.reports) return usageResult([]);
  const reports = await registry.authStorage.usage.reports({ provider: model.provider,
    baseUrlResolver: provider => registry.getProviderBaseUrl(provider) });
  const matching = (reports || []).filter(report => report.provider === model.provider);
  const limits = matching.flatMap((report, index) => (report.limits || []).map(row => {
    const amount = row.amount || {}, window = row.window || {};
    const remainingPercent = finite(amount.remainingFraction) ? 100 * amount.remainingFraction
      : finite(amount.usedFraction) ? 100 * (1 - amount.usedFraction)
        : amount.unit === 'percent' && finite(amount.used) ? 100 - amount.used : null;
    return usageLimit({ id: `${index}-${row.id}`, label: `${matching.length > 1 ? `Account ${index + 1} · ` : ''}${row.label || window.label}`,
      remainingPercent, remaining: amount.remaining ?? (finite(amount.limit) && finite(amount.used) ? amount.limit - amount.used : null),
      total: amount.limit, unit: amount.unit, resetsAt: window.resetsAt, durationMs: window.durationMs,
      period: ['7d', 'weekly'].includes(window.id) ? 'weekly' : window.id === 'monthly' ? 'monthly' : 'other',
      // An aggregate report cannot identify which account the native credential router will use next.
      headerEligible: matching.length === 1 && (!row.scope?.modelId || row.scope.modelId === model.id) });
  }));
  return usageResult(limits);
}
