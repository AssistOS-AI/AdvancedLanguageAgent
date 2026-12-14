import { openCodeContext } from './agents/opencode/fixtures/opencode-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { modelController, serveModels, modelSocketPath, requestNativeModels } from '../src/coding-agents/native-models.mjs';
import { codexModels } from '../src/coding-agents/agents/codex/models.mjs';
import { vibeModels } from '../src/coding-agents/agents/vibe/models.mjs';
import { openCodeModels } from '../src/coding-agents/agents/opencode/models.mjs';
import { installModels as piModels } from '../src/coding-agents/agents/pi/models.mjs';
import { installModels as ompModels } from '../src/coding-agents/agents/omp/models.mjs';

const rows = Array.from({ length: 65 }, (_, i) => ({ id: `vendor/model-${i}`, label: `Model ${i}`, secret: 'never expose' }));
const list = (query = '', offset = 0) => ({ action: 'list', query, offset });
test('native catalog pages and searches all models, caches reads, and rejects unsafe or unavailable selections', async () => {
  let calls = 0, selected, busy = false;
  const dispatch = modelController({ list: async () => { calls++; return rows; }, set: async id => { selected = id; }, busy: () => busy });
  const first = await dispatch(list());
  assert.equal(first.models.length, 24); assert.equal(first.nextOffset, 24);
  assert.equal(first.models[0].secret, undefined);
  assert.equal((await dispatch(list('', 48))).models.length, 17);
  assert.equal((await dispatch(list('model-64'))).models[0].id, rows[64].id);
  assert.equal(calls, 1);
  for (const input of [{ action: 'set', model: 'unknown' }, { action: 'set', model: '\x1bmodel' },
    { ...list(), offset: -1 }, { ...list(), path: '/private' }]) await assert.rejects(dispatch(input));
  busy = true;
  await assert.rejects(dispatch({ action: 'set', model: rows[0].id }), /current turn/);
  assert.equal(selected, undefined);
  busy = false;
  assert.equal((await dispatch({ action: 'set', model: rows[0].id })).model, rows[0].id);
});

test('one model mutation at a time and native errors never report success', async () => {
  let release;
  const dispatch = modelController({ list: () => rows, busy: async () => false,
    set: () => new Promise((_, reject) => { release = () => reject(new Error('Native rejection')); }) });
  await dispatch(list());
  const first = dispatch({ action: 'set', model: rows[0].id });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(dispatch({ action: 'set', model: rows[1].id }), /in progress/);
  const rejected = assert.rejects(first, /Native rejection/); release(); await rejected;
});

test('private model socket binds one launch, bounds requests and rejects linked directories', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-model-test-')), id = randomUUID();
  const home = process.platform === 'linux' ? path.join(root, 'long-robot-name-'.repeat(7)) : root;
  await fs.mkdir(home, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const close = await serveModels(modelSocketPath(home, id), { list: () => rows, set: async () => {} });
  t.after(close);
  assert.equal((await fs.stat(modelSocketPath(home, id))).mode & 0o777, 0o600);
  assert.equal((await requestNativeModels({ home, id, request: list() })).models.length, 24);
  await assert.rejects(requestNativeModels({ home, id: randomUUID(), request: list() }));
  await assert.rejects(requestNativeModels({ home, id, request: { ...list(), query: 'x'.repeat(129) } }));
  const other = path.join(home, 'other'); await fs.mkdir(other);
  await fs.symlink(path.join(home, '.ala-observations'), path.join(other, '.ala-observations'));
  await assert.rejects(requestNativeModels({ home: other, id, request: list() }), /Invalid model channel/);
});

for (const [agent, install] of [['pi', piModels], ['omp', ompModels]]) test(`${agent} extension selects an authenticated native model without a prompt`, async () => {
  const listeners = new Map(), model = { provider: 'vendor', id: 'one', name: 'One' };
  let adapter, selected, busy = false;
  const api = { on: (name, handler) => listeners.set(name, handler), setModel: async value => { selected = value; return true; } };
  install(api, async value => { adapter = value; return () => {}; });
  const ctx = { hasUI: true, agent: { kind: 'main' }, modelRegistry: { getAvailable: () => [model] }, model, isIdle: () => !busy };
  await listeners.get('session_start')({}, ctx);
  const dispatch = modelController(adapter);
  assert.equal((await dispatch(list())).current, 'vendor/one');
  const selection = await dispatch({ action: 'set', model: 'vendor/one' }); assert.equal(selected, model);
  assert.equal(selection.persistence, agent === 'pi' ? 'agent-default' : undefined);
  busy = true; await assert.rejects(dispatch({ action: 'set', model: 'vendor/one' }));
});

test('Codex applies a selected catalog model to the same root next turn and never modifies a child turn', async () => {
  const adapter = codexModels(async method => { assert.equal(method, 'model/list'); return { data: [{ id: 'one' }, { id: 'two' }], nextCursor: null }; });
  const dispatch = modelController(adapter);
  assert.deepEqual(await dispatch({ action: 'status' }), { current: null, modelState: 'loading' });
  adapter.client({ id: 1, method: 'thread/start' }); adapter.receive({ id: 1, result: { thread: { id: 'root' }, model: 'one' } });
  assert.deepEqual(await dispatch({ action: 'set', model: 'two' }), { model: 'two', pending: true });
  assert.equal(adapter.client({ method: 'turn/start', params: { threadId: 'child', model: 'one' } }).params.model, 'one');
  assert.deepEqual(adapter.client({ method: 'turn/start', params: { threadId: 'root', model: 'one', effort: 'high' } }).params,
    { threadId: 'root', model: 'two', effort: null });
  await assert.rejects(dispatch({ action: 'set', model: 'one' }), /current turn/);
});

test('Vibe selects only the current session, excludes locked models and preserves the global default', async () => {
  const calls = [];
  const adapter = vibeModels(async (method, params) => { calls.push({ method, params }); return method === 'config/read'
    ? { config: { activeModel: { alias: 'one' }, models: [{ alias: 'one' }, { alias: 'locked', requires: { kind: 'higher_plan' } }] } } : {}; });
  adapter.receive({ result: { state: { session: { id: 'root' } } } });
  const dispatch = modelController(adapter);
  assert.equal((await dispatch(list())).models.length, 1);
  await dispatch({ action: 'set', model: 'one' });
  assert.deepEqual(calls.at(-1), { method: 'config/model/write', params: { sessionId: 'root', modelAlias: 'one', sessionOnly: true } });
  adapter.client({ id: 8, method: 'turn/start', params: { sessionId: 'root' } });
  await assert.rejects(dispatch({ action: 'set', model: 'one' }), /current turn/);
  adapter.receive({ id: 8, error: { message: 'Refused' } });
  await dispatch({ action: 'set', model: 'one' });
});

test('OpenCode uses the TUI model before the first prompt and selects only its root conversation', async () => {
  const { ctx, calls, sessions } = openCodeContext();
  const adapter = openCodeModels(ctx, []), dispatch = modelController(adapter);
  assert.equal((await dispatch({ action: 'status' })).current, 'vendor/one');
  assert.equal(calls.length, 0, 'model discovery never creates a conversation');
  await dispatch({ action: 'set', model: 'vendor/one' });
  assert.deepEqual(calls.at(-1), ['switchModel', { sessionID: 'root', model: { providerID: 'vendor', id: 'one' } }]);
  sessions.set('child', { id: 'child', parentID: 'root' });
  ctx.ui.router.navigate({ type: 'session', sessionID: 'child' });
  await dispatch({ action: 'set', model: 'vendor/one' });
  assert.equal(calls.at(-1)[1].sessionID, 'root', 'a child view does not retarget the launch');
  const child = openCodeModels(ctx, ['--session', 'child']);
  await assert.rejects(child.set('vendor/one'), /main session/);
});
