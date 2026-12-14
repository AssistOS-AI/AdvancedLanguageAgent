import test from 'node:test';
import assert from 'node:assert/strict';
import { validControlRequest, controlSession } from '../src/coding-agents/native-controls.mjs';
import { codexModels } from '../src/coding-agents/agents/codex/models.mjs';
import { nativeChatCapabilities } from '../src/coding-agents/native-observation.mjs';
import { AGENT_NAMES } from '../src/coding-agents/registry.mjs';

test('all agents declare protocol controls or terminal fallback explicitly through capabilities', async () => {
  for (const agent of AGENT_NAMES) {
    assert.equal((await nativeChatCapabilities(agent)).sessionControl, ['codex', 'opencode', 'kiro', 'devin'].includes(agent) ? 'protocol' : 'terminal');
  }
  assert.deepEqual(await controlSession({}, { action: 'interrupt' }), { supported: false });
});

test('session control validates bounded plain prompts and accepts no raw operation or identity overrides', () => {
  assert.equal(validControlRequest({ action: 'send', text: 'one\ntwo\tthree' }), true);
  assert.equal(validControlRequest({ action: 'interrupt' }), true);
  for (const input of [{ action: 'send', text: '/login' }, { action: 'send', text: '\x1b' },
    { action: 'send', text: 'x'.repeat(12001) }, { action: 'send', text: 'é'.repeat(6001) },
    { action: 'send', text: 'hello', threadId: 'other' }, { action: 'interrupt', signal: 'SIGKILL' },
    { action: 'turn/start' }]) assert.equal(validControlRequest(input), false);
});

test('Codex stop waits for a racing send and confirms only the matching native completion', async () => {
  const calls = [];
  let acceptSend, stopped = false;
  const adapter = codexModels((method, params) => {
    calls.push({ method, params });
    if (method === 'turn/start') return new Promise(resolve => { acceptSend = resolve; });
    return Promise.resolve({});
  });
  assert.deepEqual(await adapter.control({ action: 'send', text: 'first' }), { supported: false });
  adapter.client({ id: 1, method: 'thread/resume' });
  adapter.receive({ id: 1, result: { thread: { id: 'root' }, model: 'selected', reasoningEffort: 'high' } });
  const sending = adapter.control({ action: 'send', text: 'files' });
  const stopping = adapter.control({ action: 'interrupt' }).then(result => { stopped = true; return result; });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.model, 'selected');
  assert.equal(calls[0].params.effort, 'high');
  acceptSend({ turn: { id: 'active' } });
  await sending;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls[1], { method: 'turn/interrupt', params: { threadId: 'root', turnId: 'active' } });
  assert.equal(stopped, false, 'RPC acknowledgement does not prove cancellation');
  adapter.receive({ method: 'turn/completed', params: { threadId: 'helper', turn: { id: 'active', status: 'interrupted' } } });
  adapter.receive({ method: 'turn/completed', params: { threadId: 'root', turn: { id: 'old', status: 'interrupted' } } });
  assert.equal(adapter.busy(), true);
  adapter.receive({ method: 'turn/completed', params: { threadId: 'root', turn: { id: 'active', status: 'interrupted' } } });
  assert.equal((await stopping).stoppedConfirmed, true);
  assert.equal(adapter.busy(), false);
  assert.equal((await adapter.control({ action: 'interrupt' })).stoppedConfirmed, true);
  assert.equal(calls.length, 2, 'idle cancellation needs no inference or process signal');
});
