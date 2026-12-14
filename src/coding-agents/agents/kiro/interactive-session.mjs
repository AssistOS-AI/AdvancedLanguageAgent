import { childProcess } from '../../observation-transport.mjs';
import { ACP_ARGS, authenticationRequired, connectKiro, initializeKiro, sessionIdentity } from './protocol.mjs';
import { modelState } from './models.mjs';
import { appendHistory } from './history-store.mjs';

// The terminal outlives an unauthenticated ACP child. Status reads retry initialization after sign-in;
// no prompt is queued, and a requested native resume ID is never replaced with a new conversation.
export function interactiveSession(command, { resume, update, failure, signInRequired }) {
  const children = [];
  let active, models, id = resume, pending, closed = false, needsLogin = false, retryAt = 0;
  const connect = async () => {
    const child = childProcess(command.binary, ACP_ARGS, command.env, ['pipe', 'pipe', 'pipe']);
    children.push(child);
    child.once('close', () => { const index = children.indexOf(child); if (index >= 0) children.splice(index, 1); });
    const attempt = { starting: true };
    active = attempt;
    const connection = connectKiro(child, {
      update: record => { if (active === attempt) { models?.update(record); update(record); } },
      failure: error => {
        attempt.error = error;
        if (!closed && active === attempt && !attempt.starting) failure(error);
      },
    });
    attempt.connection = connection;
    try {
      const capabilities = await initializeKiro(connection);
      if (resume && !capabilities.loadSession) throw new Error('Kiro cannot resume this session.');
      const session = await connection.request(resume ? 'session/load' : 'session/new', {
        ...(resume ? { sessionId: resume } : {}), cwd: process.cwd(), mcpServers: [],
      });
      if (closed) return;
      id = sessionIdentity(resume || session?.sessionId); connection.bind(id);
      if (!resume) await appendHistory(command.env.HOME, id, { type: 'session', sessionId: id,
        cwd: process.cwd(), timestamp: Date.now(), sessionBinding: command.env.ALA_KIRO_SESSION_BINDING || null });
      if (closed) return;
      if (attempt.error) throw attempt.error;
      models = modelState(connection, id, session);
      needsLogin = false; attempt.starting = false;
    } catch (error) {
      if (active === attempt) active = null;
      connection.close();
      if (closed) return;
      if (error.code !== 'KIRO_AUTHENTICATION_REQUIRED') { failure(error); throw error; }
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
      if (closed) throw new Error('Kiro session is closed.');
      await initialize();
      if (closed) throw new Error('Kiro session is closed.');
      if (!models) throw authenticationRequired();
    },
    ready() { void initialize().catch(() => {}); return Boolean(models); },
    authenticationRequired: () => needsLogin,
    list: () => models?.list() || [], current: () => models?.current(), effort: () => models?.effort(),
    set: (model, effort) => models.set(model, effort),
    close() { closed = true; const connection = active?.connection; active = null; connection?.close(); },
  };
}
