import { usageLimit, usageResult } from '../../native-usage.mjs';

export function openCodeUsage(result, model) {
  if (!result) return usageResult([]);
  const limits = Object.entries(result.go || {}).map(([id, row]) => usageLimit({
    id: `go-${id}`, label: `OpenCode Go · ${id}`, usedPercent: row.percent, resetsAt: row.resetsAt,
    period: id === 'weekly' ? 'weekly' : id === 'monthly' ? 'monthly' : 'other',
    headerEligible: model?.providerID === 'opencode-go' }));
  for (const [index, budget] of (result.budgets || []).entries()) limits.push(usageLimit({
    id: `budget-${index}`, label: `Monthly budget${budget.shared ? ' · shared' : ''}`,
    total: budget.limit, remaining: budget.limit - budget.spent, unit: 'USD',
    resetsAt: budget.resetsAt, period: 'monthly' }));
  return usageResult(limits);
}

export async function installUsage(ctx, startUsage) {
  if (!ctx.client?.experimental?.usage?.limits) return;
  const location = ctx.location || ctx.data.location.default();
  return startUsage({
    current: () => JSON.stringify(ctx.ui.router.current()),
    usage: async () => {
      const route = ctx.ui.router.current();
      const model = route?.sessionID ? ctx.data.session.get(route.sessionID)?.model : null;
      return openCodeUsage(await ctx.client.experimental.usage.limits({ location }), model);
    }
  });
}
