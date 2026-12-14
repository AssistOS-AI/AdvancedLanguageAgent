import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { codingAgentLoginFiles, detectCodingAgentLogin } from '../../../src/coding-agents/logins.mjs';

const bundle = (tokens) => ({ version: 1, entries: { 'cli-oidc:v1:tokens': JSON.stringify(tokens) } });

test('Vibe detects its versioned OIDC file without exposing tokens or requiring an API key', async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'ala-vibe-oidc-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = path.join(home, '.vibe');
  await mkdir(directory);
  const env = { HOME: home };
  const file = path.join(directory, 'oidc_tokens.json');
  const detect = () => detectCodingAgentLogin('vibe', { env });
  assert.deepEqual(codingAgentLoginFiles('vibe', { env }), [path.join(directory, '.env'), file]);
  for (const [value, expected] of [
    [bundle({ version: 1, access_token: 'fixture-access', expires_at: 1 }), true],
    [bundle({ version: 1, refresh_token: 'fixture-refresh' }), true],
    [bundle({ version: 1, id_token: 'fixture-id' }), true],
    [bundle({ version: 1, access_token: ' ', refresh_token: null }), false],
    [bundle({ version: 1, access_token: { value: 'wrong-type' } }), false],
    [bundle({ version: 2, access_token: 'future-format' }), false],
    [{ ...bundle({ version: 1, access_token: 'fixture' }), version: 2 }, false],
    [{ version: 1, entries: { 'cli-oidc:v1:tokens': '{broken' } }, false],
    [{ version: 1, entries: { unrelated: JSON.stringify({ access_token: 'fixture' }) } }, false],
    [null, false],
  ]) {
    await writeFile(file, JSON.stringify(value));
    assert.deepEqual(await detect(), { loggedIn: expected, file: expected, env: [] });
  }
  await writeFile(file, '{broken');
  assert.equal((await detect()).loggedIn, false);
  await writeFile(file, ' '.repeat(4 * 1024 * 1024 + 1));
  assert.equal((await detect()).loggedIn, false);
  await rm(file);
  const other = path.join(home, 'custom');
  await mkdir(other);
  await writeFile(path.join(other, 'oidc_tokens.json'), JSON.stringify(bundle({ version: 1, id_token: 'fixture' })));
  await symlink(path.join(other, 'oidc_tokens.json'), file);
  assert.equal((await detect()).loggedIn, false);
  assert.equal((await detectCodingAgentLogin('vibe', { env: { HOME: home, VIBE_HOME: other } })).loggedIn, true);
  await rm(file);
  await mkdir(file);
  assert.equal((await detect()).loggedIn, false);
  await writeFile(path.join(directory, '.env'), 'MISTRAL_API_KEY=fixture-key\n');
  assert.equal((await detect()).loggedIn, true);
});
