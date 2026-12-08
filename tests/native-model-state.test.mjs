import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_NAMES } from '../src/coding-agents/registry.mjs';
import { readNativeModelState } from '../src/coding-agents/native-model-state.mjs';
import { modelController } from '../src/coding-agents/native-models.mjs';
import { installModels } from '../src/coding-agents/agents/omp/models.mjs';

for (const agent of AGENT_NAMES) test(`${agent} model state reads native defaults without choosing or prompting`, async () => {
  let selected = 0;
  const dispatch = modelController({ list: () => [{ id: 'first' }, { id: 'actual' }], current: () => 'actual', set: () => { selected++; } });
  const input = { home: '/tmp/robot', id: 'a'.repeat(36), agent, env: {} };
  const dependencies = { login: async () => ({ loggedIn: true }), request: async ({ request }) => ({ ok: true, ...await dispatch(request) }) };
  assert.deepEqual(await readNativeModelState(input, dependencies), { ok: true, current: 'actual', modelState: 'ready' });
  const unknown = modelController({ list: () => [{ id: 'first' }], set: () => { selected++; } });
  assert.deepEqual(await unknown({ action: 'status' }), { current: null, modelState: 'agent-default' });
  assert.equal(selected, 0);
  const noLogin = await readNativeModelState(input, { ...dependencies, login: async () => ({ loggedIn: false }) });
  assert.equal(noLogin.modelState, agent === 'opencode' ? 'ready' : 'authentication-required');
});

test('model state distinguishes startup, read failure and missing login without exposing credentials', async () => {
  const input = { home: '/tmp/robot', id: 'a'.repeat(36), agent: 'omp', env: {} };
  const login = async () => ({ loggedIn: true });
  assert.equal((await readNativeModelState(input, { login, request: async () => { throw Object.assign(new Error('private path'), { code: 'ENOENT' }); } })).modelState, 'loading');
  assert.deepEqual(await readNativeModelState(input, { login: async () => { throw new Error('private credential'); } }),
    { ok: true, current: null, modelState: 'unavailable' });
});

test('OMP reads the live model facade after startup, rather than the original context snapshot', async () => {
  const listeners = new Map(); let adapter, live = { provider: 'vendor', id: 'initial' };
  installModels({ on: (name, fn) => listeners.set(name, fn) }, async value => { adapter = value; return () => {}; });
  await listeners.get('session_start')({}, { hasUI: true, agent: { kind: 'main' }, model: live,
    models: { current: () => live }, modelRegistry: { getAvailable: () => [live] }, isIdle: () => true });
  live = { provider: 'vendor', id: 'native-default' };
  assert.equal(adapter.current(), 'vendor/native-default');
});
