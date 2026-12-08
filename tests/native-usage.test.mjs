import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { usageController, usageLimit, WEEK_MS } from '../src/coding-agents/native-usage.mjs';
import { modelController, modelSocketPath, serveModels, requestNativeModels } from '../src/coding-agents/native-models.mjs';
import { codexUsage } from '../src/coding-agents/agents/codex/usage.mjs';
import { claudeUsage, claudeUsageAdapter } from '../src/coding-agents/agents/claude/usage.mjs';
import { vibeUsage } from '../src/coding-agents/agents/vibe/usage.mjs';
import { ompUsage } from '../src/coding-agents/agents/omp/usage.mjs';
import { piUsage } from '../src/coding-agents/agents/pi/usage.mjs';
import { agyUsage } from '../src/coding-agents/agents/agy/usage.mjs';
import { openCodeUsage, installUsage } from '../src/coding-agents/agents/opencode/usage.mjs';

const resetsAt = Date.parse('2027-01-08T10:00:00Z');
test('Codex distinguishes a weekly window from the five-hour window and omits account metadata', () => {
  const result = codexUsage({ rateLimits: { limitId: 'codex', primary: { usedPercent: 70, windowDurationMins: 300, resetsAt: resetsAt / 1000 },
    secondary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: resetsAt / 1000 }, credits: { balance: 'secret' } } });
  assert.deepEqual(result.limits.map(row => [row.period, row.remainingPercent]), [['other', 30], ['weekly', 70]]);
  assert.equal(result.limits[1].resetsAt, resetsAt);
  assert.ok(!JSON.stringify(result).includes('secret'));
});

test('Claude reads structured usage without adding a user turn, and supports partial event fallback', async () => {
  const response = { rate_limits_available: true, rate_limits: { seven_day: { utilization: 23, resets_at: new Date(resetsAt).toISOString() },
    five_hour: { utilization: null, resets_at: null }, seven_day_opus: { utilization: 91, resets_at: null } } };
  const adapter = claudeUsageAdapter(async request => {
    assert.deepEqual(request, { subtype: 'get_usage', skip_behaviors: true, detached: true }); return response;
  });
  assert.equal((await adapter.read()).limits[1].remainingPercent, 77);
  assert.equal(claudeUsage(response).limits[0].remainingPercent, null);
  assert.equal(claudeUsage(response).limits[2].headerEligible, false);
  assert.equal(claudeUsage({ rate_limits_available: false }).usageState, 'unsupported');
  const fallback = claudeUsageAdapter(async () => { throw new Error('Unsupported control'); });
  fallback.receive({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: 0.25, resetsAt: resetsAt / 1000 } } } });
  assert.equal((await fallback.read()).limits[0].remainingPercent, 75);
});

test('Vibe reports monthly budget without inventing weekly usage; Pi explicitly has no quota API', () => {
  const result = vibeUsage({ account: { budget: { usagePercentage: 120, resetAt: new Date(resetsAt).toISOString(), paygEnabled: true } } });
  assert.equal(result.limits[0].period, 'monthly');
  assert.equal(result.limits[0].remainingPercent, 0);
  assert.equal(result.limits[0].resetsAt, resetsAt);
  assert.equal(piUsage().usageState, 'unsupported');
});

test('OMP scopes its native query to the selected provider and excludes ambiguous accounts from the header', async () => {
  let provider;
  const report = { provider: 'example', metadata: { email: 'private@example.test' }, limits: [{ id: 'week', label: 'Weekly',
    window: { durationMs: WEEK_MS, resetsAt }, amount: { usedFraction: 0.2 }, scope: {} }] };
  const context = { model: { provider: 'example', id: 'model' }, modelRegistry: {
    authStorage: { usage: { reports: async options => { provider = options.provider; return [report, report]; } } }, getProviderBaseUrl: () => undefined } };
  const result = await ompUsage(context);
  assert.equal(provider, 'example');
  assert.equal(result.limits[0].remainingPercent, 80);
  assert.equal(result.limits[0].period, 'weekly');
  assert.ok(result.limits.every(row => !row.headerEligible));
  assert.ok(!JSON.stringify(result).includes('private@example'));
});

test('Antigravity decodes the native command envelope with all groups and never infers percentages from counts', () => {
  const result = agyUsage({ status: 'SUCCESS', num_turns: 0, command: { data: { groups: [{ name: 'Models', buckets: [
    { id: 'gemini-weekly', name: 'Weekly limit', remaining_fraction: 0.42, reset_time: new Date(resetsAt).toISOString() },
    { id: 'gemini-5h', name: 'Five hour limit', remaining_amount: 12, reset_time: null }
  ] }] } } });
  assert.equal(result.limits[0].period, 'weekly');
  assert.equal(result.limits[0].remainingPercent, 42);
  assert.equal(result.limits[1].remainingPercent, null);
  assert.equal(result.limits[1].remaining, 12);
  assert.equal(agyUsage({ status: 'ERROR', response: 'private error' }).usageState, 'unavailable');
});

test('OpenCode obtains limits through the TUI client for its location and scopes header to Go', async () => {
  let adapter;
  const result = { go: { weekly: { percent: 40, resetsAt }, rolling: { percent: 10, resetsAt } }, budgets: [] };
  const location = { directory: '/project' };
  await installUsage({ location, ui: { router: { current: () => ({ sessionID: 'root' }) } },
    data: { session: { get: () => ({ model: { providerID: 'opencode-go' } }) } },
    client: { experimental: { usage: { limits: async input => { assert.equal(input.location, location); return result; } } } }
  }, async value => { adapter = value; });
  assert.equal((await adapter.usage()).limits[0].remainingPercent, 60);
  assert.equal((await adapter.usage()).limits[0].headerEligible, true);
  assert.equal(openCodeUsage(result, { providerID: 'other' }).limits[0].headerEligible, false);
  assert.equal(openCodeUsage(null).usageState, 'unsupported');
});

test('quota reads bypass catalog, busy check and model mutations; bounded results and errors cannot leak secrets', async () => {
  const forbidden = () => { throw new Error('Should never run'); };
  const dispatch = modelController({ list: forbidden, set: forbidden, busy: forbidden,
    usage: () => ({ usageState: 'ready', token: 'secret', limits: [{ ...usageLimit({ id: 'week', label: 'Weekly', usedPercent: 1 }), token: 'secret' }] }) });
  const result = await dispatch({ action: 'usage' });
  assert.equal(result.limits[0].remainingPercent, 99);
  assert.ok(!JSON.stringify(result).includes('secret'));
  await assert.rejects(dispatch({ action: 'usage', provider: 'foreign' }));
  const failed = usageController({ usage: () => { throw new Error('secret'); } });
  assert.equal((await failed()).usageState, 'unavailable');
  const timeout = usageController({ usage: () => new Promise(() => {}) }, { timeoutMs: 5 });
  assert.equal((await timeout()).usageState, 'unavailable');
});

test('usage shares pending reads, caches per current model, and drops replies for another model', async () => {
  let model = 'one', resolve, count = 0, clock = 0;
  const read = usageController({ current: () => model, usage: () => { count++; return new Promise(r => { resolve = r; }); } }, { now: () => clock });
  const first = read(), duplicate = read();
  await new Promise(r => setImmediate(r));
  resolve({ usageState: 'unsupported', limits: [] });
  await Promise.all([first, duplicate]); await read(); assert.equal(count, 1);
  clock = 60001;
  const stale = read(); await new Promise(r => setImmediate(r));
  model = 'two'; const changed = read(); await new Promise(r => setImmediate(r));
  resolve({ usageState: 'ready', limits: [usageLimit({ usedPercent: 20 })] });
  assert.equal((await stale).usageState, 'unavailable'); await changed;
});

test('usage channel remains private, supports a separate native TUI owner and rejects symlinks', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-usage-')), id = randomUUID();
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const file = modelSocketPath(home, id).replace(/\.sock$/u, '.usage.sock');
  const close = await serveModels(file, { usage: () => ({ usageState: 'unsupported', limits: [] }) });
  t.after(close);
  assert.equal((await requestNativeModels({ home, id, request: { action: 'usage' } })).usageState, 'unsupported');
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  const otherId = randomUUID(), alias = modelSocketPath(home, otherId).replace(/\.sock$/u, '.usage.sock');
  await fs.symlink(file, alias);
  await assert.rejects(requestNativeModels({ home, id: otherId, request: { action: 'usage' } }), /Invalid usage channel/);
});
