import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { streamTerminal } from '../src/coding-agents/observation-terminal.mjs';
import { jsonLines, commandParts } from '../src/coding-agents/observation-transport.mjs';
import { registerInteractive, isRegisteredInteractive } from '../src/coding-agents/observation-catalog.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('simplified terminal preserves split UTF-8/paste, serializes queued input and dispatches native stop', async () => {
  const input = new PassThrough(), output = new PassThrough(), prompts = [];
  let release, stops = 0, closed = 0;
  const terminal = streamTerminal({ input, output, close: () => { closed++; }, interrupt: async () => { stops++; },
    submit: text => { prompts.push(text); return new Promise(resolve => { release = resolve; }); } });
  input.write('\x1b'); input.write('[200~Salut\n');
  const bytes = Buffer.from('țară'); input.write(bytes.subarray(0, 1)); input.write(bytes.subarray(1));
  input.write('\x1b[20'); input.write('1~\r');
  await delay(5);
  assert.deepEqual(prompts, ['Salut\nțară']);
  input.write('next prompt\r'); assert.equal(prompts.length, 1);
  input.write('\x1b'); await delay(30); assert.equal(stops, 1);
  release(); await delay(5);
  assert.deepEqual(prompts, ['Salut\nțară', 'next prompt']);
  release(); await delay(5);
  input.write('/quit\r'); assert.equal(closed, 1);
  terminal.close(); assert.equal(closed, 1);
});

test('wire decoder tolerates chunked Unicode, bounds input and reports malformed frames without forwarding them', () => {
  const records = [], errors = [];
  const read = jsonLines(value => records.push(value), error => errors.push(error));
  const bytes = Buffer.from('{"text":"țară"}\n');
  for (const byte of bytes) read(Buffer.from([byte]));
  assert.deepEqual(records, [{ text: 'țară' }]);
  read(Buffer.from('not json\n')); read(Buffer.from('{}\n'));
  assert.equal(errors.length, 1); assert.equal(records.length, 1);
  const large = jsonLines(() => assert.fail('oversized record'), error => errors.push(error));
  large(Buffer.alloc(8 * 1024 * 1024 + 1, 120)); assert.equal(errors.length, 2);
  const command = commandParts(['/usr/bin/env', 'CUSTOM=value', '/usr/bin/env', 'SECOND=ok', '/bin/native', '--resume', 'id']);
  assert.equal(command.binary, '/bin/native'); assert.equal(command.env.CUSTOM, 'value');
  assert.equal(command.env.SECOND, 'ok'); assert.deepEqual(command.args, ['--resume', 'id']);
});

test('bridge catalog is folder-scoped and refuses linked targets before truncating them', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-catalog-test-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await registerInteractive(home, 'example', 'session', '/project');
  assert.equal(await isRegisteredInteractive(home, 'example', 'session', '/project'), true);
  assert.equal(await isRegisteredInteractive(home, 'example', 'session', '/other'), false);
  const file = path.join(home, '.ala-observations/interactive/example/session.json');
  const saved = await fs.readFile(file, 'utf8');
  await fs.link(file, path.join(home, 'linked'));
  await assert.rejects(registerInteractive(home, 'example', 'session', '/other'), /Invalid/u);
  assert.equal(await fs.readFile(file, 'utf8'), saved);
});
