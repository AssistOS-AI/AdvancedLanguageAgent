import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { finite, usageLimit, usageResult } from '../../native-usage.mjs';

const execute = promisify(execFile);
export function agyUsage(result) {
  if (result?.status !== 'SUCCESS' || !Array.isArray(result.command?.data?.groups)) return usageResult([], 'unavailable');
  const limits = result.command.data.groups.flatMap(group => (group.buckets || []).map(value => usageLimit({
      id: value.id, label: `${group.name} · ${value.name || value.window || value.id}`,
      remainingPercent: finite(value.remaining_fraction) ? value.remaining_fraction * 100 : value.remaining_percentage,
      remaining: value.remaining_amount, unit: 'requests', resetsAt: value.reset_time,
      period: /(?:^|[_\s-])(?:weekly|week|7d|7day|7_day|seven_day)(?:$|[_\s-])/iu.test(`${value.id} ${value.window || ''}`) ? 'weekly' : 'other' })));
  return usageResult(limits, 'unavailable');
}

// Invoked by the already confined native launcher, using its executable and environment.
export async function readAgyUsage(binary, env) {
  const { stdout } = await execute(binary, ['usage', '--json'], { env, timeout: 8000, maxBuffer: 256 * 1024 });
  return agyUsage(JSON.parse(stdout));
}
