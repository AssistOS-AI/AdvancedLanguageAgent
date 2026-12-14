import { openCodeContext } from './agents/opencode/fixtures/opencode-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { modelController, validModelRequest } from '../src/coding-agents/native-models.mjs';
import { codexModels } from '../src/coding-agents/agents/codex/models.mjs';
import { vibeModels } from '../src/coding-agents/agents/vibe/models.mjs';
import { openCodeModels } from '../src/coding-agents/agents/opencode/models.mjs';
import { installModels as piModels } from '../src/coding-agents/agents/pi/models.mjs';
import { installModels as ompModels } from '../src/coding-agents/agents/omp/models.mjs';

const list = { action: 'list', query: '', offset: 0 };
test('model effort is advertised, bounded and validated before any native mutation', async () => {
  const calls = [];
  const dispatch = modelController({ list: () => [{ id: 'plain' }, { id: 'reasoning',
    efforts: ['low', 'high', 'high', 'bad value'], defaultEffort: 'low' }], set: (...args) => { calls.push(args); } });
  assert.deepEqual((await dispatch(list)).models[1].efforts, ['low', 'high']);
  for (const effort of ['', 'a b', {}, 'x'.repeat(33)]) assert.equal(validModelRequest({ action: 'set', model: 'reasoning', effort }), false);
  await assert.rejects(dispatch({ action: 'set', model: 'plain', effort: 'high' }), /supported/);
  await assert.rejects(dispatch({ action: 'set', model: 'reasoning', effort: 'max' }), /supported/);
  assert.equal(calls.length, 0);
  assert.equal((await dispatch({ action: 'set', model: 'reasoning', effort: 'high' })).effort, 'high');
  await dispatch({ action: 'set', model: 'reasoning', effort: null });
  assert.deepEqual(calls, [['reasoning', 'high'], ['reasoning', null]]);
});

test('Codex applies effort to the same root turn and preserves the override on subsequent turns', async () => {
  const adapter = codexModels(async () => ({ data: [{ id: 'model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] }));
  adapter.client({ id: 1, method: 'thread/start' });
  adapter.receive({ id: 1, result: { thread: { id: 'root' }, model: 'model' } });
  const dispatch = modelController(adapter);
  await dispatch({ action: 'set', model: 'model', effort: 'high' });
  for (let i = 0; i < 2; i++) {
    const record = adapter.client({ method: 'turn/start', params: { threadId: 'root', model: 'model', effort: 'low' } });
    assert.equal(record.params.effort, 'high');
  }
  assert.equal(adapter.client({ method: 'turn/start', params: { threadId: 'child', effort: 'low' } }).params.effort, 'low');
});

test('Vibe uses its native thinking levels and resets to the catalog default within the same session', async () => {
  const calls = [];
  const adapter = vibeModels(async (method, params) => {
    calls.push({ method, params });
    return method === 'config/read' ? { config: { models: [{ alias: 'model', thinking: 'low', thinkingLevels: ['low', 'high'] }] } } : {};
  });
  adapter.receive({ result: { state: { session: { id: 'root' } } } });
  const dispatch = modelController(adapter);
  assert.deepEqual((await dispatch(list)).models[0].efforts, ['low', 'high']);
  await dispatch({ action: 'set', model: 'model', effort: 'high' });
  assert.deepEqual(calls.at(-1), { method: 'config/model/write', params: {
    sessionId: 'root', modelAlias: 'model', sessionOnly: true, reasoningEffort: 'high' } });
  assert.equal((await dispatch({ action: 'status' })).effort, 'high');
  assert.equal((await dispatch({ action: 'set', model: 'model', effort: null })).effort, 'low');
});

test('Vibe can reset effort without a prior catalog listing and model-only selection reads no catalog', async () => {
  const calls = [];
  const adapter = vibeModels(async (method, params) => {
    calls.push({ method, params });
    return method === 'config/read' ? { config: { models: [{ alias: 'model', thinking: 'low' }] } } : {};
  });
  adapter.receive({ result: { state: { session: { id: 'root' } } } });
  const dispatch = modelController(adapter);
  await dispatch({ action: 'set', model: 'model' });
  assert.deepEqual(calls.map(row => row.method), ['config/model/write']);
  await dispatch({ action: 'set', model: 'model', effort: null });
  assert.deepEqual(calls.at(-1), { method: 'config/model/write', params: {
    sessionId: 'root', modelAlias: 'model', sessionOnly: true, reasoningEffort: 'low' } });
  assert.equal((await dispatch({ action: 'status' })).effort, 'low');
});

test('OpenCode applies the native variant, including a selection before the first prompt', async () => {
  const { ctx, sessions } = openCodeContext({ model: 'model', variant: 'high' });
  const dispatch = modelController(openCodeModels(ctx, []));
  assert.equal((await dispatch({ action: 'status' })).effort, 'high');
  await dispatch({ action: 'set', model: 'vendor/model', effort: 'high' });
  assert.deepEqual(sessions.get('root').model, { providerID: 'vendor', id: 'model', variant: 'high' });
  assert.equal((await dispatch({ action: 'status' })).effort, 'high');
  await dispatch({ action: 'set', model: 'vendor/model', effort: null });
  assert.equal(sessions.get('root').model.variant, undefined);
});

for (const [agent, install] of [['pi', piModels], ['omp', ompModels]]) test(`${agent} discovers reasoning levels and applies them through its extension`, async () => {
  let level = 'low', adapter;
  const handlers = new Map(), model = { provider: 'vendor', id: 'model', reasoning: true, thinking: { efforts: ['low', 'high'] } };
  install({ on: (name, fn) => handlers.set(name, fn), getThinkingLevel: () => level,
    setThinkingLevel: value => { level = value; }, setModel: async () => true }, async value => { adapter = value; });
  await handlers.get('session_start')({}, { hasUI: true, agent: { kind: 'main' }, model,
    modelRegistry: { getAvailable: () => [model] }, isIdle: () => true });
  const dispatch = modelController(adapter);
  assert.ok((await dispatch(list)).models[0].efforts.includes('high'));
  await dispatch({ action: 'set', model: 'vendor/model', effort: 'high' });
  assert.equal(level, 'high');
  assert.equal((await dispatch({ action: 'status' })).effort, 'high');
  await dispatch({ action: 'set', model: 'vendor/model', effort: null });
  assert.equal(level, 'low');
});
