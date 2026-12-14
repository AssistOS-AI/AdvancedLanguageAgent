import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { requestNativeModels } from '../../../src/coding-agents/native-models.mjs';
import { prepareNativeObservation, readNativeObservations } from '../../../src/coding-agents/native-observation.mjs';

for (const deferred of [false, true]) test(`generated Vibe launcher ${deferred ? 'waits for initialization and' : ''} preserves native stdio and live assistant patches`, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-vibe-proxy-test-')), id = randomUUID();
  const bin = path.join(home, 'bin'); await fs.mkdir(bin);
  const source = await fs.readFile(new URL('../../fixtures/native-stream-cli.mjs', import.meta.url), 'utf8');
  for (const name of ['vibe', 'python', 'vibe-app-server']) {
    await fs.writeFile(path.join(bin, name), `#!${process.execPath}\n${source}`, { mode: 0o700 });
  }
  const prepared = await prepareNativeObservation({ agent: 'vibe', home, targetHome: home, id });
  for (const mount of prepared.fileMounts) {
    await fs.mkdir(path.dirname(mount.target), { recursive: true }); await fs.copyFile(mount.source, mount.target);
  }
  const child = spawn(prepared.commandPrefix[0], [...prepared.commandPrefix.slice(1), path.join(bin, 'vibe')],
    { env: { ...process.env, HOME: home, ALA_TEST_DEFER_VIBE_INIT: deferred ? '1' : '0' }, stdio: ['pipe', 'pipe', 'pipe'] });
  const exit = new Promise(resolve => child.on('close', resolve));
  t.after(async () => {
    child.kill('SIGTERM'); await exit; await prepared.cleanup();
    await fs.rm(`/tmp/ala-observation-${id}`, { recursive: true, force: true });
    await fs.rm(home, { recursive: true, force: true });
  });
  let output = '', errors = '';
  child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { errors += chunk; });
  const eventually = async fn => {
    for (let i = 0; i < 500; i++) { assert.equal(child.exitCode, null, errors); const value = await fn(); if (value) return value; await delay(10); }
    assert.fail(`Vibe proxy timed out: ${errors}`);
  };
  const models = request => requestNativeModels({ home, id, request });
  if (deferred) {
    await eventually(() => errors.includes('STARTING'));
    await eventually(() => fs.stat(path.join(home, '.ala-observations', `${id}.sock`)).catch(() => null));
    for (let attempt = 0; attempt < 3; attempt++) {
      assert.equal((await models({ action: 'status' })).modelState, 'loading');
    }
    assert.equal(errors.includes('PREMATURE_MODEL_REQUEST'), false);
    child.stdin.write(JSON.stringify({ fixture: 'initialize' }) + '\n');
  }
  await eventually(() => errors.includes('READY'));
  assert.deepEqual(await models({ action: 'status' }), { ok: true, current: 'model-0', modelState: 'ready' });
  assert.equal((await models({ action: 'list', query: '', offset: 0 })).models.length, 24);
  assert.equal((await models({ action: 'set', model: 'model-64' })).model, 'model-64');
  await eventually(() => errors.includes('MODEL:model-64'));
  assert.equal(output.includes('ala-model-'), false, 'private model replies must not reach the TUI');
  child.stdin.write(JSON.stringify({ prompt: 'check' }) + '\n');
  const read = async () => (await readNativeObservations({ home, id, cursor: 0 })).events;
  const partial = await eventually(async () => { const events = await read(); return events.some(event => event.type === 'text-snapshot') && events; });
  assert.equal(partial.some(event => event.type === 'answer'), false);
  const final = await eventually(async () => { const events = await read(); return events.some(event => event.type === 'answer') && events; });
  assert.equal(final.at(-1).text, 'Hello world'); assert.equal(final.at(-1).messageId, 'm');
  assert.equal(JSON.stringify(final).includes('secret'), false);
  assert.equal(output.includes('secret'), true, 'native TUI must retain its unmodified protocol');
});
