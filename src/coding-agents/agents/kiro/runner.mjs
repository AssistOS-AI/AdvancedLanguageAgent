import { requireSandbox, spawnProcess, runProcess, checkAbort } from '../../process.mjs';
import { ACP_ARGS, connectKiro, initializeKiro, requireVersion, sessionIdentity } from './protocol.mjs';
import { modelState } from './models.mjs';
import { createTurn } from './turn.mjs';

export async function openKiro(input, update) {
  requireSandbox(input.sandbox); checkAbort(input.signal);
  const version = await runProcess({ ...input, cwd: input.workspace || input.cwd, args: ['--version'] });
  requireVersion(version.code === 0 ? version.stdout : '');
  checkAbort(input.signal);
  const child = spawnProcess({ ...input, cwd: input.workspace || input.cwd, args: ACP_ARGS,
    stdio: ['pipe', 'pipe', 'pipe'] });
  const connection = connectKiro(child, { update });
  const abort = () => connection.close();
  input.signal?.addEventListener('abort', abort, { once: true });
  if (input.signal?.aborted) abort();
  return { connection, close() { input.signal?.removeEventListener('abort', abort); connection.close(); } };
}

export async function createSession(connection, input) {
  const capabilities = await initializeKiro(connection);
  const resume = input.continuation ? sessionIdentity(input.continuation.sessionId) : null;
  if (resume && !capabilities.loadSession) throw new Error('Kiro cannot resume this session.');
  const servers = input.mcpServers || [];
  if (servers.length && !capabilities.mcpCapabilities?.http) throw new Error('Kiro does not advertise HTTP MCP support.');
  const session = await connection.request(resume ? 'session/load' : 'session/new', {
    ...(resume ? { sessionId: resume } : {}), cwd: input.workspace || input.cwd,
    mcpServers: servers.map(({ name, url }) => ({ type: 'http', name, url, headers: [] })),
  });
  const id = sessionIdentity(resume || session?.sessionId);
  connection.bind(id);
  await input.onSession?.({ sessionId: id });
  const models = modelState(connection, id, session);
  if (input.model) await models.set(input.model, input.effort ?? undefined);
  else if (input.effort) throw new Error('Kiro effort requires an explicit model.');
  return { id, models, capabilities };
}

export async function run(input) {
  if (input.permissionMode && input.permissionMode !== 'full-access') throw new Error('Kiro supports full-access only.');
  let continuation = input.continuation, models;
  const turn = createTurn(input.onVisibleText || (() => {}));
  const opened = await openKiro(input, record => { models?.update(record); turn.receive(record); });
  try {
    const session = await createSession(opened.connection, { ...input, onSession: async next => {
      continuation = next; await input.onSession?.(next);
    } });
    models = session.models; turn.start(session.id);
    // Mid-turn steering is not part of this adapter. Reject it explicitly, never acknowledge lost input.
    input.setMessageHandler?.(async () => { throw new Error('Kiro does not support live follow-up input; wait for this turn.'); });
    const result = await opened.connection.request('session/prompt', {
      sessionId: session.id, prompt: [{ type: 'text', text: String(input.prompt ?? '') }],
    }, 0);
    checkAbort(input.signal);
    return { outputText: turn.finish(result), continuation };
  } catch (error) {
    if (input.signal?.aborted) error.name = 'AbortError';
    if (continuation) error.continuation = continuation;
    throw error;
  } finally { input.setMessageHandler?.(null); opened.close(); }
}

export async function listModels(input) {
  let models;
  const opened = await openKiro(input, record => models?.update(record));
  try {
    // No inference request is sent. The native session advertises the authenticated catalog and defaults.
    ({ models } = await createSession(opened.connection, input));
    const result = [];
    for (const model of models.list()) {
      checkAbort(input.signal);
      await models.set(model.id);
      result.push(models.list().find(row => row.id === model.id));
    }
    return result;
  } finally { opened.close(); }
}
