import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_NAMES } from '../src/coding-agents/registry.mjs';
import { nativeChatCapabilities, matchNativeAnswer } from '../src/coding-agents/native-observation.mjs';
import { createCodexObserver } from '../src/coding-agents/agents/codex/native-stream.mjs';
import { createClaudeObserver } from '../src/coding-agents/agents/claude/native-stream.mjs';
import { createVibeObserver } from '../src/coding-agents/agents/vibe/stream.mjs';
import { createAgyObserver } from '../src/coding-agents/agents/agy/native-stream.mjs';
import { install } from '../src/coding-agents/agents/opencode/observation.mjs';

test('all ALA adapters declare streaming and own command/terminal capabilities', async () => {
  for (const agent of AGENT_NAMES) {
    const result = await nativeChatCapabilities(agent);
    assert.equal(result.responseMode, 'streaming', agent);
    assert.deepEqual(result.commands.map(command => command.name), ['model', 'login', 'status']);
    assert.equal(result.terminalMode, ['claude', 'agy', 'kiro', 'devin'].includes(agent) ? 'simplified' : 'native');
    assert.equal(result.simultaneousViews, !['claude', 'agy', 'kiro', 'devin'].includes(agent), agent);
  }
  await assert.rejects(nativeChatCapabilities('unknown'));
});

test('Codex mirrors live root text, excludes tools/children and reconciles the final message', () => {
  const events = [], receive = createCodexObserver(event => events.push(event));
  const push = (method, params) => receive({ method, params: { threadId: 'root', turnId: 'turn1', ...params } });
  receive.client({ id: 1, method: 'thread/start' });
  receive({ id: 1, result: { thread: { id: 'root' } } });
  receive({ id: 9, result: { thread: { id: 'child' } } });
  push('turn/started', { turn: { id: 'turn1' } });
  push('item/started', { item: { type: 'userMessage', content: [{ type: 'text', text: 'check' }] } });
  push('item/agentMessage/delta', { itemId: 'msg1', delta: 'YES' });
  assert.equal(events.at(-1).type, 'text-delta');
  assert.deepEqual(matchNativeAnswer(events, 'check'), {});
  push('item/agentMessage/delta', { threadId: 'child', itemId: 'bad', delta: 'secret' });
  push('item/agentMessage/delta', { turnId: 'old', itemId: 'bad', delta: 'secret' });
  push('item/reasoning/textDelta', { itemId: 'bad', delta: 'secret' });
  push('item/commandExecution/outputDelta', { itemId: 'bad', delta: 'secret' });
  push('item/completed', { item: { id: 'msg1', type: 'agentMessage', text: 'NO' } });
  push('turn/completed', { turn: { id: 'turn1', status: 'completed' } });
  assert.deepEqual(events.map(event => event.type), ['prompt', 'text-delta', 'text-snapshot', 'answer']);
  assert.equal(events.at(-1).messageId, events[1].messageId);
  assert.equal(matchNativeAnswer(events, 'check').answer, 'NO');
});

test('Claude only streams assistant text for the active root and keeps hook/final errors separate', () => {
  const events = [], observer = createClaudeObserver(event => events.push(event));
  observer.start('root', 'turn1', 'check');
  const push = event => observer.receive({ type: 'stream_event', session_id: 'root', event });
  push({ type: 'message_start', message: { id: 'msg1' } });
  push({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'secret' } });
  observer.receive({ type: 'stream_event', session_id: 'root', parent_tool_use_id: 'tool',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'secret' } } });
  push({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'YES' } });
  assert.deepEqual(matchNativeAnswer(events, 'check'), {});
  observer.receive({ type: 'assistant', session_id: 'root', message: {
    id: 'msg1', role: 'assistant', content: [{ type: 'text', text: 'YES' }, { type: 'tool_use', input: 'secret' }]
  } });
  observer.receive({ type: 'result', session_id: 'root', subtype: 'success', result: 'YES' });
  assert.equal(events.at(-1).type, 'answer'); assert.equal(events.at(-1).messageId, 'msg1');
  assert.ok(!JSON.stringify(events).includes('secret'));
  observer.start('root', 'turn2', 'next');
  observer.receive({ type: 'result', session_id: 'root', subtype: 'error_during_execution', is_error: true });
  assert.equal(events.at(-1).type, 'error');
});

test('Vibe consumes public live patches and root identities, never private reasoning/effects', () => {
  const events = [], receive = createVibeObserver(event => events.push(event));
  receive({ result: { state: { session: { id: 'root', parentSessionId: null } } } });
  let eventId = 0;
  const push = (method, params) => receive({ method, params: { sessionId: 'root', turnId: 'turn1', eventId: ++eventId, ...params } });
  const entry = (id, role, content) => ({ id, sessionId: 'root', turnId: 'turn1', type: 'message', role, content });
  push('history/entryAdded', { entry: { ...entry('u', 'user', [{ type: 'text', text: 'check' }]), source: 'turn_start' } });
  push('history/entryAdded', { entry: entry('m', 'assistant', [{ type: 'text', text: 'Y' }]) });
  push('history/entryUpdated', { entryId: 'm', patch: [{ op: 'append', path: '/content/0/text', value: 'ES' }] });
  assert.equal(events.at(-1).text, 'YES'); assert.deepEqual(matchNativeAnswer(events, 'check'), {});
  push('history/entryUpdated', { eventId, entryId: 'm', patch: [{ op: 'append', path: '/content/0/text', value: 'duplicate' }] });
  push('history/entryAdded', { sessionId: 'child', entry: entry('x', 'assistant', [{ type: 'text', text: 'secret' }]) });
  push('history/entryAdded', { entry: { ...entry('r', 'assistant', []), type: 'reasoning', text: 'secret' } });
  push('history/entryUpdated', { entryId: 'm', patch: [{ op: 'replace', path: '/content/0/text', value: 'NO' }] });
  push('turn/completed', { turn: { id: 'turn1', status: 'completed', finalAnswer: 'NO' } });
  assert.equal(events.at(-1).messageId, 'm'); assert.equal(matchNativeAnswer(events, 'check').answer, 'NO');
  assert.ok(!JSON.stringify(events).includes('secret')); assert.ok(!JSON.stringify(events).includes('duplicate'));
});

test('Antigravity ACP streams chunks before response and discards thoughts, child output and cancellation', () => {
  const events = [], observer = createAgyObserver(event => events.push(event));
  observer.start('root', 'turn1', 'check');
  const update = (sessionUpdate, text, sessionId = 'root') => observer.receive({ method: 'session/update',
    params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } } });
  update('agent_thought_chunk', 'secret'); update('agent_message_chunk', 'secret', 'child');
  update('agent_message_chunk', 'Y'); update('agent_message_chunk', 'ES');
  assert.deepEqual(matchNativeAnswer(events, 'check'), {});
  observer.finish({ stopReason: 'end_turn' });
  assert.equal(matchNativeAnswer(events, 'check').answer, 'YES');
  assert.ok(!JSON.stringify(events).includes('secret'));
  observer.start('root', 'turn2', 'cancel'); update('agent_message_chunk', 'partial');
  observer.finish({ stopReason: 'cancelled' }); assert.equal(events.at(-1).type, 'error');
});

test('OpenCode plugin streams the subscribed text event before execution completion', async () => {
  const events = [], queue = [];
  let hook, wake, ended = false;
  const done = await install({ session: {
    hook: async (name, fn) => { hook = fn; return { dispose() {} }; }, get: async () => ({}),
    context: async () => [{ id: 'turn1', type: 'user' }, { id: 'm', type: 'assistant', time: { completed: 1 }, content: [{ type: 'text', text: 'YES' }] },
      { id: 'idle', type: 'idle', outcome: 'succeeded', time: { created: 2 } }]
  }, event: { subscribe({ signal, types }) {
    assert.ok(types.includes('session.text.delta'));
    signal.addEventListener('abort', () => { ended = true; wake?.(); });
    return { async *[Symbol.asyncIterator]() {
      while (!ended) { if (!queue.length) await new Promise(resolve => { wake = resolve; });
        while (queue.length) yield queue.shift(); }
    } };
  } } }, event => events.push(event));
  await hook({ sessionID: 'root', messageID: 'turn1', prompt: { text: 'check' } });
  const push = async value => { queue.push(value); wake?.(); await new Promise(resolve => setImmediate(resolve)); };
  await push({ type: 'session.text.delta', data: { sessionID: 'root', assistantMessageID: 'm', delta: 'YES' } });
  assert.equal(events.at(-1).type, 'text-delta'); assert.deepEqual(matchNativeAnswer(events, 'check'), {});
  await push({ type: 'session.execution.succeeded', data: { sessionID: 'root' } });
  assert.equal(events.at(-1).messageId, 'm'); assert.equal(matchNativeAnswer(events, 'check').answer, 'YES');
  await hook({ sessionID: 'root', messageID: 'turn2', prompt: { text: 'stop this' } });
  await push({ type: 'session.execution.interrupted', data: { sessionID: 'root', reason: 'superseded' } });
  assert.equal(events.at(-1).type, 'prompt', 'superseding the old execution does not cancel the new prompt');
  await push({ type: 'session.execution.interrupted', created: 1, data: { sessionID: 'root', reason: 'user' } });
  assert.equal(events.at(-1).type, 'prompt', 'a delayed interruption cannot cancel a later prompt');
  await push({ type: 'session.execution.interrupted', created: Date.now(), data: { sessionID: 'root', reason: 'user' } });
  assert.deepEqual(events.at(-1), { sessionId: 'root', turnId: 'turn2', type: 'cancelled' });
  await done();
});
