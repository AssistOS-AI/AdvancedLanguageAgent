import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, chmod, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { run, listModels } from '../../../src/coding-agents/agents/kiro/runner.mjs';
import { requireVersion } from '../../../src/coding-agents/agents/kiro/protocol.mjs';
import { appendHistory } from '../../../src/coding-agents/agents/kiro/history-store.mjs';
import { listInteractiveSessions, readHistory, interactiveArguments, externalSessionImport } from '../../../src/coding-agents/agents/kiro/sessions.mjs';
import { kiroUsage } from '../../../src/coding-agents/agents/kiro/usage.mjs';
import { detectCodingAgentLogin } from '../../../src/coding-agents/logins.mjs';
import { discoverCodingAgents } from '../../../src/coding-agents/discovery.mjs';
import { liveSandboxSkip } from '../../helpers.mjs';

const skip = await liveSandboxSkip();
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ala-kiro-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'work'), home = path.join(root, 'home'), binary = path.join(root, 'bin/kiro-cli');
  for (const dir of [workspace, path.dirname(binary), path.join(home, '.kiro'), path.join(home, '.local/share/kiro-cli')]) {
    await mkdir(dir, { recursive: true });
  }
  await cp(new URL('./fixtures/kiro-acp.mjs', import.meta.url), binary); await chmod(binary, 0o755);
  return { binary, home, workspace, hostWorkspace: workspace,
    env: { PATH: process.env.PATH, HOME: home, UNRELATED_SECRET: 'not-for-kiro' },
    sandbox: { hostWorkspace: workspace, workspaceTarget: workspace, backend: 'kiro', home, runtimeBinaries: [process.execPath] } };
}

test('Kiro rejects pre-ACP releases and malformed versions', () => {
  for (const version of ['kiro-cli 1.24.0', 'kiro-cli 3.10.1', '', 'kiro-cli unknown']) assert.throws(() => requireVersion(version), />=3.10.2/);
  for (const version of ['kiro-cli 3.10.2', 'kiro-cli 3.11.0', 'kiro-cli 4.0.0']) requireVersion(version);
});
test('Kiro discovery distinguishes the standalone CLI from the IDE executable', async t => {
  const base = await fixture(t);
  const env = { HOME: base.home, PATH: path.dirname(base.binary) };
  assert.equal((await discoverCodingAgents({ env })).find(row => row.name === 'kiro').binary, base.binary);
  await rm(base.binary);
  await writeFile(path.join(path.dirname(base.binary), 'kiro'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.equal((await discoverCodingAgents({ env })).find(row => row.name === 'kiro').available, false);
});
test('Kiro runs without approvals in bwrap, filters output, selects models and resumes exact native identity', { skip }, async t => {
  const base = await fixture(t), sessions = [], visible = [];
  let steering;
  const first = await run({ ...base, prompt: 'build', model: 'model-b', effort: 'high',
    setMessageHandler: handler => { if (handler) steering = handler; },
    mcpServers: [{ name: 'desktop', url: 'http://127.0.0.1:8080/mcp' }],
    onSession: value => sessions.push(value), onVisibleText: text => visible.push(text) });
  assert.deepEqual(first, { outputText: 'answer:model-b:high', continuation: { sessionId: 'kiro-native-1' } });
  assert.deepEqual(sessions, [first.continuation]);
  await assert.rejects(steering('more'), /does not support live follow-up/);
  assert.doesNotMatch(visible.join(''), /PRIVATE|CHILD|OLD|tool details/);
  const second = await run({ ...base, prompt: 'continue', continuation: first.continuation });
  assert.equal(second.continuation.sessionId, first.continuation.sessionId);
  const calls = (await readFile(path.join(base.workspace, 'kiro-calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls.map(row => row.method), ['session/new', 'session/load']);
  assert.equal(calls[0].forbidden, null);
  assert.equal(calls[0].home, '/home/ala');
  assert.deepEqual(calls[0].params.mcpServers, [{ type: 'http', name: 'desktop', url: 'http://127.0.0.1:8080/mcp', headers: [] }]);
  await assert.rejects(run({ ...base, prompt: 'fail', continuation: first.continuation }), error =>
    error.continuation?.sessionId === 'kiro-native-1' && !error.message.includes('secret'));
  await assert.rejects(run({ ...base, prompt: 'malformed', continuation: first.continuation }), error =>
    error.continuation?.sessionId === 'kiro-native-1' && error.message === 'Invalid Kiro ACP response.');
  await assert.rejects(run({ ...base, prompt: 'x', permissionMode: 'ask-for-approval' }), /full-access only/);
  await assert.rejects(run({ ...base, prompt: 'x', continuation: { sessionId: '../x' } }), /Invalid Kiro session/);
  assert.deepEqual((await listModels(base)).map(row => [row.id, row.efforts]), [
    ['model-a', ['low', 'medium', 'high']], ['model-b', ['low', 'medium', 'high']],
  ]);
});
test('Kiro cancellation retains the native continuation and never returns a completed answer', { skip }, async t => {
  const base = await fixture(t), controller = new AbortController();
  await assert.rejects(run({ ...base, prompt: 'wait', signal: controller.signal,
    onSession: () => setTimeout(() => controller.abort(), 20) }), error =>
    error.name === 'AbortError' && error.continuation?.sessionId === 'kiro-native-1');
});
test('Kiro one-shot execution still fails immediately when authentication is required', { skip, timeout: 5000 }, async t => {
  const base = await fixture(t);
  await writeFile(path.join(base.workspace, 'kiro-login-required'), '');
  await assert.rejects(run({ ...base, prompt: 'must not run' }), error =>
    error.code === 'KIRO_AUTHENTICATION_REQUIRED' && /Sign in required/.test(error.message));
  await assert.rejects(readFile(path.join(base.workspace, 'kiro-calls.jsonl')), { code: 'ENOENT' });
});
test('Kiro login detection checks credential rows and isolated environment without disclosing values', async t => {
  const base = await fixture(t);
  assert.equal((await detectCodingAgentLogin('kiro', { env: base.env })).loggedIn, false);
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { t.skip('node:sqlite is unavailable'); return; }
  const db = new DatabaseSync(path.join(base.home, '.local/share/kiro-cli/data.sqlite3'));
  db.exec("CREATE TABLE auth_kv (key TEXT, value TEXT); INSERT INTO auth_kv VALUES ('unrelated', 'value')");
  assert.equal((await detectCodingAgentLogin('kiro', { env: base.env })).loggedIn, false);
  db.exec("INSERT INTO auth_kv VALUES ('kirocli:social:token', 'test-token')"); db.close();
  const login = await detectCodingAgentLogin('kiro', { env: base.env });
  assert.equal(login.loggedIn, true); assert.doesNotMatch(JSON.stringify(login), /test-token/);
  assert.deepEqual((await detectCodingAgentLogin('kiro', { env: { HOME: '/nonexistent', KIRO_API_KEY: 'test' } })).env, ['KIRO_API_KEY']);
});
test('Kiro bridge history is folder-bound, bounded by cutoff, visible-only and rejects symlinks', async t => {
  const { home } = await fixture(t);
  await appendHistory(home, 's1', { type: 'session', sessionId: 's1', cwd: '/work', timestamp: 100 });
  await appendHistory(home, 's1', { role: 'user', id: 'u1', text: 'Task', timestamp: 101 });
  await appendHistory(home, 's1', { role: 'assistant', id: 'a1', text: 'Answer', timestamp: 102 });
  await appendHistory(home, 's1', { role: 'tool', id: 't1', text: 'PRIVATE', timestamp: 103 });
  assert.equal((await listInteractiveSessions({ home, cwd: '/work' }))[0].id, 's1');
  assert.deepEqual(await listInteractiveSessions({ home, cwd: '/other' }), []);
  const history = await readHistory({ home, cwd: '/work', sessionId: 's1', before: 102 });
  assert.deepEqual(history.messages.map(row => row.text), ['Task']);
  await assert.rejects(readHistory({ home, cwd: '/other', sessionId: 's1', before: 200 }), /mismatch/);
  await symlink(path.join(home, '.kiro/ala-sessions/s1.jsonl'), path.join(home, '.kiro/ala-sessions/link.jsonl'));
  await assert.rejects(appendHistory(home, 'link', {}));
  assert.deepEqual(interactiveArguments({ resume: 's1' }), ['--resume-id', 's1']);
  assert.equal(externalSessionImport, false);
  assert.deepEqual(kiroUsage(), { usageState: 'unsupported', limits: [] });
});
