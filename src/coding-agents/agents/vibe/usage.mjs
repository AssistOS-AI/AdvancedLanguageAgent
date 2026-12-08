import { usageLimit, usageResult } from '../../native-usage.mjs';

export function vibeUsage(result) {
  const budget = result?.account?.budget;
  return usageResult(budget ? [usageLimit({ id: 'budget', label: 'Monthly Vibe allowance', period: 'monthly',
    usedPercent: budget.usagePercentage, resetsAt: budget.resetAt })] : []);
}
