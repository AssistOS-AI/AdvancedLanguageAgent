import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createKiroNativeObserver } from '../../../src/coding-agents/agents/kiro/native-observer.mjs';
import { listInteractiveSessions, readHistory } from '../../../src/coding-agents/agents/kiro/sessions.mjs';
import { matchNativeAnswer, nativeChatCapabilities, prepareNativeObservation } from '../../../src/coding-agents/native-observation.mjs';

const update = (sessionId, sessionUpdate, text, extra = {}) => ({ method: 'session/update', params: {
  sessionId, update: { sessionUpdate, content: { type: 'text', text }, ...extra },
} });

test('native Kiro captures resumable visible history and timer answers without tools, replay or child output', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'kiro-native-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const events = [], cwd = '/workspace/project';
  const observer = createKiroNativeObserver(event => events.push(event), { home, cwd, binding: 'launch-binding' });
  observer.client({ id: 1, method: 'session/new', params: { cwd } });
  observer.server({ id: 1, result: { sessionId: 'native-session' } });
  observer.server(update('native-session', 'agent_message_chunk', 'replay before prompt'));
  observer.client({ id: 2, method: 'session/prompt', params: { sessionId: 'native-session', prompt: [{ type: 'text', text: 'Is there more work?' }] } });
  observer.server(update('native-session', 'agent_thought_chunk', 'private thought'));
  observer.server(update('native-session', 'tool_call', 'private tool output'));
  observer.server(update('child-session', 'agent_message_chunk', 'child response'));
  observer.server(update('native-session', 'agent_message_chunk', 'old replay', { _meta: { kiro: { replay: true } } }));
  observer.server(update('native-session', 'agent_message_chunk', 'N'));
  observer.server(update('native-session', 'agent_message_chunk', 'O'));
  observer.server({ id: 2, result: { stopReason: 'end_turn' } });
  await observer.flush();
  assert.deepEqual(matchNativeAnswer(events, 'Is there more work?'), { answer: 'NO', nativeSessionId: 'native-session' });
  const sessions = await listInteractiveSessions({ home, cwd });
  assert.equal(sessions[0].id, 'native-session');
  assert.equal(sessions[0].sessionBinding, 'launch-binding');
  const history = await readHistory({ home, cwd, sessionId: 'native-session' });
  assert.ok(JSON.stringify(history).includes('Is there more work?'));
  assert.ok(JSON.stringify(history).includes('NO'));
  assert.doesNotMatch(JSON.stringify({ events, history }), /private thought|private tool|child response|old replay/);
  const resumed = createKiroNativeObserver(event => events.push(event), { home, cwd });
  resumed.client({ id: 3, method: 'session/load', params: { sessionId: 'native-session' } });
  resumed.server(update('native-session', 'agent_message_chunk', 'replayed answer'));
  resumed.server({ id: 3, result: {} });
  resumed.client({ id: 4, method: 'session/prompt', params: { sessionId: 'native-session', prompt: [{ type: 'text', text: 'Continue' }] } });
  resumed.server(update('native-session', 'agent_message_chunk', 'partial'));
  resumed.server({ id: 4, result: { stopReason: 'cancelled' } });
  await resumed.flush();
  assert.ok(events.some(event => event.type === 'cancelled'));
  assert.doesNotMatch(JSON.stringify(await readHistory({ home, cwd, sessionId: 'native-session' })), /partial|replayed answer/);
});

test('native and WebChat launchers are separate and only the WebChat launcher owns model controls', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'kiro-surfaces-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const native = await prepareNativeObservation({ agent: 'kiro', home, targetHome: home, surface: 'terminal', id: '00000000-0000-0000-0000-000000000001' });
  const chat = await prepareNativeObservation({ agent: 'kiro', home, targetHome: home, surface: 'webchat', id: '00000000-0000-0000-0000-000000000002' });
  t.after(native.cleanup); t.after(chat.cleanup);
  const source = async config => (await Promise.all(config.fileMounts.map(file => fs.readFile(file.source, 'utf8')))).join('\n');
  assert.match(native.commandPrefix[1], /terminal-launch/);
  assert.doesNotMatch(await source(native), /ALA streaming terminal/);
  assert.match(await source(native), /KIRO_KAS_SERVER_PATH/);
  assert.match(await source(native), /chat.disableTrustAllConfirmation/);
  assert.match(await source(chat), /ALA streaming terminal/);
  assert.equal((await nativeChatCapabilities('kiro')).simultaneousViews, false);
});
