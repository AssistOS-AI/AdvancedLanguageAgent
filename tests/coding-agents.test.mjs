import test from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildCodexArguments,
  createCodexEventParser,
  createCodexStderrParser,
  parseCodexOutput
} from '../src/coding-agents/agents/codex/runner.mjs';
import { discoverCodingAgents } from '../src/coding-agents/discovery.mjs';
import { parseOpenCodeModels } from '../src/coding-agents/agents/opencode/runner.mjs';
import { openCodeEnvironment } from '../src/coding-agents/agents/opencode/server.mjs';
import { buildPiArguments, createPiEventParser, parsePiModels, parsePiOutput } from '../src/coding-agents/agents/pi/runner.mjs';
import { requireSandbox, runProcess } from '../src/coding-agents/process.mjs';
import { createCodingAgentService } from '../src/coding-agents/service.mjs';
import { sandboxLabel } from '../src/coding-agents/sandbox-backend.mjs';
import { createRuntime } from '../src/runtime.mjs';
import { agentFreeEnvironment, captureStream, liveSandboxSkip, withTemporaryRoot } from './helpers.mjs';

const liveSkip = await liveSandboxSkip();

// Services without a workspace create one in ALA's temporary root and keep it; these tests point that root at a
// fixture, which is removed afterwards.
const inFixtureTemporaryRoot = (fn) => async (context) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ala-retained-')));
  context.after(() => rm(root, { recursive: true, force: true }));
  return withTemporaryRoot(root, () => fn(context));
};

async function executable(root, name, source = '#!/bin/sh\nexit 0\n') {
  const filePath = join(root, name);
  await writeFile(filePath, source);
  await chmod(filePath, 0o700);
  return filePath;
}

test('discovers configured and PATH coding-agent executables in the fixed codex, opencode, pi, omp, claude, vibe, agy order', async (context) => {
  // Discovery reports canonical paths, so the fixture is canonical too (macOS keeps its temporary folder behind /var).
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ala-agent-discovery-')));
  context.after(() => rm(root, { recursive: true, force: true }));
  const codex = await executable(root, 'codex');
  const opencode = await executable(root, 'custom-opencode');
  const agents = await discoverCodingAgents({
    env: { HOME: join(root, 'home'), PATH: root, OPENCODE_BIN: opencode, ALA_CODING_AGENT_PRIORITY: 'pi,opencode' }
  });
  assert.deepEqual(agents.map((agent) => agent.name), ['codex', 'opencode', 'pi', 'omp', 'claude', 'vibe', 'agy', 'kiro', 'devin']);
  assert.equal(agents[0].binary, codex);
  assert.equal(agents[1].binary, opencode);
  assert.equal(agents[2].available, false);
  assert.equal(agents[3].available, false);
});

test('auto selects the configured default agent when installed, otherwise the first available',
  inFixtureTemporaryRoot(async () => {
  const used = [];
  const runner = (name) => async () => { used.push(name); return { outputText: name, continuation: null }; };
  const agents = [{ name: 'codex', available: true, binary: '/fake/codex' }, { name: 'opencode', available: true, binary: '/fake/opencode' },
    { name: 'pi', available: false, binary: null }];
  const runners = { codex: runner('codex'), opencode: runner('opencode'), pi: runner('pi') };
  for (const [defaultAgent, expected] of [['opencode', 'opencode'], ['pi', 'codex'], [null, 'codex']]) {
    const service = createCodingAgentService({ agents, defaultAgent, runners });
    await service.execute('task');
    await service.close();
    assert.equal(used.at(-1), expected);
  }
  const service = createCodingAgentService({ agents, defaultAgent: 'codex', runners });
  service.setDefaultAgent('opencode');
  await service.execute('task');
  assert.equal(used.at(-1), 'opencode');
  assert.equal(await service.execute('explicit', { agent: 'codex' }).catch((error) => error.message), 'Coding-agent session is already pinned to opencode.');
  await service.close();
}));

test('injects streamable MCP servers into the OpenCode in-memory config only', () => {
  const webchatServers = [{ name: 'browser', url: 'http://127.0.0.1:48100/mcp' }];
  const offline = JSON.parse(openCodeEnvironment({}, false, webchatServers).OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(offline.mcp, { browser: { type: 'remote', url: 'http://127.0.0.1:48100/mcp', enabled: true } });
  assert.equal(offline.permission.webfetch, 'deny');
  const web = JSON.parse(openCodeEnvironment({}, true, webchatServers).OPENCODE_CONFIG_CONTENT);
  assert.equal(web.permission.webfetch, undefined);
  assert.equal(web.mcp.browser.url, 'http://127.0.0.1:48100/mcp');
  const inherited = JSON.parse(openCodeEnvironment({
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp: { docs: { type: 'remote', url: 'https://docs.example/mcp', enabled: true } } })
  }, false, [{ name: 'desktop', url: 'http://127.0.0.1:48101/mcp' }]).OPENCODE_CONFIG_CONTENT);
  assert.equal(inherited.mcp.docs.url, 'https://docs.example/mcp');
  assert.equal(inherited.mcp.desktop.type, 'remote');
  assert.deepEqual(JSON.parse(openCodeEnvironment({}, false, []).OPENCODE_CONFIG_CONTENT).mcp, undefined);
});

test('builds and parses native coding-agent protocols', () => {  const defaultCodexArguments = buildCodexArguments({ prompt: 'continue', continuation: { threadId: 'thread-1' } });
  assert.equal(defaultCodexArguments.includes('--model'), false);
  assert.deepEqual(defaultCodexArguments.slice(
    defaultCodexArguments.indexOf('--sandbox'),
    defaultCodexArguments.indexOf('--sandbox') + 2
  ), ['--sandbox', 'danger-full-access']);
  assert.deepEqual(defaultCodexArguments.slice(-5), [
    'resume', '--json', '--skip-git-repo-check', 'thread-1', 'continue'
  ]);
  assert.deepEqual(buildCodexArguments({ prompt: 'run', model: 'gpt-test' }).slice(0, 2), ['--model', 'gpt-test']);
  assert.equal(buildCodexArguments({ prompt: 'research', websearch: true }).includes('--search'), true);
  assert.deepEqual(buildCodexArguments({ prompt: 'offline' }).slice(0, 2), [
    '--config', 'web_search="disabled"'
  ]);
  assert.deepEqual(buildCodexArguments({
    prompt: 'desktop', mcpServers: [{ name: 'desktop', url: 'http://127.0.0.1:8100/mcp' }]
  }).slice(0, 2), ['--config', 'mcp_servers.desktop.url="http://127.0.0.1:8100/mcp"']);
  const codex = parseCodexOutput([
    JSON.stringify({ type: 'thread.started', thread_id: 'thread-1' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } })
  ].join('\n'));
  assert.deepEqual(codex, { outputText: 'done', continuation: { threadId: 'thread-1' } });
  assert.equal(parsePiOutput(JSON.stringify({
    type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'pi' }] }
  })), 'pi');
  assert.deepEqual(buildPiArguments({
    prompt: 'next', sessionId: 'session-1', sessionDir: '/tmp/sessions'
  }).slice(0, 6), ['--mode', 'json', '--session-id', 'session-1', '--session-dir', '/tmp/sessions']);
  assert.deepEqual(buildPiArguments({
    prompt: 'next', sessionId: 'session-1', sessionDir: '/tmp/sessions', model: 'provider/model'
  }).slice(-4), ['--model', 'provider/model', '--approve', 'next']);
  const webPiArguments = buildPiArguments({
    prompt: 'research', sessionId: 'session-1', sessionDir: '/tmp/sessions', websearch: true
  });
  assert.equal(webPiArguments.includes('--extension'), false);
  assert.equal(webPiArguments.includes('--exclude-tools'), false);
  assert.deepEqual(parseOpenCodeModels('\u001b[32mopenai/gpt-test\u001b[0m\nlocal/model'), [
    'openai/gpt-test', 'local/model'
  ]);
  assert.deepEqual(parsePiModels([
    'provider  model  context  max-out  thinking  images',
    'openai    gpt-test  200K  32K      yes       yes'
  ].join('\n')), ['openai/gpt-test']);
});


test('streams supported Codex and Pi events across chunk boundaries', () => {
  const codexText = [];
  const codex = createCodexEventParser({ onText: (text) => codexText.push(text) });
  codex.push(Buffer.from('{"type":"thread.started","thread_id":"thread-stream"}\n{"type":"item.comp'));
  codex.push(Buffer.from('leted","item":{"type":"command_execution","aggregated_output":"checked"}}\n'));
  codex.push(Buffer.from('{"type":"item.completed","item":{"type":"agent_message","text":"done"}}'));
  codex.finish();
  assert.deepEqual(codex.result(), {
    outputText: 'done', continuation: { threadId: 'thread-stream' }
  });
  assert.deepEqual(codexText, ['checked']);

  const intermediateText = [];
  const intermediateCodex = createCodexEventParser({ onText: (text) => intermediateText.push(text) });
  intermediateCodex.push(Buffer.from([
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'I will inspect it.\n' } }),
    JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'inspected\n' } }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'final answer' } })
  ].join('\n')));
  intermediateCodex.finish();
  assert.deepEqual(intermediateText, ['I will inspect it.\n', 'inspected\n']);
  assert.equal(intermediateCodex.result().outputText, 'final answer');

  const stderrText = [];
  const codexStderr = createCodexStderrParser({ onText: (text) => stderrText.push(text) });
  codexStderr.push(Buffer.from('Reading additional input from std'));
  codexStderr.push(Buffer.from('in...\n2026-08-25T12:00:35Z ERROR codex_rollout::list: state db returned stale '));
  codexStderr.push(Buffer.from('rollout path for thread old: /home/ala/.codex/sessions/old.jsonl\nimportant diagnostic\n'));
  codexStderr.finish();
  assert.deepEqual(stderrText, ['important diagnostic\n']);

  const piText = [];
  const pi = createPiEventParser({ onText: (text) => piText.push(text) });
  pi.push(Buffer.from('{"type":"message_start","message":{"role":"assistant"}}\n'));
  pi.push(Buffer.from('{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"hel'));
  pi.push(Buffer.from('lo"}}\n{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hello"}]}}\n'));
  pi.push(Buffer.from('{"type":"tool_execution_update","toolCallId":"one","partialResult":{"content":"abc"}}\n'));
  pi.push(Buffer.from('{"type":"tool_execution_end","toolCallId":"one","result":{"content":"abcd"}}'));
  pi.finish();
  assert.equal(pi.finalText(), 'hello');
  assert.deepEqual(piText, ['hello', '', 'abc', 'd']);
});


test('passes configured models and always enables web search', inFixtureTemporaryRoot(async () => {
  const calls = [];
  const service = createCodingAgentService({
    agents: [{ name: 'codex', available: true, binary: '/fake/codex' }],
    models: { codex: 'gpt-configured' },
    runners: {
      codex: async (input) => {
        calls.push(input);
        return { outputText: 'done', continuation: null };
      }
    }
  });
  await service.execute('first');
  service.setModel('codex', 'gpt-updated');
  await service.execute('second');
  service.setModel('codex', null);
  await service.execute('third');
  assert.equal(calls[0].model, 'gpt-configured');
  assert.equal(calls[1].model, 'gpt-updated');
  assert.equal(calls[2].model, null);
  assert.deepEqual(calls.map((call) => call.websearch), [true, true, true]);
  await service.close();
}));

test('forwards live backend text and terminates an incomplete diagnostic line', inFixtureTemporaryRoot(async () => {
  const visible = [];
  const events = [];
  const service = createCodingAgentService({
    agents: [{ name: 'codex', available: true, binary: '/fake/codex' }],
    eventSink: (event) => events.push(event),
    runners: {
      codex: async ({ onVisibleText }) => {
        onVisibleText('working');
        return { outputText: 'done', continuation: { threadId: 'thread-live' } };
      }
    }
  });
  service.setOutputSink((text) => visible.push(text));
  assert.equal(await service.execute('task'), 'done');
  assert.deepEqual(visible, ['working', '\n']);
  assert.deepEqual(events, [
    { type: 'coding-agent-selected', agent: 'codex', permissionMode: 'full-access' },
    { type: 'coding-agent-message', agent: 'codex', message: 'working', outputKind: 'output', outputComplete: false },
    { type: 'coding-agent-final', agent: 'codex', message: 'done' }
  ]);
  await service.close();
}));

test('forwards cancellation to an active coding-agent process', async () => {
  assert.throws(() => requireSandbox(null), new RegExp(`must run inside the ALA ${sandboxLabel()} sandbox`, 'u'));
  const controller = new AbortController();
  const running = runProcess({
    binary: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    cwd: process.cwd(),
    signal: controller.signal
  });
  setTimeout(() => controller.abort(), 25);
  await assert.rejects(running, { name: 'AbortError' });
});

test('pins continuation to one agent and retains its temporary workspace', inFixtureTemporaryRoot(async () => {
  const calls = [];
  const runners = {
    codex: async (input) => {
      calls.push(input);
      return { outputText: `result-${calls.length}`, continuation: { threadId: 'thread-1' } };
    }
  };
  const service = createCodingAgentService({
    agents: [{ name: 'codex', available: true, binary: '/fake/codex' }],
    runners
  });
  assert.equal(await service.execute('first'), 'result-1');
  assert.equal(await service.execute('second'), 'result-2');
  assert.equal(calls[0].workspace, calls[1].workspace);
  assert.deepEqual(calls[1].continuation, { threadId: 'thread-1' });
  const workspace = calls[0].hostWorkspace;
  await writeFile(join(workspace, 'artifact.txt'), 'retained');
  await service.close();
  assert.equal(await readFile(join(workspace, 'artifact.txt'), 'utf8'), 'retained');
}));

test('does not switch backends after a delegated process fails', inFixtureTemporaryRoot(async () => {
  const service = createCodingAgentService({
    agents: [
      { name: 'codex', available: true, binary: '/fake/codex' },
      { name: 'opencode', available: true, binary: '/fake/opencode' }
    ],
    runners: {
      codex: async () => { throw new Error('failed after launch'); },
      opencode: async () => ({ outputText: 'unexpected', continuation: { sessionId: 'one' } })
    }
  });
  await assert.rejects(() => service.execute('first', { agent: 'codex' }), /failed after launch/);
  await assert.rejects(() => service.execute('second', { agent: 'opencode' }), /pinned to codex/);
  await service.close();
}));

test('ask mode rejects selected Pi before workspace creation or native session mutation without fallback', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ala-pi-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agents = [
    { name: 'pi', available: true, binary: '/fake/pi' },
    { name: 'codex', available: true, binary: '/fake/codex' }
  ];
  let calls = 0;
  const service = createCodingAgentService({
    agents, workspace: root, permissionMode: 'ask-for-approval',
    sessionState: { record: { agent: 'pi' }, save: async () => { calls += 1; } },
    runners: {
      pi: async () => { calls += 1; return { outputText: 'Pi ran', continuation: null }; },
      codex: async () => { calls += 1; return { outputText: 'wrong backend', continuation: null }; }
    }
  });
  t.after(() => service.close());
  await assert.rejects(service.execute('task'), {
    message: 'Pi, OMP, Mistral Vibe, Antigravity CLI, Kiro CLI and Devin CLI support full-access only; select full-access or use Codex, OpenCode or Claude Code.', exitCode: 2
  });
  assert.equal(calls, 0);
  await assert.rejects(access(join(root, '.agents')));
  service.setPermissionMode('full-access');
  assert.equal(await service.execute('task'), 'Pi ran');
  service.setPermissionMode('ask-for-approval');
  await assert.rejects(service.execute('next'), /Pi, OMP, Mistral Vibe, Antigravity CLI, Kiro CLI and Devin CLI support full-access only/);
});

test('service cancellation releases pending approval and interrupts the active native operation', {
  timeout: 2000
}, inFixtureTemporaryRoot(async (t) => {
  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  const events = [];
  let answer;
  const service = createCodingAgentService({
    agents: [{ name: 'codex', available: true, binary: '/fake/codex' }],
    permissionMode: 'ask-for-approval',
    eventSink: (event) => events.push(event),
    runners: { codex: async ({ signal, permissionRequests }) => {
      answer = permissionRequests.request({
        agent: 'codex', method: 'item/commandExecution/requestApproval', title: 'Run', message: 'Write scratch',
        options: [{ id: 'allow', label: 'Allow' }]
      }, { signal });
      ready();
      await new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } }
  });
  t.after(() => service.close());
  service.permissionRequests.setReplyCapability(true);
  const execution = service.execute('task');
  await started;
  service.cancel('host stopped');
  await assert.rejects(execution, { exitCode: 130 });
  assert.equal(await answer, null);
  assert.equal(events.some((event) => event.type === 'coding-agent-final'), false);
  assert.deepEqual(events.at(-1), { type: 'coding-agent-request-resolved', id: answer.id, reason: 'cancelled' });
}));

test('executes a task on the selected coding agent', {
  skip: liveSkip
}, async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'ala-codex-fake-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const binary = await executable(root, 'codex', `#!/bin/sh
printf '%s\n' '{"type":"thread.started","thread_id":"thread-test"}'
printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"delegated"}}'
`);
  const runtime = await createRuntime({
    codingAgents: [{ name: 'codex', available: true, binary }],
    options: { agent: 'codex' },
    // A fixture home: the host's own agent state is never linked into a test sandbox.
    env: await agentFreeEnvironment(join(root, 'home'), { CODEX_HOME: join(root, 'codex-state') }),
    diagnostics: captureStream()
  });
  context.after(() => runtime.close());
  // The workspace ALA creates for a run without --cwd lands in the fixture.
  assert.equal(await withTemporaryRoot(root, () => runtime.execute('perform task')), 'delegated');
});


test('omp lists its chat catalog through omp models --json, whatever its size', async () => {
  const { ompModelDetails, parseOmpModels } = await import('../src/coding-agents/agents/omp/runner.mjs');
  const catalog = { models: [
    { provider: 'mistral', kind: 'chat', id: 'devstral-latest', selector: 'mistral/devstral-latest', name: 'Devstral', reasoning: false, thinking: ['low'] },
    { provider: 'zai', kind: 'chat', id: 'glm-5', selector: 'zai/glm-5', name: 'GLM-5', reasoning: true, thinking: ['low', 'high', 'max', 'bad level'] },
    { provider: 'zai', kind: 'embedding', id: 'embed', selector: 'zai/embed', name: 'Embed' },
    { provider: 'x', id: 'no-selector', reasoning: true }
  ] };
  assert.deepEqual(parseOmpModels(JSON.stringify(catalog)), [
    { id: 'mistral/devstral-latest', label: 'Devstral', efforts: [] },
    { id: 'zai/glm-5', label: 'GLM-5', efforts: ['low', 'high', 'max'] },
    { id: 'x/no-selector', label: 'no-selector', efforts: [] }
  ]);
  assert.deepEqual(ompModelDetails({ provider: 'p', id: 'm' }), { id: 'p/m', label: 'm', efforts: [] });
  const large = { models: Array.from({ length: 6000 }, (_, index) => ({ provider: 'p', kind: 'chat', id: `m${index}`, name: 'x'.repeat(300) })) };
  assert.ok(JSON.stringify(large).length > 1024 * 1024, 'larger than one OMP RPC frame');
  assert.equal(parseOmpModels(JSON.stringify(large)).length, 6000);
  assert.throws(() => parseOmpModels('not json'), /invalid model catalog/u);
  assert.throws(() => parseOmpModels('{"models":7}'), /invalid model catalog/u);
});

test('OMP one-shot arguments carry model, thinking level and the prompt', async () => {
  const { buildOmpArguments } = await import('../src/coding-agents/agents/omp/runner.mjs');
  assert.deepEqual(buildOmpArguments({ prompt: 'work', sessionDir: '/s' }),
    ['--mode', 'json', '--session-dir', '/s', '--auto-approve', '-p', 'work']);
  assert.deepEqual(buildOmpArguments({ prompt: 'work', sessionDir: '/s', model: 'm', effort: 'high' }),
    ['--mode', 'json', '--session-dir', '/s', '--model', 'm', '--thinking', 'high', '--auto-approve', '-p', 'work']);
});


test('native failures emit structured evidence while assistant text and cancellation do not', inFixtureTemporaryRoot(async () => {
  const events = [];
  const service = createCodingAgentService({
    agents: [{ name: 'codex', available: true, binary: '/fake/codex' }],
    eventSink: event => events.push(event),
    runners: { codex: async ({ prompt, onVisibleText }) => {
      onVisibleText('Tool returned HTTP 429 insufficient funds');
      if (prompt === 'success') return { outputText: 'Cannot complete this task: insufficient funds', continuation: {} };
      if (prompt === 'cancel') throw Object.assign(new Error('HTTP 429'), { name: 'AbortError' });
      throw Object.assign(new Error('Expired credential'), { failure: { code: 'unauthorized', httpStatus: 401, secret: 'must not propagate' } });
    } },
  });
  try {
    await service.execute('success');
    assert.equal(events.some(event => event.type === 'coding-agent-failed'), false);
    await assert.rejects(service.execute('cancel'), { name: 'AbortError' });
    assert.equal(events.some(event => event.type === 'coding-agent-failed'), false);
    await assert.rejects(service.execute('fail'), /Expired credential/);
    assert.deepEqual(events.filter(event => event.type === 'coding-agent-failed'), [{
      type: 'coding-agent-failed', agent: 'codex', message: 'Expired credential', failure: { code: 'unauthorized', httpStatus: 401 },
    }]);
  } finally { await service.close(); }
}));


test('Pi family clears recovered failures and retains structured terminal prompt errors', () => {
  const parser = createPiEventParser();
  const emit = event => parser.push(Buffer.from(JSON.stringify(event) + '\n'));
  emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'HTTP 429', content: [] } });
  assert.equal(parser.errorMessage(), 'HTTP 429');
  emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Recovered' }] } });
  assert.equal(parser.errorMessage(), '');
  assert.equal(parser.finalText(), 'Recovered');
  emit({ type: 'prompt_result', status: 'error', error: { message: 'Account refused', httpStatus: 401, code: 'authentication_error' } });
  assert.equal(parser.failure().httpStatus, 401);
  assert.equal(parser.errorMessage(), 'Account refused');
  emit({ type: 'prompt_result', status: 'completed' });
  assert.equal(parser.errorMessage(), '');
  assert.equal(parser.failure(), null);
});
