import test from 'node:test';
import assert from 'node:assert/strict';
import { codexModels } from '../../../src/coding-agents/agents/codex/models.mjs';
import { modelController } from '../../../src/coding-agents/native-models.mjs';

const list = { action: 'list', query: '', offset: 0 };
const catalog = { data: [
  { model: 'first', isDefault: false },
  { model: 'native-default', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] },
], nextCursor: null };

test('Codex model controls wait for the handshake, then work before the first thread exists', async () => {
  const calls = [];
  const adapter = codexModels(async (method, params) => {
    calls.push({ method, params });
    if (method === 'config/read') return { config: { model: 'configured', model_reasoning_effort: 'high' } };
    assert.equal(method, 'model/list'); return catalog;
  }, [], '/workspace/project');
  const dispatch = modelController(adapter);
  assert.deepEqual(await dispatch({ action: 'status' }), { current: null, modelState: 'loading' });
  await assert.rejects(dispatch(list), /initializing/);
  assert.equal(calls.length, 0);
  adapter.client({ method: 'initialized' });
  assert.deepEqual(await dispatch({ action: 'status' }), { current: 'configured', modelState: 'ready', effort: 'high' });
  assert.deepEqual(calls[0], { method: 'config/read', params: { cwd: '/workspace/project', includeLayers: false } });
  assert.equal((await dispatch(list)).models.length, 2);
  assert.ok(calls.every(call => ['config/read', 'model/list'].includes(call.method)), 'discovery never creates a thread or sends a prompt');
});

test('Codex uses the explicit catalog default and never guesses the first model', async () => {
  for (const hasDefault of [true, false]) {
    const adapter = codexModels(async method => method === 'config/read' ? { config: { model: null } }
      : { ...catalog, data: catalog.data.map(row => ({ ...row, isDefault: hasDefault && row.isDefault })) });
    adapter.client({ method: 'initialized' });
    assert.deepEqual(await modelController(adapter)({ action: 'status' }), hasDefault
      ? { current: 'native-default', modelState: 'ready' } : { current: null, modelState: 'agent-default' });
  }
});

test('Codex preserves a model and effort selected before the first prompt on the root turn only', async () => {
  const adapter = codexModels(async () => catalog);
  adapter.client({ method: 'initialized' });
  const dispatch = modelController(adapter);
  assert.deepEqual(await dispatch({ action: 'set', model: 'native-default', effort: 'high' }),
    { model: 'native-default', effort: 'high', pending: true });
  adapter.client({ id: 2, method: 'thread/start' });
  adapter.receive({ id: 2, result: { thread: { id: 'root' }, model: 'first', reasoningEffort: 'low' } });
  assert.deepEqual(await dispatch({ action: 'status' }), { current: 'native-default', modelState: 'ready', effort: 'high' });
  assert.deepEqual(adapter.client({ method: 'turn/start', params: { threadId: 'root', model: 'first', effort: 'low' } }).params,
    { threadId: 'root', model: 'native-default', effort: 'high' });
  assert.equal(adapter.client({ method: 'turn/start', params: { threadId: 'child', model: 'first' } }).params.model, 'first');
});

test('Codex launch model overrides effective config until the native root reports its model', async () => {
  for (const args of [['--model', 'explicit'], ['-m', 'explicit'], ['--model=explicit']]) {
    const adapter = codexModels(async () => ({ config: { model: 'configured' } }), args);
    adapter.client({ method: 'initialized' });
    assert.equal((await modelController(adapter)({ action: 'status' })).current, 'explicit');
    adapter.client({ id: 3, method: 'thread/resume' });
    adapter.receive({ id: 3, result: { thread: { id: 'root' }, model: 'resumed', reasoningEffort: 'medium' } });
    assert.equal((await modelController(adapter)({ action: 'status' })).current, 'resumed');
  }
});

test('a late Codex configuration read cannot overwrite a resumed thread model', async () => {
  let resolve;
  const adapter = codexModels(() => new Promise(done => { resolve = done; }));
  adapter.client({ method: 'initialized' });
  const reading = modelController(adapter)({ action: 'status' });
  await new Promise(done => setImmediate(done));
  adapter.client({ id: 4, method: 'thread/resume' });
  adapter.receive({ id: 4, result: { thread: { id: 'root' }, model: 'resumed', reasoningEffort: 'high' } });
  resolve({ config: { model: 'configured', model_reasoning_effort: 'low' } });
  assert.deepEqual(await reading, { current: 'resumed', modelState: 'ready', effort: 'high' });
});
