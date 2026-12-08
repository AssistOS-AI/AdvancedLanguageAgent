import { finite, usageLimit, usageResult } from '../../native-usage.mjs';

export function claudeUsage(result) {
  const values = result?.rate_limits;
  const limits = [];
  for (const [id, label] of [['five_hour', '5 hours'], ['seven_day', 'Weekly'],
    ['seven_day_opus', 'Weekly · Opus'], ['seven_day_sonnet', 'Weekly · Sonnet'], ['seven_day_oauth_apps', 'Weekly · OAuth apps']]) {
    if (!values?.[id]) continue;
    limits.push(usageLimit({ id, label, usedPercent: values[id].utilization, resetsAt: values[id].resets_at,
      period: id.startsWith('seven_day') ? 'weekly' : 'other', headerEligible: id === 'seven_day' }));
  }
  for (const [index, row] of (values?.model_scoped || []).entries()) limits.push(usageLimit({
    id: `model-${index}`, label: `Weekly · ${row.display_name}`, period: 'weekly',
    usedPercent: row.utilization, resetsAt: row.resets_at, headerEligible: false }));
  if (values?.extra_usage?.is_enabled) limits.push(usageLimit({ id: 'extra', label: 'Extra usage',
    usedPercent: values.extra_usage.utilization, period: 'monthly' }));
  return usageResult(limits, result?.rate_limits_available === false ? 'unsupported' : 'unavailable');
}

export function claudeUsageAdapter(control) {
  let latest;
  return {
    async read() {
      try { return claudeUsage(await control({ subtype: 'get_usage', skip_behaviors: true, detached: true })); }
      catch { return latest && Date.now() - latest.fetchedAt < 120000 ? latest : usageResult([], 'unavailable'); }
    },
    receive(record) {
      if (record.type !== 'rate_limit_event') return;
      const info = record.rate_limit_info;
      const windows = info?.unifiedWindows || (info?.rateLimitType ? { [info.rateLimitType]: info } : {});
      const limits = Object.entries(windows).filter(([, row]) => finite(row?.utilization)).map(([id, row]) => usageLimit({
        id, label: id.replaceAll('_', ' '), usedPercent: row.utilization * 100,
        resetsAt: row.resetsAt * 1000, period: id.startsWith('seven_day') ? 'weekly' : 'other' }));
      if (limits.length) latest = { ...usageResult(limits), fetchedAt: Date.now() };
    }
  };
}
