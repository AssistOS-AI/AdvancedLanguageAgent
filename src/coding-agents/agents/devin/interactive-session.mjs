import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { childProcess } from '../../observation-transport.mjs';
import { ACP_ARGS, authenticationRequired, connectDevin, initializeDevin, sessionIdentity } from './protocol.mjs';
import { modelState, selectBypass } from './models.mjs';
import { appendHistory } from './history-store.mjs';

// The terminal outlives an unauthenticated ACP child. Status reads retry initialization after sign-in;
// no prompt is queued, and a requested native resume ID is never replaced with a new conversation.
export function interactiveSession(command, { resume, update, failure, signInRequired }) {
  const children = [];
  let active, models, id = resume, pending, closed = false, needsLogin = false, retryAt = 0;
  const connect = async () => {
    const auth = await promisify(execFile)(command.binary, ['auth', 'status'], { env: command.env, timeout: 10000, maxBuffer: 65536 });
    if (/Not logged in\./u.test(auth.stdout)) {
      if (!needsLogin) signInRequired(authenticationRequired().message);
      needsLogin = true; retryAt = Date.now() + 3000; return;
    }
    const child = childProcess(command.binary, ACP_ARGS, command.env, ['pipe', 'pipe', 'pipe']);
    children.push(child);
    child.once('close', () => { const index = children.indexOf(child); if (index >= 0) children.splice(index, 1); });
    const attempt = { starting: true };
    active = attempt;
    const connection = connectDevin(child, {
      update: record => { if (active === attempt) { models?.update(record); update(record); } },
      failure: error => {
        attempt.error = error;
        if (!closed && active === attempt && !attempt.starting) failure(error);
      },
    });
    attempt.connection = connection;
    try {
      const capabilities = await initializeDevin(connection);
      if (resume && !capabilities.loadSession) throw new Error('Devin cannot resume this session.');
      const session = await connection.request(resume ? 'session/load' : 'session/new', {
        ...(resume ? { sessionId: resume } : {}), cwd: process.cwd(), mcpServers: [],
        ...(!resume ? { _meta: { 'cognition.ai/persistOnCreate': true } } : {}),
      });
      if (closed) return;
      id = sessionIdentity(resume || session?.sessionId); connection.bind(id);
      if (!resume) await appendHistory(command.env.HOME, id, { type: 'session', sessionId: id,
        cwd: process.cwd(), timestamp: Date.now(), sessionBinding: command.env.ALA_DEVIN_SESSION_BINDING || null });
      if (closed) return;
      if (attempt.error) throw attempt.error;
      models = modelState(connection, id, await selectBypass(connection, id, session));
      needsLogin = false; attempt.starting = false;
    } catch (error) {
      if (active === attempt) active = null;
      connection.close();
      if (closed) return;
      if (error.code !== 'DEVIN_AUTHENTICATION_REQUIRED') { failure(error); throw error; }
      if (!needsLogin) signInRequired(error.message);
      needsLogin = true; retryAt = Date.now() + 3000;
    }
  };
  const initialize = () => {
    if (closed || models || Date.now() < retryAt) return Promise.resolve();
    if (!pending) pending = connect().finally(() => { pending = null; });
    return pending;
  };
  return {
    children, initialize,
    get id() { return id; },
    get connection() { return active?.connection; },
    async requireReady() {
      if (closed) throw new Error('Devin session is closed.');
      await initialize();
      if (closed) throw new Error('Devin session is closed.');
      if (!models) throw authenticationRequired();
    },
    ready() { void initialize().catch(() => {}); return Boolean(models); },
    authenticationRequired: () => needsLogin,
    list: () => models?.list() || [], current: () => models?.current(), effort: () => models?.effort(),
    set: (model, effort) => models.set(model, effort),
    close() { closed = true; const connection = active?.connection; active = null; connection?.close(); },
  };
}
