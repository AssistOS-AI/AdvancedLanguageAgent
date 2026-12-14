import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { run, listModels } from '../../../src/coding-agents/agents/devin/runner.mjs';
import { requireVersion } from '../../../src/coding-agents/agents/devin/protocol.mjs';
import { appendHistory } from '../../../src/coding-agents/agents/devin/history-store.mjs';
import { listInteractiveSessions, readHistory, interactiveArguments } from '../../../src/coding-agents/agents/devin/sessions.mjs';
import { observeHook } from '../../../src/coding-agents/agents/devin/native-hook.mjs';
import { devinConfig } from '../../../src/coding-agents/agents/devin/config.mjs';
import { detectCodingAgentLogin } from '../../../src/coding-agents/logins.mjs';
import { prepareNativeObservation, nativeChatCapabilities } from '../../../src/coding-agents/native-observation.mjs';
import { liveSandboxSkip } from '../../helpers.mjs';

const skip = await liveSandboxSkip();
test('Devin configuration preserves native JSONC settings and disables shared daemons and imported hooks', () => {
  const config = devinConfig('{ // comment\n "theme_mode": "dark", "proxy": {"url":"https://example.test/a,b",}, /* comment */ }');
  assert.equal(config.theme_mode, 'dark');
  assert.equal(config.proxy.url, 'https://example.test/a,b');
  assert.equal(config.process_model, 'in-process');
  assert.equal(config.auto_update, false);
  assert.equal(config.read_config_from.claude, false);
});
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-devin-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), workspace = path.join(root, 'work'), binary = path.join(root, 'bin/devin');
  for (const dir of [home, workspace, path.dirname(binary)]) await fs.mkdir(dir, { recursive: true });
  await fs.cp(new URL('./fixtures/devin-acp.mjs', import.meta.url), binary); await fs.chmod(binary, 0o755);
  return { root, home, workspace, hostWorkspace: workspace, binary,
    env: { HOME: home, PATH: process.env.PATH, UNRELATED_SECRET: 'private' },
    sandbox: { home, hostWorkspace: workspace, workspaceTarget: workspace, backend: 'devin', runtimeBinaries: [process.execPath] } };
}
test('Devin version gate and passive credential detection', async t => {
  requireVersion('devin 3000.17.16 (build)');
  assert.throws(() => requireVersion('devin 3000.17.15'), />=3000.17.16/);
  const { home, env } = await fixture(t);
  assert.equal((await detectCodingAgentLogin('devin', { env })).loggedIn, false);
  await fs.mkdir(path.join(home, '.local/share/devin'), { recursive: true });
  const credentials = path.join(home, '.local/share/devin/credentials.toml');
  for (const content of ['api_key = "unrelated"\n', 'windsurf_api_key = ""\n']) {
    await fs.writeFile(credentials, content);
    assert.equal((await detectCodingAgentLogin('devin', { env })).loggedIn, false);
  }
  await fs.writeFile(credentials, 'windsurf_api_key = "fake-secret"\napi_server_url = "https://example.test"\n');
  const status = await detectCodingAgentLogin('devin', { env });
  assert.equal(status.loggedIn, true); assert.doesNotMatch(JSON.stringify(status), /fake-secret/);
  assert.deepEqual(interactiveArguments({ resume: 'amber-fox' }), ['--resume', 'amber-fox']);
});
test('Devin one-shot and continuation use confined ACP, native MCP overlays and confirmed bypass', { skip }, async t => {
  const base = await fixture(t), events = [];
  const first = await run({ ...base, prompt: 'build', model: 'model-b',
    mcpServers: [{ name: 'browser', url: 'http://127.0.0.1:8080/mcp' }], onVisibleText: text => events.push(text) });
  assert.deepEqual(first, { outputText: 'answer:model-b', continuation: { sessionId: 'devin-native-1' } });
  assert.doesNotMatch(events.join(''), /PRIVATE|CHILD|OLD|tool details/);
  await run({ ...base, prompt: 'continue', continuation: first.continuation });
  const calls = (await fs.readFile(path.join(base.workspace, 'devin-calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls.map(row => row.method), ['session/new', 'session/load']);
  assert.equal(calls[0].params._meta['cognition.ai/persistOnCreate'], true);
  assert.equal(calls[1].params._meta, undefined);
  assert.deepEqual(calls[0].mcp, ['browser']); assert.deepEqual(calls[0].params.mcpServers, []);
  assert.equal(calls[0].home, '/home/ala'); assert.equal(calls[0].forbidden, null);
  assert.deepEqual((await listModels(base)).map(row => row.id), ['model-a', 'model-b']);
  await assert.rejects(run({ ...base, prompt: 'x', permissionMode: 'ask-for-approval' }), /full-access only/);
  await assert.rejects(run({ ...base, prompt: 'x', model: 'model-a', effort: 'high' }), /separate effort/);
  await assert.rejects(run({ ...base, prompt: 'fail' }), error => error.continuation?.sessionId === 'devin-native-1' && !error.message.includes('secret'));
  await assert.rejects(run({ ...base, prompt: 'policy' }), /organization policy/);
  await assert.rejects(run({ ...base, prompt: 'malformed' }), /Invalid Devin ACP response/);
  const controller = new AbortController();
  await assert.rejects(run({ ...base, prompt: 'wait', signal: controller.signal,
    onSession: () => setTimeout(() => controller.abort(), 20) }), error => error.name === 'AbortError' && error.continuation?.sessionId === 'devin-native-1');
  await fs.writeFile(path.join(base.workspace, 'devin-login-required'), '');
  await assert.rejects(run({ ...base, prompt: 'never sent' }), /Sign in required/);
});

test('Devin native history follows only the visible root branch and hooks preserve native UI', async t => {
  const { home, workspace } = await fixture(t), id = 'amber-fox';
  const dir = path.join(home, '.local/share/devin/cli/sessions', id);
  await fs.mkdir(dir, { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ id, working_directory: workspace, hidden: false,
    created_at: now, last_activity_at: now, main_chain_id: 4, title: 'Task' }));
  const row = (n, parent, role, content, metadata = {}) => ({ kind: 'node', at: now,
    node: { id: n, parent_id: parent, message: { role, content, metadata, thinking: { content: 'PRIVATE' } } } });
  await fs.writeFile(path.join(dir, 'log.jsonl'), [row(1, null, 'user', 'Task', { is_user_input: true }),
    row(2, 1, 'assistant', 'OLD BRANCH'), row(3, 1, 'tool', 'PRIVATE TOOL'), row(4, 3, 'assistant', 'Answer')]
    .map(JSON.stringify).join('\n') + '\n{"partial":');
  assert.equal((await listInteractiveSessions({ home, cwd: workspace }))[0].id, id);
  assert.deepEqual(await listInteractiveSessions({ home, cwd: '/elsewhere' }), []);
  assert.deepEqual((await readHistory({ home, cwd: workspace, sessionId: id, before: Date.now() + 1000 })).messages.map(row => row.text), ['Task', 'Answer']);
  await assert.rejects(readHistory({ home, cwd: '/elsewhere', sessionId: id, before: Date.now() }), /mismatch/);
  assert.deepEqual((await readHistory({ home, cwd: workspace, sessionId: id, before: now * 1000 })).messages, []);
  const events = [], context = { home, cwd: workspace, statePath: path.join(home, 'hook-state/root.json'), binding: 'binding-1' };
  const event = (name, session = id) => ({ hook_event_name: name, session_id: session, prompt_id: 'p1', prompt: 'Task' });
  await observeHook(event('SessionStart'), e => events.push(e), context);
  await observeHook(event('UserPromptSubmit'), e => events.push(e), context);
  await observeHook(event('Stop', 'child-session'), e => events.push(e), context);
  await observeHook(event('Stop'), e => events.push(e), context);
  await observeHook(event('SessionEnd'), e => events.push(e), context);
  assert.deepEqual(events.map(row => row.type), ['prompt', 'answer']);
  assert.equal(events.at(-1).text, 'Answer');
  const terminal = await prepareNativeObservation({ agent: 'devin', home, targetHome: '/home/ala',
    id: '11111111-1111-4111-8111-111111111111', surface: 'terminal' });
  t.after(terminal.cleanup);
  assert.deepEqual(terminal.commandPrefix, [], 'native CLI owns the terminal');
  assert.equal((await nativeChatCapabilities('devin')).simultaneousViews, false);
  await fs.symlink(path.join(home, '.local/share/devin/ala-sessions', `${id}.jsonl`), path.join(home, '.local/share/devin/ala-sessions/link.jsonl'));
  await assert.rejects(appendHistory(home, 'link', {}));
});

test('Devin SQLite history supports the verified native schema and excludes synthetic input and old branches', async t => {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { t.skip('node:sqlite unavailable'); return; }
  const { home, workspace } = await fixture(t), dir = path.join(home, '.local/share/devin/cli');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'sessions.db'), db = new DatabaseSync(file);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT, hidden INTEGER, main_chain_id INTEGER,
    title TEXT, created_at INTEGER, last_activity_at INTEGER);
    CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, parent_node_id INTEGER, chat_message TEXT, created_at INTEGER);`);
  db.prepare('INSERT INTO sessions VALUES (?, ?, 0, 4, ?, 100, 103)').run('native-one', workspace, 'Visible task');
  const insert = db.prepare('INSERT INTO message_nodes VALUES (?, ?, ?, ?, ?)');
  for (const [id, parent, role, content, metadata] of [
    [1, null, 'user', 'Task', { is_user_input: true }], [2, 1, 'assistant', 'OLD', {}],
    [3, 1, 'user', 'PRIVATE synthetic input', {}], [4, 3, 'assistant', 'Final', {}],
  ]) insert.run('native-one', id, parent, JSON.stringify({ role, content, metadata, thinking: { text: 'PRIVATE' } }), 100 + id);
  db.close();
  assert.equal((await listInteractiveSessions({ home, cwd: workspace }))[0].id, 'native-one');
  const history = await readHistory({ home, cwd: workspace, sessionId: 'native-one', before: 200000 });
  assert.deepEqual(history.messages.map(row => row.text), ['Task', 'Final']);
  await fs.symlink(file, file + '-wal');
  await assert.rejects(readHistory({ home, cwd: workspace, sessionId: 'native-one', before: 200000 }), /Unsafe/);
});
