import test from 'node:test';
import assert from 'node:assert/strict';
import { listOpenCodeV2Models, waitForOpenCodePlugins } from '../../../src/coding-agents/agents/opencode/runner.mjs';

const MODEL = { providerID: 'soul-gateway', id: 'free', name: 'Free', variants: [{ id: 'high' }] };

// A served instance whose plugin inventory stays empty for the first `coldReads` reads, as a cold OpenCode V2 Location
// does until its first plugin activation finishes; the model list grows with the inventory.
function coldServer({ coldReads = 0, plugins = [{ id: 'opencode.builtin', state: { status: 'active' } }],
  inventory = (loaded) => ({ data: loaded ? plugins : [] }) } = {}) {
  const calls = [];
  const controller = new AbortController();
  let reads = 0;
  return {
    calls, controller, signal: controller.signal,
    async request(path) {
      calls.push(path);
      if (path === '/api/plugin') return inventory(++reads > coldReads);
      if (path === '/api/model') return { data: reads > coldReads ? [MODEL] : [] };
      throw new Error(`unexpected route ${path}`);
    }
  };
}

test('V2 model listing waits for the first plugin activation before reading the catalog', async () => {
  const server = coldServer({ coldReads: 3 });
  const models = await listOpenCodeV2Models(server, { intervalMs: 1 });
  assert.deepEqual(models, [{ id: 'soul-gateway/free', label: 'Free', efforts: ['high'] }]);
  assert.deepEqual(server.calls, ['/api/plugin', '/api/plugin', '/api/plugin', '/api/plugin', '/api/model']);
});

test('V2 model listing reads the catalog at once when plugins are already loaded', async () => {
  const server = coldServer();
  assert.equal((await listOpenCodeV2Models(server)).length, 1);
  assert.deepEqual(server.calls, ['/api/plugin', '/api/model']);
});

test('V2 model listing refuses the catalog when a loaded plugin failed', async () => {
  const server = coldServer({ coldReads: 1, plugins: [{ id: 'opencode.builtin', state: { status: 'active' } },
    { id: 'robowork.soul-gateway', state: { status: 'failed', message: 'boom' } }] });
  await assert.rejects(listOpenCodeV2Models(server, { intervalMs: 1 }), /plugin initialization failed/);
  assert.equal(server.calls.includes('/api/model'), false);
});

test('V2 model listing fails instead of returning an empty catalog when plugins never load', async () => {
  const server = coldServer({ coldReads: Infinity });
  await assert.rejects(listOpenCodeV2Models(server, { timeoutMs: 30, intervalMs: 5 }), /did not finish loading/);
  assert.equal(server.calls.includes('/api/model'), false);
});

test('V2 plugin wait rejects an inventory without a data array', async () => {
  const server = coldServer({ inventory: () => ({}) });
  await assert.rejects(waitForOpenCodePlugins(server), /Invalid OpenCode V2 plugin inventory/);
});

test('V2 plugin wait stops with the server failure when the server exits while plugins load', async () => {
  const server = coldServer({ coldReads: Infinity });
  const waiting = waitForOpenCodePlugins(server, { timeoutMs: 60_000, intervalMs: 20 });
  setTimeout(() => server.controller.abort(new Error('OpenCode server exited unexpectedly (1).')), 30);
  const started = Date.now();
  await assert.rejects(waiting, { name: 'Error', message: 'OpenCode server exited unexpectedly (1).' });
  assert.ok(Date.now() - started < 5_000);
});

test('V2 plugin wait reports a caller cancellation as an interruption', async () => {
  const server = coldServer({ coldReads: Infinity });
  const waiting = waitForOpenCodePlugins(server, { timeoutMs: 60_000, intervalMs: 20 });
  setTimeout(() => server.controller.abort(), 30);
  await assert.rejects(waiting, { name: 'AbortError' });
});
