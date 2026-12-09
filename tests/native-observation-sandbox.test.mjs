import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { prepareNativeObservation, readNativeAnswer } from '../src/coding-agents/native-observation.mjs';
import { buildNativeSessionLaunch } from '../src/coding-agents/native-session.mjs';
import { liveSandboxSkip } from './helpers.mjs';

test('native observer runs in the terminal sandbox without modifying existing hook configuration',
  { skip: await liveSandboxSkip() }, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-observer-sandbox-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const home = path.join(root, 'home'), workspace = path.join(root, 'work'), id = randomUUID();
    await fs.mkdir(path.join(home, '.claude'), { recursive: true });
    await fs.mkdir(workspace);
    await fs.writeFile(path.join(home, '.claude/settings.json'), '{"hooks":{}}');
    const nativeObservation = await prepareNativeObservation({ agent: 'claude', home, targetHome: '/home/ala', id });
    t.after(nativeObservation.cleanup);
    const binary = path.join(root, 'fake-agent');
    const input = { session_id: 'main', prompt_id: 'turn', hook_event_name: 'UserPromptSubmit', prompt: 'Done?' };
    const answer = { ...input, hook_event_name: 'Stop', last_assistant_message: 'YES' };
    await fs.writeFile(binary, `#!/bin/sh\n`
      + `printf '%s' '${JSON.stringify(input)}' | '${process.execPath}' /tmp/ala-observation-${id}/hook.mjs\n`
      + `printf '%s' '${JSON.stringify(answer)}' | '${process.execPath}' /tmp/ala-observation-${id}/hook.mjs\n`,
    { mode: 0o700 });
    // This test isolates the hook overlay; native-stream-launch covers the protocol wrapper in Bubblewrap.
    const launch = buildNativeSessionLaunch({ agent: 'claude', binary, home, workspace,
      nativeObservation: { ...nativeObservation, commandPrefix: [] },
      env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe'] });
    t.after(launch.cleanup);
    const child = spawnSync(launch.command, launch.args, launch.options);
    assert.equal(child.status, 0, child.stderr?.toString());
    assert.deepEqual(await readNativeAnswer({ home, id, cursor: 0, prompt: 'Done?' }),
      { answer: 'YES', nativeSessionId: 'main' });
    assert.equal(await fs.readFile(path.join(home, '.claude/settings.json'), 'utf8'), '{"hooks":{}}');
  });
