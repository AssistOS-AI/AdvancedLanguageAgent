import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareNativeObservation, readNativeObservations } from '../../../src/coding-agents/native-observation.mjs';
import { buildNativeSessionLaunch } from '../../../src/coding-agents/native-session.mjs';
import { requestNativeModels, requestNativeControl } from '../../../src/coding-agents/native-models.mjs';
import { readNativeModelState } from '../../../src/coding-agents/native-model-state.mjs';
import { listInteractiveSessions, readHistory } from '../../../src/coding-agents/agents/devin/sessions.mjs';
import { liveSandboxSkip } from '../../helpers.mjs';

async function until(read) {
  for (let i = 0; i < 600; i++) { const result = await read(); if (result) return result; await delay(10); }
  throw new Error('Devin fixture did not become ready.');
}
test('Devin observed terminal streams, controls, cancels and resumes with isolated instructions and MCP',
  { skip: await liveSandboxSkip(), timeout: 30000 }, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'devin-native-'));
    const home = path.join(root, 'home'), workspace = path.join(root, 'workspace'), binary = path.join(root, 'devin');
    await fs.mkdir(home); await fs.mkdir(workspace);
    await fs.cp(new URL('./fixtures/devin-acp.mjs', import.meta.url), binary); await fs.chmod(binary, 0o755);
    await fs.mkdir(path.join(home, '.config/devin'), { recursive: true });
    const original = '{"mcpServers":{"existing":{"command":"old"}}}';
    await fs.writeFile(path.join(home, '.config/devin/mcp_config.json'), original);
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const children = [];
    t.after(async () => { for (const { child, exit, launch } of children.reverse()) { child.kill('SIGTERM'); const timer = setTimeout(() => child.kill('SIGKILL'), 2000); await exit; clearTimeout(timer); launch.cleanup(); } });
    async function launch(resume) {
      const id = randomUUID();
      const observation = await prepareNativeObservation({ agent: 'devin', home, targetHome: '/home/ala', id });
      const descriptor = buildNativeSessionLaunch({ agent: 'devin', binary, home, workspace,
        nativeArgs: resume ? ['--resume', resume] : [], nativeObservation: observation,
        systemPrompt: 'Follow caller instructions.\nSession binding: 11111111-1111-4111-8111-111111111111',
        nativeMcp: { name: 'worker', command: process.execPath, args: ['--version'] },
        runtimeBinaries: [process.execPath], env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] });
      const child = spawn(descriptor.command, descriptor.args, descriptor.options); descriptor.attach?.(child);
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
      const exit = new Promise(resolve => child.on('close', resolve));
      children.push({ child, exit, launch: descriptor });
      await until(() => { assert.equal(child.exitCode, null, stderr); return stdout.includes('> '); });
      return { child, id, exit, events: async () => (await readNativeObservations({ home, id, cursor: 0 })).events };
    }
    async function signIn(session) {
      const request = request => requestNativeModels({ home, id: session.id, request });
      const state = () => readNativeModelState({ home, id: session.id, agent: 'devin', env: {} });
      const credentials = path.join(home, '.local/share/devin/credentials.toml');
      await fs.rm(credentials, { force: true });
      assert.equal((await state()).modelState, 'authentication-required');
      await until(async () => (await request({ action: 'status' })).modelState === 'authentication-required');
      // The ACP child has exited; its parent terminal and model/control sockets must remain usable.
      await delay(100);
      assert.equal(session.child.exitCode, null);
      await assert.rejects(request({ action: 'list', query: '', offset: 0 }), /Sign in required/);
      await assert.rejects(requestNativeControl({ home, id: session.id,
        request: { action: 'send', text: 'must not be queued' } }), /Sign in required/);
      assert.deepEqual(await session.events(), []);
      await fs.rm(path.join(workspace, 'devin-login-required'));
      await fs.mkdir(path.dirname(credentials), { recursive: true });
      await fs.writeFile(credentials, 'windsurf_api_key = "fake-secret"\n');
      await until(async () => (await state()).modelState === 'ready');
      assert.deepEqual(await session.events(), []);
    }
    await fs.writeFile(path.join(workspace, 'devin-login-required'), '');
    const first = await launch();
    await signIn(first);
    const calls = (await fs.readFile(path.join(workspace, 'devin-calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls[0].mcp, ['worker']);
    assert.deepEqual(await first.events(), []);
    const models = request => requestNativeModels({ home, id: first.id, request });
    assert.equal((await models({ action: 'status' })).current, 'model-a');
    assert.equal((await models({ action: 'set', model: 'model-b' })).model, 'model-b');
    await assert.rejects(models({ action: 'set', model: 'model-b', effort: 'high' }), /effort|unsupported/);
    assert.equal((await models({ action: 'set', model: 'model-b', effort: null })).model, 'model-b');
    assert.equal((await models({ action: 'usage' })).usageState, 'unsupported');
    const control = request => requestNativeControl({ home, id: first.id, request });
    assert.equal((await control({ action: 'send', text: 'first' })).submitted, true);
    await until(async () => (await first.events()).some(row => row.type === 'answer'));
    first.child.stdin.write('second\n');
    const events = await until(async () => { const rows = await first.events(); return rows.filter(r => r.type === 'answer').length === 2 && rows; });
    assert.equal(new Set(events.map(row => row.sessionId)).size, 1);
    assert.equal(events.at(-1).text, 'answer:model-b');
    assert.equal(events.at(-1).messageId, events.filter(row => row.type === 'text-delta').at(-1).messageId);
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE|CHILD|OLD/);
    await control({ action: 'send', text: 'wait' });
    await until(async () => (await first.events()).filter(row => row.type === 'prompt').length === 3);
    assert.equal((await control({ action: 'interrupt' })).stoppedConfirmed, false);
    await until(async () => (await first.events()).some(row => row.type === 'cancelled'));
    first.child.stdin.write('/quit\n'); assert.equal(await first.exit, 0);
    const catalog = await listInteractiveSessions({ home, cwd: workspace });
    assert.equal(catalog[0].sessionBinding, '11111111-1111-4111-8111-111111111111');
    const history = await readHistory({ home, cwd: workspace, sessionId: catalog[0].id, before: Date.now() + 1 });
    assert.equal(history.messages.filter(row => row.role === 'assistant').length, 2);
    await fs.writeFile(path.join(workspace, 'devin-login-required'), '');
    const resumed = await launch(catalog[0].id);
    await signIn(resumed);
    const sessionCalls = (await fs.readFile(path.join(workspace, 'devin-calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(sessionCalls.map(row => row.method), ['session/new', 'session/load']);
    assert.equal(sessionCalls[1].params.sessionId, catalog[0].id);
    assert.deepEqual(await resumed.events(), []);
    resumed.child.stdin.write('after resume\n');
    await until(async () => (await resumed.events()).some(row => row.type === 'answer'));
    assert.equal(await fs.readFile(path.join(home, '.config/devin/mcp_config.json'), 'utf8'), original);
    resumed.child.stdin.write('/quit\n'); assert.equal(await resumed.exit, 0);
    await fs.writeFile(path.join(workspace, 'devin-login-required'), '');
    const unauthenticated = await launch();
    await until(async () => (await requestNativeModels({ home, id: unauthenticated.id,
      request: { action: 'status' } })).modelState === 'authentication-required');
    unauthenticated.child.stdin.write('/quit\n'); assert.equal(await unauthenticated.exit, 0);
  });
