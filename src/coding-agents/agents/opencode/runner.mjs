import { setTimeout as delay } from 'node:timers/promises';

import { executionError, requireSandbox, runProcess } from '../../process.mjs';
import { startOpenCodeServer } from './server.mjs';
import { executeOpenCodeTurn } from './turn.mjs';
import { executeOpenCodeV2Turn } from './v2-turn.mjs';
import { openCodeV2Models } from './v2-contract.mjs';

export async function runOpenCode(input) {
  requireSandbox(input.sandbox);
  const server = await startOpenCodeServer(input);
  try { return await (!server.version.startsWith('1.') ? executeOpenCodeV2Turn : executeOpenCodeTurn)(server, input); }
  finally { await server.stop(); }
}

export function parseOpenCodeModels(stdout) {
  const ansi = /\x1b\[[0-?]*[ -/]*[@-~]/gu;
  return stdout.replace(ansi, '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
}

export async function listOpenCodeModels({ binary, cwd, env, signal, sandbox, details = false }) {
  if (details) {
    const server = await startOpenCodeServer({ binary, workspace: cwd, env, signal, sandbox });
    try {
      if (server.version.startsWith('1.')) return openCodeModelDetails(await server.request('/provider'));
      return await listOpenCodeV2Models(server);
    }
    finally { await server.stop(); }
  }
  requireSandbox(sandbox);
  const result = await runProcess({ binary, args: ['models'], cwd, env, signal, sandbox });
  if (result.code !== 0) throw executionError('OpenCode model listing', result);
  return parseOpenCodeModels(result.stdout);
}

// OpenCode V2 answers with what is loaded now: a cold instance lists no plugins, so neither the models a plugin adds
// nor any other catalog entry, until its first plugin activation finishes, and the server never waits for it. One-shot
// clients wait on their side for a non-empty plugin inventory (upstream packages/cli/src/services/plugin-startup.ts).
// Every instance carries built-in plugins, so an inventory that stays empty means the activation did not finish.
export const OPENCODE_PLUGIN_WAIT_MS = 30_000;
const OPENCODE_PLUGIN_POLL_MS = 50;

export async function waitForOpenCodePlugins(server,
  { timeoutMs = OPENCODE_PLUGIN_WAIT_MS, intervalMs = OPENCODE_PLUGIN_POLL_MS } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const listed = await server.request('/api/plugin');
    if (!Array.isArray(listed?.data)) throw new Error('Invalid OpenCode V2 plugin inventory.');
    if (listed.data.length > 0) return listed.data;
    if (Date.now() + intervalMs > deadline) {
      throw new Error('OpenCode plugins did not finish loading; model catalog is unavailable.');
    }
    // An aborted sleep rejects with a generic AbortError; the lifetime's own reason says whether the caller
    // cancelled or the server failed.
    try { await delay(intervalMs, null, { signal: server.signal }); }
    catch (error) { throw server.signal?.aborted && server.signal.reason !== undefined ? server.signal.reason : error; }
  }
}

export async function listOpenCodeV2Models(server, options = {}) {
  const plugins = await waitForOpenCodePlugins(server, options);
  if (plugins.some(plugin => plugin.state?.status === 'failed')) {
    throw new Error('OpenCode plugin initialization failed; model catalog is unavailable.');
  }
  return openCodeV2Models(await server.request('/api/model'));
}

export function openCodeModelDetails(catalog) {
  return (catalog.all || []).filter((provider) => catalog.connected?.includes(provider.id))
    .flatMap((provider) => Object.values(provider.models || {}).map((model) => ({
      id: provider.id + '/' + model.id, label: model.name || model.id,
      efforts: Object.keys(model.variants || {})
    })));
}
