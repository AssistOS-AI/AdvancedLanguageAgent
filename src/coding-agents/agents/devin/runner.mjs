import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { requireSandbox, spawnProcess, runProcess, checkAbort } from '../../process.mjs';
import { SANDBOX_HOME } from '../../paths.mjs';
import { ACP_ARGS, connectDevin, initializeDevin, requireVersion, sessionIdentity, authenticationRequired } from './protocol.mjs';
import { modelState, selectBypass } from './models.mjs';
import { createTurn } from './turn.mjs';
import { devinConfig } from './config.mjs';

export async function openDevin(input, update) {
  requireSandbox(input.sandbox); checkAbort(input.signal);
  const cwd = input.workspace || input.cwd;
  const version = await runProcess({ ...input, cwd, args: ['--version'] });
  requireVersion(version.code === 0 ? version.stdout : '');
  const auth = await runProcess({ ...input, cwd, args: ['auth', 'status'] });
  if (auth.code !== 0 || /Not logged in\./u.test(auth.stdout)) throw authenticationRequired();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-devin-'));
  let connection;
  const abort = () => connection?.close();
  try {
    const configSource = path.join(directory, 'config.json');
    const configRoot = input.sandbox.home ? path.join(input.sandbox.home, '.config')
      : input.env?.XDG_CONFIG_HOME || path.join(input.env?.HOME || os.homedir(), '.config');
    const hostConfig = path.join(configRoot, 'devin/config.json');
    let original = '{}';
    const handle = await fs.open(hostConfig, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      .catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (handle) {
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid Devin configuration file.');
        original = await handle.readFile('utf8');
      } finally { await handle.close(); }
    }
    await fs.writeFile(configSource, JSON.stringify(devinConfig(original)), { mode: 0o600 });
    const fileMounts = [...(input.sandbox.fileMounts || []), { source: configSource, target: `${SANDBOX_HOME}/.config/devin/config.json` }];
    {
      const source = path.join(directory, 'mcp.json');
      await fs.writeFile(source, JSON.stringify({ mcpServers: Object.fromEntries((input.mcpServers || []).map(({ name, url }) =>
        [name, { url }])) }), { mode: 0o600 });
      fileMounts.push({ source, target: `${SANDBOX_HOME}/.config/devin/mcp_config.json` });
    }
    checkAbort(input.signal);
    const child = spawnProcess({ ...input, cwd, args: ACP_ARGS, sandbox: { ...input.sandbox, fileMounts },
      stdio: ['pipe', 'pipe', 'pipe'] });
    connection = connectDevin(child, { update });
    input.signal?.addEventListener('abort', abort, { once: true });
    if (input.signal?.aborted) abort();
    return { connection, async close() {
      input.signal?.removeEventListener('abort', abort); connection.close();
      await fs.rm(directory, { recursive: true, force: true });
    } };
  } catch (error) { connection?.close(); await fs.rm(directory, { recursive: true, force: true }); throw error; }
}

export async function createSession(connection, input) {
  const capabilities = await initializeDevin(connection);
  const resume = input.continuation ? sessionIdentity(input.continuation.sessionId) : null;
  if (resume && !capabilities.loadSession) throw new Error('Devin cannot resume this session.');
  const session = await connection.request(resume ? 'session/load' : 'session/new', {
    ...(resume ? { sessionId: resume } : {}), cwd: input.workspace || input.cwd, mcpServers: [],
    ...(!resume ? { _meta: { 'cognition.ai/persistOnCreate': true } } : {}),
  });
  const id = sessionIdentity(resume || session?.sessionId);
  connection.bind(id); await input.onSession?.({ sessionId: id });
  const state = await selectBypass(connection, id, session);
  const models = modelState(connection, id, state);
  if (input.model) await models.set(input.model, input.effort);
  else if (input.effort) throw new Error('Devin separate effort is unsupported; select a native model variant.');
  return { id, models };
}

export async function run(input) {
  if (input.permissionMode && input.permissionMode !== 'full-access') throw new Error('Devin supports full-access only.');
  let continuation = input.continuation, models;
  const turn = createTurn(input.onVisibleText);
  const opened = await openDevin(input, record => { models?.update(record); turn.receive(record); });
  try {
    const session = await createSession(opened.connection, { ...input, onSession: async next => {
      continuation = next; await input.onSession?.(next);
    } });
    models = session.models; turn.start(session.id);
    input.setMessageHandler?.(async () => { throw new Error('Devin does not support live follow-up input; wait for this turn.'); });
    const result = await opened.connection.request('session/prompt', {
      sessionId: session.id, prompt: [{ type: 'text', text: String(input.prompt ?? '') }],
    }, 0);
    checkAbort(input.signal);
    return { outputText: turn.finish(result), continuation };
  } catch (error) {
    if (input.signal?.aborted) error.name = 'AbortError';
    if (continuation) error.continuation = continuation;
    throw error;
  } finally { input.setMessageHandler?.(null); await opened.close(); }
}

export async function listModels(input) {
  let models;
  const opened = await openDevin(input, record => models?.update(record));
  try { ({ models } = await createSession(opened.connection, input)); return models.list(); }
  finally { await opened.close(); }
}
