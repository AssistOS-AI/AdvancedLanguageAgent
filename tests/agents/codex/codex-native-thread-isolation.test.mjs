import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodexObserver } from '../../../src/coding-agents/agents/codex/native-stream.mjs';
import { codexModels } from '../../../src/coding-agents/agents/codex/models.mjs';

function fixture() {
  const events = [], observe = createCodexObserver(event => events.push(event));
  const models = codexModels(async () => { throw new Error('Unexpected discovery'); });
  const client = record => { observe.client(record); return models.client(record); };
  const receive = record => { observe(record); models.receive(record); };
  const open = (id, params = {}, thread = {}, method = 'thread/start') => {
    client({ id, method, params });
    receive({ id, result: { thread: { id, ...thread }, model: `${id}-model`, reasoningEffort: 'low' } });
  };
  const event = (threadId, turnId, method, params = {}) => receive({ method, params: { threadId, turnId, ...params } });
  const start = (thread, turn, text) => {
    const request = client({ method: 'turn/start', params: { threadId: thread, model: `${thread}-model` } });
    event(thread, turn, 'turn/started', { turn: { id: turn } });
    event(thread, turn, 'item/started', { item: { type: 'userMessage', content: [{ type: 'text', text }] } });
    return request;
  };
  const finish = (thread, turn) => {
    event(thread, turn, 'item/agentMessage/delta', { itemId: 'message', delta: 'Hello' });
    event(thread, turn, 'item/completed', { item: { id: 'message', type: 'agentMessage', text: 'Hello' } });
    event(thread, turn, 'turn/completed', { turn: { id: turn, status: 'completed' } });
  };
  return { events, models, open, start, finish };
}

const helpers = [
  ['ephemeral request', { ephemeral: true }, {}],
  ['ephemeral response', {}, { ephemeral: true }],
  ['feature request', { threadSource: { feature: 'thread_title' } }, {}],
  ['feature response', {}, { source: { feature: 'system' } }],
  ['child response', {}, { parentThreadId: 'root' }],
  ['subagent response', {}, { source: { subAgent: { thread_spawn: {} } } }],
];

for (const [label, params, thread] of helpers) test(`Codex excludes ${label} before and during the visible conversation`, async () => {
  const f = fixture();
  f.open('early-helper', params, thread);
  assert.equal(f.models.ready(), false);
  f.start('early-helper', 'hidden-1', 'internal prompt');
  f.finish('early-helper', 'hidden-1');
  assert.deepEqual(f.events, []);
  f.open('root');
  await f.models.set('selected', 'high');
  assert.equal(f.start('root', 'turn-1', 'hi').params.model, 'selected');
  f.open('helper', params, thread);
  assert.equal(f.start('helper', 'hidden-2', 'internal prompt').params.model, 'helper-model');
  f.finish('helper', 'hidden-2');
  assert.equal(f.models.busy(), true, 'helper completion cannot stop the visible turn');
  assert.equal(await f.models.current(), 'selected');
  assert.equal(f.models.effort(), 'high');
  f.finish('root', 'turn-1');
  assert.equal(f.models.busy(), false);
  assert.equal(f.start('root', 'turn-2', 'ce faci').params.model, 'selected');
  f.finish('root', 'turn-2');
  assert.deepEqual(f.events.filter(event => event.type === 'prompt').map(event => event.text), ['hi', 'ce faci']);
  assert.equal(f.events.filter(event => event.type === 'answer').length, 2);
  assert.ok(f.events.every(event => event.sessionId === 'root'));
  f.open('resumed', {}, {}, 'thread/resume');
  f.start('resumed', 'turn-3', 'resumed prompt');
  f.finish('resumed', 'turn-3');
  assert.equal(f.events.at(-1).sessionId, 'resumed');
});
