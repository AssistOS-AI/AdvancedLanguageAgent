import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareNativeObservation, readNativeObservations } from '../src/coding-agents/native-observation.mjs';
import { buildNativeSessionLaunch } from '../src/coding-agents/native-session.mjs';
import { requestNativeModels, requestNativeControl } from '../src/coding-agents/native-models.mjs';
import { fullAccessPolicy } from '../src/coding-agents/native-interactive.mjs';
import { liveSandboxSkip } from './helpers.mjs';
import { isRegisteredInteractive } from '../src/coding-agents/observation-catalog.mjs';

async function eventually(fn, label) {
  const end = Date.now() + 5000;
  while (Date.now() < end) { const result = await fn(); if (result) return result; await delay(10); }
  throw new Error(`Timed out: ${label}`);
}

async function launchFixture(t, agent, sandbox, nativeArgs = []) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-stream-test-'));
  const home = path.join(root, 'home'), workspace = path.join(root, 'workspace'), id = randomUUID();
  await fs.mkdir(home); await fs.mkdir(workspace);
  const binary = path.join(root, `fake-${agent}`);
  const source = await fs.readFile(new URL('./fixtures/native-stream-cli.mjs', import.meta.url), 'utf8');
  await fs.writeFile(binary, `#!${process.execPath}\n${source}`, { mode: 0o700 });
  const observation = await prepareNativeObservation({ agent, home, targetHome: sandbox ? '/home/ala' : home, id });
  if (agent === 'codex') assert.ok(observation.fileMounts.every(mount => !mount.target.endsWith('/hooks.json')
    && !mount.target.endsWith('/hook.mjs')), 'Codex streaming must not install hooks that require trust review');
  let launch;
  if (sandbox) launch = buildNativeSessionLaunch({ agent, binary, home, workspace, nativeArgs, nativeObservation: observation,
    env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe'] });
  else {
    for (const mount of observation.fileMounts) {
      await fs.mkdir(path.dirname(mount.target), { recursive: true });
      await fs.copyFile(mount.source, mount.target);
    }
    launch = { command: observation.commandPrefix[0], args: [...observation.commandPrefix.slice(1), binary,
      ...fullAccessPolicy(agent).args, ...nativeArgs], options: { cwd: workspace, env: { ...process.env, HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] } };
  }
  const child = spawn(launch.command, launch.args, launch.options);
  let output = '', errors = '';
  child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { errors += chunk; });
  const exit = new Promise(resolve => child.on('close', code => resolve(code)));
  t.after(async () => {
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    await exit; clearTimeout(timer);
    launch.cleanup?.(); await observation.cleanup();
    await fs.rm(`/tmp/ala-observation-${id}`, { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  });
  await eventually(() => {
    assert.equal(child.exitCode, null, errors);
    return output.includes(agent === 'codex' ? 'READY' : '> ');
  }, `${agent} ready: ${errors}`);
  const events = async () => (await readNativeObservations({ home, id, cursor: 0 })).events;
  return { child, events, home, id, workspace, exit, output: () => output, errors: () => errors };
}

for (const sandbox of [false, true]) test(`Codex ${sandbox ? 'sandboxed' : 'local'} remote resume stays idle and preserves terminal failure output`,
  { skip: sandbox ? await liveSandboxSkip() : false }, async t => {
    const fixture = await launchFixture(t, 'codex', sandbox, ['resume', '12345678-1234-1234-1234-123456789abc']);
    assert.match(fixture.output(), /RESUMED/);
    assert.deepEqual(await fixture.events(), [], 'resuming must not submit a prompt');
    const status = await requestNativeModels({ home: fixture.home, id: fixture.id, request: { action: 'status' } });
    assert.equal(status.current, 'model-00');
    assert.equal((await requestNativeControl({ home: fixture.home, id: fixture.id,
      request: { action: 'send', text: 'first prompt after resume' } })).submitted, true);
    await eventually(async () => (await fixture.events()).some(event => event.type === 'answer'), 'resumed response');
    fixture.child.stdin.write('fixture:close-error\n');
    assert.equal(await fixture.exit, 7);
    assert.match(fixture.errors(), /Native startup failure after disconnect/);
  });

for (const sandbox of [false, true]) for (const agent of ['codex', 'claude', 'agy']) {
  test(`${agent} generated ${sandbox ? 'sandboxed' : 'local'} launch streams before final and keeps one session across prompts`,
    { skip: sandbox ? await liveSandboxSkip() : false }, async t => {
      const fixture = await launchFixture(t, agent, sandbox);
      const models = request => requestNativeModels({ home: fixture.home, id: fixture.id, request });
      if (agent === 'codex') {
        assert.equal((await models({ action: 'status' })).current, 'model-00');
        assert.deepEqual(await fixture.events(), [], 'model discovery before the first prompt creates no conversation events');
      }
      const page = await models({ action: 'list', query: '', offset: 0 });
      assert.equal(page.models.length, 24); assert.equal(page.nextOffset, 24);
      assert.equal((await models({ action: 'list', query: 'model-64', offset: 0 })).models.length, 1);
      if (agent === 'agy') await assert.rejects(models({ action: 'set', model: 'model-64', effort: 'high' }), /supported/);
      assert.equal((await models({ action: 'set', model: 'model-64', ...(agent === 'agy' ? {} : { effort: 'high' }) })).model, 'model-64');
      fixture.child.stdin.write('first prompt\n');
      await eventually(() => fixture.errors().includes('MODEL:model-64'), 'native model applied');
      if (agent !== 'agy') await eventually(() => fixture.errors().includes('EFFORT:high'), 'native effort applied');
      const partial = await eventually(async () => {
        const events = await fixture.events(); return events.some(event => event.type === 'text-delta') && events;
      }, 'first delta');
      assert.equal(partial.some(event => event.type === 'answer'), false, 'must arrive before completion');
      await eventually(async () => (await fixture.events()).some(event => event.type === 'answer'), 'final answer');
      await delay(30);
      fixture.child.stdin.write('second prompt\n');
      const completed = await eventually(async () => {
        const events = await fixture.events(); return events.filter(event => event.type === 'answer').length === 2 && events;
      }, 'second answer');
      const prompts = completed.filter(event => event.type === 'prompt');
      assert.deepEqual(prompts.map(event => event.text), ['first prompt', 'second prompt']);
      assert.equal(new Set(prompts.map(event => event.sessionId)).size, 1);
      assert.equal(new Set(prompts.map(event => event.turnId)).size, 2);
      if (agent === 'codex') {
        assert.ok(completed.every(event => event.sessionId !== 'title-helper'), 'hidden title generation stays out of chat');
        assert.equal((await models({ action: 'status' })).current, 'model-64', 'title model cannot replace the selected model');
      }
      for (const prompt of prompts) {
        const turn = completed.filter(event => event.turnId === prompt.turnId);
        assert.deepEqual(turn.filter(event => event.type === 'text-delta').map(event => event.text), ['Hello ', 'world']);
        assert.equal(turn.at(-1).messageId, turn.find(event => event.type === 'text-delta').messageId);
      }
      if (agent !== 'codex') assert.equal(await isRegisteredInteractive(fixture.home, agent,
        prompts[0].sessionId, fixture.workspace), true);
      if (agent !== 'codex') {
        fixture.child.stdin.write('cancel this prompt\n');
        await eventually(async () => (await fixture.events()).filter(event => event.type === 'prompt').length === 3, 'third prompt');
        fixture.child.stdin.write('\x1b');
        await eventually(async () => (await fixture.events()).some(event => event.type === 'error'), 'native cancellation');
        await delay(30);
        fixture.child.stdin.write('after cancellation\n');
        await eventually(async () => (await fixture.events()).filter(event => event.type === 'answer').length === 3, 'continued after cancellation');
      } else {
        const control = request => requestNativeControl({ home: fixture.home, id: fixture.id, request });
        // No more terminal input: send and cancel through the same sandboxed native process.
        assert.equal((await control({ action: 'send', text: 'cancel this prompt' })).submitted, true);
        await eventually(async () => (await fixture.events()).filter(event => event.type === 'prompt').length === 3, 'protocol prompt');
        await assert.rejects(control({ action: 'send', text: 'duplicate while busy' }), /current turn/);
        assert.equal((await control({ action: 'interrupt' })).stoppedConfirmed, true);
        await eventually(async () => (await fixture.events()).some(event => event.type === 'cancelled'), 'confirmed native cancellation');
        assert.equal((await control({ action: 'send', text: 'after cancellation' })).submitted, true);
        await eventually(async () => (await fixture.events()).filter(event => event.type === 'answer').length === 3, 'continued through protocol');
        assert.ok(!(await fixture.events()).some(event => event.type === 'error'));
      }
      assert.equal(fixture.child.exitCode, null, fixture.errors());
    });
}
