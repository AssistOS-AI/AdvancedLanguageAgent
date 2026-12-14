import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_NAMES } from '../src/coding-agents/registry.mjs';
import { readNativeModelState } from '../src/coding-agents/native-model-state.mjs';
import { modelController } from '../src/coding-agents/native-models.mjs';
import { installModels } from '../src/coding-agents/agents/omp/models.mjs';
import { vibeModels } from '../src/coding-agents/agents/vibe/models.mjs';

test('a live unauthenticated adapter reports sign-in required and recovers after login', async () => {
  let ready = false, reads = 0;
  const dispatch = modelController({ ready: () => ready, authenticationRequired: () => !ready,
    current: () => { reads++; return 'native-model'; }, list: () => { reads++; return []; } });
  assert.deepEqual(await dispatch({ action: 'status' }), { current: null, modelState: 'authentication-required' });
  await assert.rejects(dispatch({ action: 'list', query: '', offset: 0 }), /Sign in required/);
  await assert.rejects(dispatch({ action: 'set', model: 'native-model' }), /Sign in required/);
  assert.equal(reads, 0);
  ready = true;
  assert.deepEqual(await dispatch({ action: 'status' }), { current: 'native-model', modelState: 'ready' });
});

test('Vibe reports loading before native session initialization and reads its reported model without catalog discovery', async () => {
  let requests = 0;
  const adapter = vibeModels(async () => {
    requests++;
    throw new Error('initialize must be the first request');
  });
  const dispatch = modelController(adapter);
  for (let attempt = 0; attempt < 3; attempt++) {
    assert.deepEqual(await dispatch({ action: 'status' }), { current: null, modelState: 'loading' });
  }
  assert.equal(requests, 0);
  await assert.rejects(dispatch({ action: 'list', query: '', offset: 0 }), /initializing/);
  assert.equal(requests, 0);
  adapter.receive({ result: { state: { session: { id: 'root', model: 'native-default' } } } });
  assert.deepEqual(await dispatch({ action: 'status' }), { current: 'native-default', modelState: 'ready' });
  assert.equal(requests, 0);
  adapter.receive({ params: { state: { session: { id: 'child', parentSessionId: 'root', model: 'child-model' } } } });
  assert.equal((await dispatch({ action: 'status' })).current, 'native-default');
});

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
  for (const code of ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT']) {
    assert.equal((await readNativeModelState(input, { login, request: async () => { throw Object.assign(new Error('private transport'), { code }); } })).modelState, 'loading');
  }
  assert.deepEqual(await readNativeModelState(input, { login: async () => { throw new Error('private credential'); } }),
    { ok: true, current: null, modelState: 'unavailable' });
});

test('a known model is available even when native catalog discovery fails', async () => {
  let catalogReads = 0;
  const dispatch = modelController({ current: () => 'actual-model', list: async () => {
    catalogReads++; throw new Error('Catalog unavailable');
  } });
  assert.deepEqual(await dispatch({ action: 'status' }), { current: 'actual-model', modelState: 'ready' });
  assert.equal(catalogReads, 0);
  await assert.rejects(dispatch({ action: 'list', query: '', offset: 0 }), /Catalog unavailable/);
});

test('discovery may initialize the default model; transient failures remain loading', async () => {
  let current = null, attempt = 0;
  const dispatch = modelController({ current: () => current, list: async () => {
    if (++attempt === 1) throw Object.assign(new Error('Still starting'), { code: 'ETIMEDOUT' });
    current = 'discovered-default'; return [{ id: current }];
  } });
  assert.equal((await dispatch({ action: 'status' })).modelState, 'loading');
  assert.deepEqual(await dispatch({ action: 'status' }), { current: 'discovered-default', modelState: 'ready' });
  assert.deepEqual(await modelController({ list: () => [] })({ action: 'status' }), { current: null, modelState: 'unavailable' });
});

test('OMP reads the live model facade after startup, rather than the original context snapshot', async () => {
  const listeners = new Map(); let adapter, live = { provider: 'vendor', id: 'initial' };
  installModels({ on: (name, fn) => listeners.set(name, fn) }, async value => { adapter = value; return () => {}; });
  await listeners.get('session_start')({}, { hasUI: true, agent: { kind: 'main' }, model: live,
    models: { current: () => live }, modelRegistry: { getAvailable: () => [live] }, isIdle: () => true });
  live = { provider: 'vendor', id: 'native-default' };
  assert.equal(adapter.current(), 'vendor/native-default');
});
