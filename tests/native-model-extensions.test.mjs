import { openCodeContext } from './agents/opencode/fixtures/opencode-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { prepareNativeObservation } from '../src/coding-agents/native-observation.mjs';
import { requestNativeModels, requestNativeControl } from '../src/coding-agents/native-models.mjs';

for (const agent of ['pi', 'omp', 'opencode']) test(`${agent} generated extension exposes model controls from its private launch modules`, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-model-ext-')), id = randomUUID();
  const prepared = await prepareNativeObservation({ agent, home, targetHome: home, id });
  let close = () => {};
  t.after(async () => {
    await close(); await prepared.cleanup();
    await fs.rm(`/tmp/ala-observation-${id}`, { recursive: true, force: true });
    await fs.rm(home, { recursive: true, force: true });
  });
  for (const mount of prepared.fileMounts) {
    await fs.mkdir(path.dirname(mount.target), { recursive: true }); await fs.copyFile(mount.source, mount.target);
  }
  let selected;
  if (agent === 'opencode') {
    const plugin = await import(pathToFileURL(`/tmp/ala-observation-${id}/plugin/index.js`));
    const ctx = { location: { directory: process.cwd() },
      model: { list: async () => ({ data: [{ id: 'one', providerID: 'vendor' }] }) },
      session: { hook: async () => ({ dispose: async () => {} }), get: async () => ({ id: 'root' }),
        active: async () => ({}), switchModel: async value => { selected = value; } },
      event: { async *subscribe({ signal }) { await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); } } };
    close = await plugin.default.setup(ctx);
    const usagePlugin = await import(pathToFileURL(`/tmp/ala-observation-${id}/plugin/tui.js`));
    const tui = openCodeContext({ resumed: true });
    tui.ctx.client.experimental = { usage: { limits: async () => ({ go: { weekly: { percent: 40, resetsAt: Date.now() + 86400000 } }, budgets: [] }) } };
    const closeUsage = await usagePlugin.default.setup(tui.ctx);
    const closeModels = close;
    close = async () => { closeUsage(); await closeModels(); };
    const control = request => requestNativeControl({ home, id, request });
    assert.equal((await control({ action: 'send', text: 'first prompt' })).submitted, true);
    assert.equal((await control({ action: 'interrupt' })).stoppedConfirmed, true);
  } else {
    const extension = await import(pathToFileURL(`/tmp/ala-observation-${id}/extension.mjs`));
    const listeners = new Map(), model = { provider: 'vendor', id: 'one' };
    extension.default({ on: (name, handler) => listeners.set(name, handler), setModel: async value => { selected = value; return true; } });
    await listeners.get('session_start')({}, { hasUI: true, agent: { kind: 'main' }, isIdle: () => true,
      modelRegistry: { getAvailable: () => [model] }, model });
    close = () => listeners.get('session_shutdown')();
  }
  const request = request => requestNativeModels({ home, id, request });
  assert.equal((await request({ action: 'list', query: '', offset: 0 })).models[0].id, 'vendor/one');
  assert.equal((await request({ action: 'usage' })).usageState, agent === 'opencode' ? 'ready' : 'unsupported');
  const result = await request({ action: 'set', model: 'vendor/one' });
  assert.equal(result.model, 'vendor/one');
  if (agent !== 'opencode') assert.equal(selected.id, 'one');
});
