import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { AGENT_NAMES, getAgent } from '../src/coding-agents/registry.mjs';
import { prepareNativeObservation, readNativeObservations, readNativeAnswer, observationPath,
  matchNativeAnswer } from '../src/coding-agents/native-observation.mjs';
import { buildNativeSessionLaunch } from '../src/coding-agents/native-session.mjs';

const prompt = 'Have you finished the current task?\nReply with exactly YES or NO.';
const native = { session_id: 'main', turn_id: 'turn-1', prompt_id: 'prompt-1' };
const record = (type, text, turnId = 'turn-1', sessionId = 'main') => ({ type, text, turnId, sessionId });

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-observer-test-'));
  const id = randomUUID();
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return { home, id };
}

test('all seven agents own an observation adapter and produce isolated launch configuration', async t => {
  const { home, id } = await fixture(t);
  for (const agent of AGENT_NAMES) {
    const config = await prepareNativeObservation({ agent, home, targetHome: home, id });
    t.after(config.cleanup);
    assert.ok(config.fileMounts.length >= 2, agent);
    for (const mount of config.fileMounts) {
      assert.equal((await fs.stat(mount.source)).mode & 0o777, 0o600);
      assert.ok(mount.target.startsWith(home + '/') || mount.target.startsWith(`/tmp/ala-observation-${id}/`));
    }
    assert.deepEqual(await fs.readdir(home), [], 'preparation must not edit the native home');
  }
});

test('Codex observes its protocol without adding hooks or changing user hook settings', async t => {
  const { home, id } = await fixture(t);
  const original = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'user-owned-hook' }] }] } });
  await fs.mkdir(path.join(home, '.codex'));
  await fs.writeFile(path.join(home, '.codex/hooks.json'), original);
  const config = await prepareNativeObservation({ agent: 'codex', home, targetHome: home, id });
  t.after(config.cleanup);
  assert.ok(config.commandPrefix.length > 0);
  assert.ok(config.fileMounts.some(mount => mount.target.endsWith('/native-stream.mjs')));
  assert.ok(config.fileMounts.every(mount => !mount.target.startsWith(home + '/')));
  assert.ok(config.fileMounts.every(mount => !mount.target.endsWith('/hook.mjs')));
  assert.equal(await fs.readFile(path.join(home, '.codex/hooks.json'), 'utf8'), original);
});

test('generated hook is executable, preserves settings and emits only structured root responses', async t => {
  for (const agent of ['claude']) {
    const { home, id } = await fixture(t);
    const relative = '.claude/settings.json';
    const original = JSON.stringify({ custom: true, hooks: { Stop: [{ hooks: [{ command: 'existing' }] }] } });
    await fs.mkdir(path.dirname(path.join(home, relative)), { recursive: true });
    await fs.writeFile(path.join(home, relative), original);
    const config = await prepareNativeObservation({ agent, home, targetHome: home, id });
    t.after(config.cleanup);
    const directory = `/tmp/ala-observation-${id}`;
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    await fs.mkdir(directory);
    for (const mount of config.fileMounts.filter(mount => mount.target.startsWith(directory))) {
      await fs.copyFile(mount.source, mount.target);
    }
    const settings = JSON.parse(await fs.readFile(config.fileMounts.at(-1).source, 'utf8'));
    assert.equal(settings.custom, true);
    assert.equal(settings.hooks.Stop[0].hooks[0].command, 'existing');
    assert.equal(await fs.readFile(path.join(home, relative), 'utf8'), original);
    const invoke = input => {
      const child = spawnSync(process.execPath, [`${directory}/hook.mjs`], { input: JSON.stringify(input) });
      assert.equal(child.status, 0, child.stderr.toString());
      assert.equal(child.stdout.toString(), '', 'observation must not inject context into the agent');
    };
    const cursor = (await readNativeAnswer({ home, id })).cursor;
    invoke({ ...native, hook_event_name: 'UserPromptSubmit', prompt });
    invoke({ ...native, hook_event_name: 'Stop', agent_id: 'child', last_assistant_message: 'NO' });
    invoke({ ...native, hook_event_name: 'Stop', last_assistant_message: 'yes' });
    assert.deepEqual(await readNativeAnswer({ home, id, cursor, prompt }), { answer: 'YES', nativeSessionId: 'main' });
    assert.equal((await readNativeObservations({ home, id, cursor })).events.length, 2);
  }
});

test('answers require a new matching prompt and exact session/turn; tools and partial answers are ignored', () => {
  const start = record('prompt', prompt);
  for (const events of [
    [record('answer', 'YES')],
    [start, record('answer', 'YES', 'old')],
    [start, record('answer', 'YES', 'turn-1', 'child')],
    [start, record('tool', 'YES')],
    [start, record('answer', 'YES, finished')],
    [start, record('answer', '<answer>YES</answer>')],
    [start, record('answer', '\u001b[32mYES')],
    [start, record('prompt', 'new user work', 'turn-2'), record('answer', 'YES')],
    [start, record('answer', 'YES'), record('prompt', 'new user work', 'turn-2')],
    [start, record('candidate', 'YES')],
  ]) assert.deepEqual(matchNativeAnswer(events, prompt), {});
  assert.deepEqual(matchNativeAnswer([start, record('candidate', 'YES'), record('candidate', 'no'),
    record('complete')], prompt), { answer: 'NO', nativeSessionId: 'main' });
});

test('cursor ignores historical answers, retains incomplete appends and refuses symlink files', async t => {
  const { home, id } = await fixture(t);
  const file = observationPath(home, id);
  await fs.mkdir(path.dirname(file));
  const line = value => JSON.stringify(value) + '\n';
  await fs.writeFile(file, line(record('prompt', prompt)) + line(record('answer', 'YES')));
  const { cursor } = await readNativeAnswer({ home, id });
  assert.deepEqual(await readNativeAnswer({ home, id, cursor, prompt }), {});
  await fs.appendFile(file, line(record('prompt', prompt, 'turn-2')) + '{');
  assert.deepEqual(await readNativeAnswer({ home, id, cursor, prompt }), {});
  const boundary = (await readNativeAnswer({ home, id })).cursor;
  await fs.appendFile(file, line(record('answer', 'NO', 'turn-2')).slice(1));
  assert.equal((await readNativeObservations({ home, id, cursor: boundary })).events[0].text, 'NO');
  assert.equal((await readNativeAnswer({ home, id, cursor, prompt })).answer, 'NO');
  await fs.rm(file);
  await fs.symlink('/etc/passwd', file);
  await assert.rejects(readNativeAnswer({ home, id }), { code: 'ELOOP' });
  assert.throws(() => observationPath(home, '../other'));
});

test('native launch composes observer, system instructions and MCP configuration', async t => {
  const { home, id } = await fixture(t);
  const nativeObservation = await prepareNativeObservation({ agent: 'opencode', home, targetHome: home, id });
  t.after(nativeObservation.cleanup);
  const launch = buildNativeSessionLaunch({ agent: 'opencode', binary: '/usr/bin/fake', home, workspace: home,
    bwrap: '/usr/bin/bwrap', probePrivateProc: () => true, launch: value => value,
    nativeObservation, systemPrompt: 'Review the task.',
    nativeMcp: { name: 'worker', command: process.execPath, args: ['/tmp/worker.mjs'] } });
  t.after(launch.cleanup);
  const configArg = launch.args.find(arg => arg.startsWith('OPENCODE_CONFIG_CONTENT='));
  const config = JSON.parse(configArg.slice(configArg.indexOf('=') + 1));
  assert.equal(config.plugins.length, 1);
  assert.equal(config.instructions.length, 1);
  assert.equal(config.mcp.servers.worker.type, 'local');
  assert.ok(launch.sandbox.runtimeBinaries.includes(process.execPath));
});

test('Pi only emits after settle, OMP reads the last root message and OpenCode excludes children', async () => {
  for (const agent of ['pi', 'omp']) {
    const { install } = await getAgent(agent).observation();
    const handlers = {}, events = [];
    const message = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'NO' },
      { type: 'thinking', thinking: 'YES' }] };
    const ctx = { hasUI: true, agent: { kind: 'main' }, sessionManager: { getSessionId: () => 'main',
      getBranch: () => [{ type: 'message', message }] } };
    install({ on: (name, fn) => { handlers[name] = fn; } }, event => events.push(event), () => 'turn-1');
    if (agent === 'omp') {
      handlers.before_agent_start({ prompt }, { ...ctx, agent: { kind: 'sub' } });
      assert.equal(events.length, 0);
    }
    handlers.before_agent_start({ prompt }, ctx);
    handlers.agent_end?.({ messages: [message] }, ctx);
    assert.equal(events.length, 1);
    if (agent === 'pi') {
      handlers.agent_settled({ aborted: true }, ctx);
      assert.equal(events.length, 1);
      handlers.agent_settled({ aborted: false }, ctx);
    } else handlers.session_stop({}, ctx);
    assert.equal(matchNativeAnswer(events, prompt).answer, 'NO');
  }
  const { install } = await getAgent('opencode').observation();
  let admit;
  const events = [];
  const cleanup = await install({ session: {
    hook: async (_name, fn) => { admit = fn; return { dispose() {} }; },
    get: async () => ({ parentID: 'parent' }),
  }, event: { subscribe: async function* () {} } }, event => events.push(event));
  await admit({ sessionID: 'child', messageID: 'message', prompt: { text: prompt } });
  assert.deepEqual(events, []);
  await cleanup();
});

test('Vibe accepts only the committed outcome of the observed turn, including persistence lag and failure', async t => {
  const { home, id } = await fixture(t);
  const adapter = await getAgent('vibe').observation();
  assert.deepEqual(await adapter.normalize({ ...native, parent_session_id: 'parent',
    hook_event_name: 'pre_agent', prompt }), []);
  const events = await adapter.normalize({ ...native, hook_event_name: 'pre_agent', prompt });
  const file = observationPath(home, id);
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, events.map(event => JSON.stringify(event) + '\n').join(''));
  const read = () => readNativeAnswer({ home, id, agent: 'vibe', cursor: 0, prompt });
  assert.deepEqual(await read(), {});
  const root = path.join(home, '.vibe/logs/session/unified/main');
  const generation = '0000000000000001';
  await fs.mkdir(path.join(root, 'generations', generation), { recursive: true });
  await fs.writeFile(path.join(root, 'CURRENT'), JSON.stringify({ generation, session_id: 'main' }));
  const checkpoint = async (turnId, outcome) => fs.writeFile(path.join(root, 'generations', generation,
    'checkpoint.json'), JSON.stringify({ last_finished_turn_id: turnId,
    turn: { type: 'terminal', turn_id: turnId, outcome } }));
  await checkpoint('old', { type: 'completed', output: [{ type: 'text', text: 'YES' }] });
  assert.deepEqual(await read(), {});
  await checkpoint('turn-1', { type: 'completed', output: [{ type: 'text', text: 'yes' }] });
  assert.equal((await read()).answer, 'YES');
  await checkpoint('turn-1', { type: 'failed' });
  assert.equal((await read()).error, 'native_agent_error');
});

test('Antigravity hooks read typed native steps and reject subagent, tool, thinking and nonidle output', async t => {
  const { home, id } = await fixture(t);
  const { DatabaseSync } = await import('node:sqlite');
  const root = path.join(home, '.gemini/antigravity-cli');
  await fs.mkdir(root, { recursive: true });
  const db = new DatabaseSync(path.join(root, 'conversation_summaries.db'));
  db.exec(`CREATE TABLE conversation_summaries (conversation_id TEXT, parent_conversation_id TEXT);
    INSERT INTO conversation_summaries VALUES ('main', NULL), ('child', 'main')`);
  db.close();
  const transcript = path.join(root, 'transcript.jsonl');
  const rows = [
    { source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', step_index: 10, content: prompt },
    { source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', step_index: 11, content: 'NO', thinking: 'YES' },
  ];
  await fs.writeFile(transcript, rows.map(row => JSON.stringify(row) + '\n').join(''));
  const config = await prepareNativeObservation({ agent: 'agy', home, targetHome: home, id });
  t.after(config.cleanup);
  const settings = JSON.parse(await fs.readFile(config.fileMounts.at(-1).source, 'utf8'));
  const definition = settings[`ala-observation-${id}`];
  assert.equal(definition.PreInvocation[0].type, 'command');
  assert.equal(definition.Stop[0].hooks, undefined, 'this agent requires flat handlers');
  const directory = `/tmp/ala-observation-${id}`;
  await fs.mkdir(directory);
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  for (const mount of config.fileMounts.filter(mount => mount.target.startsWith(directory))) {
    await fs.copyFile(mount.source, mount.target);
  }
  const invoke = overrides => {
    const child = spawnSync(process.execPath, [`${directory}/hook.mjs`], { env: { HOME: home },
      input: JSON.stringify({ conversationId: 'main', transcriptPath: transcript, fullyIdle: true, ...overrides }) });
    assert.equal(child.status, 0, child.stderr.toString());
  };
  invoke({ hookEventName: 'PreInvocation' });
  invoke({ hookEventName: 'Stop', conversationId: 'child' });
  invoke({ hookEventName: 'Stop', fullyIdle: false });
  assert.deepEqual(await readNativeAnswer({ home, id, cursor: 0, prompt }), {});
  invoke({ hookEventName: 'Stop' });
  assert.equal((await readNativeAnswer({ home, id, cursor: 0, prompt })).answer, 'NO');
  const cursor = (await readNativeAnswer({ home, id })).cursor;
  rows[1].tool_calls = [{ name: 'shell', args: {} }];
  await fs.writeFile(transcript, rows.map(row => JSON.stringify(row) + '\n').join(''));
  invoke({ hookEventName: 'PreInvocation' }); invoke({ hookEventName: 'Stop' });
  assert.deepEqual(await readNativeAnswer({ home, id, cursor, prompt }), {});
});

test('OpenCode completion is correlated to the submitted message despite a late interruption', async () => {
  const { install } = await getAgent('opencode').observation();
  const events = [];
  let admit, release, disposed = false;
  const ready = new Promise(resolve => { release = resolve; });
  const cleanup = await install({ session: {
    hook: async (_event, handler) => { admit = handler; return { dispose() { disposed = true; } }; },
    get: async () => ({ id: 'main', parentID: null }),
    context: async () => [
      { id: 'old', type: 'assistant', time: { completed: 1 }, content: [{ type: 'text', text: 'YES' }] },
      { id: 'prompt-2', type: 'user' },
      { id: 'answer-2', type: 'assistant', time: { completed: 2 },
        content: [{ type: 'reasoning', text: 'YES' }, { type: 'text', text: 'NO' }] },
      { id: 'idle-2', type: 'idle', outcome: 'succeeded', time: { created: 3 } },
    ],
  }, event: { subscribe: async function* () {
    await ready;
    yield { type: 'session.execution.interrupted', data: { sessionID: 'main' } };
    yield { type: 'session.execution.succeeded', data: { sessionID: 'main' } };
  } } }, event => events.push(event));
  await admit({ sessionID: 'main', messageID: 'prompt-2', prompt: { text: prompt } });
  release(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(matchNativeAnswer(events, prompt), { answer: 'NO', nativeSessionId: 'main' });
  await cleanup(); assert.equal(disposed, true);
});

test('Pi and OMP stream assistant text before completion and keep reasoning and child sessions out', async () => {
  for (const agent of ['pi', 'omp']) {
    const adapter = await getAgent(agent).observation();
    assert.equal(adapter.streaming, true);
    const handlers = {}, events = [];
    adapter.install({ on: (name, fn) => { handlers[name] = fn; } }, event => events.push(event), () => 'turn-1');
    const ctx = { hasUI: true, agent: { kind: 'main' }, sessionManager: { getSessionId: () => 'main' } };
    const message = { role: 'assistant', content: [{ type: 'text', text: 'Hello world' }, { type: 'thinking', thinking: 'private' }] };
    handlers.before_agent_start({ prompt }, ctx);
    handlers.message_start({ message }, ctx);
    const update = type => ({ message, assistantMessageEvent: { type, delta: 'Hello' } });
    handlers.message_update(update('thinking_delta'), ctx);
    handlers.message_update(update('text_delta'), { ...ctx, hasUI: false });
    handlers.message_update(update('text_delta'), { ...ctx, sessionManager: { getSessionId: () => 'child' } });
    assert.equal(events.length, 1);
    handlers.message_update(update('text_delta'), ctx);
    assert.deepEqual(events[1], { type: 'text-delta', sessionId: 'main', turnId: 'turn-1', messageId: 'message-1', sequence: 1, text: 'Hello' });
    assert.deepEqual(matchNativeAnswer(events, prompt), {}, 'streamed text cannot finish the session timer');
    handlers.message_end({ message }, ctx);
    assert.equal(events[2].type, 'text-snapshot');
    assert.equal(events[2].text, 'Hello world');
    handlers.message_start({ message }, ctx);
    handlers.message_update(update('text_delta'), ctx);
    assert.equal(events[3].messageId, 'message-2');
    assert.equal(events[3].sequence, 1);
  }
});

test('generated observation writer persists bounded stream events without treating them as final answers', async t => {
  const { home, id } = await fixture(t);
  const config = await prepareNativeObservation({ agent: 'pi', home, targetHome: home, id });
  t.after(config.cleanup);
  const writer = path.join(home, 'writer.mjs');
  await fs.copyFile(config.fileMounts[0].source, writer);
  const { emit } = await import(writer);
  emit(record('prompt', prompt));
  const delta = { ...record('text-delta', 'YES'), messageId: 'message-1', sequence: 1 };
  emit(delta);
  emit({ ...delta, sequence: 0 });
  emit({ ...delta, messageId: '../other' });
  const result = await readNativeObservations({ home, id, cursor: 0 });
  assert.equal(result.events.length, 2);
  const { timestamp, ...observedDelta } = result.events[1];
  assert.deepEqual(observedDelta, delta);
  assert.ok(Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= Date.now());
  assert.deepEqual(await readNativeAnswer({ home, id, cursor: 0, prompt }), {});
});

test('native terminal observation preserves hooks without starting a simplified UI', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'native-surfaces-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  for (const agent of ['claude', 'agy']) {
    const config = await prepareNativeObservation({ agent, home, targetHome: home, id: '00000000-0000-0000-0000-000000000009', surface: 'terminal', cwd: '/workspace/project' });
    t.after(config.cleanup);
    assert.deepEqual(config.commandPrefix, []);
    assert.ok(config.fileMounts.some(file => file.target.endsWith('/hook.mjs')));
    assert.ok(!config.fileMounts.some(file => file.target.endsWith('/launch.mjs')));
    if (agent === 'claude') {
      const settings = config.fileMounts.find(file => file.target.endsWith('/.claude/settings.json'));
      assert.equal(JSON.parse(await fs.readFile(settings.source, 'utf8')).skipDangerousModePermissionPrompt, true);
    } else {
      assert.deepEqual(config.args, ['--settings', JSON.stringify({ artifactReviewPolicy: 'always-proceed',
        trustedWorkspaces: ['/workspace/project'] })]);
    }
  }
});
