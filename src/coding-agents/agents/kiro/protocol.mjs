import { StringDecoder } from 'node:string_decoder';

export const MINIMUM_VERSION = '3.10.2';
export function requireVersion(output) {
  const match = /(?:^|\s)(\d+)\.(\d+)\.(\d+)(?:\s|$)/u.exec(output.trim());
  const parts = match?.slice(1).map(Number);
  if (!parts || (parts[0] - 3 || parts[1] - 10 || parts[2] - 2) < 0) {
    throw new Error(`Kiro CLI >=${MINIMUM_VERSION} with ACP V3 is required; update Kiro or set KIRO_BIN.`);
  }
}
export function sessionIdentity(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(value)) {
    throw new Error('Invalid Kiro session identifier.');
  }
  return value;
}
export const ACP_ARGS = ['acp', '--agent-engine=v3', '--workspace-trust=trusted'];
export const authenticationRequired = () => Object.assign(
  new Error('Sign in required. Run kiro-cli login in this home or use the WebChat sign-in terminal.'),
  { code: 'KIRO_AUTHENTICATION_REQUIRED' }
);

// Only used for a child already inside ALA's sandbox. Kiro executes its own tools; no host filesystem or
// terminal capability is offered. Full-access consent selects only a native one-time allow option.
export function connectKiro(child, { update = () => {}, failure = () => {} } = {}) {
  const pending = new Map(), decoder = new StringDecoder('utf8');
  let serial = 0, buffer = '', broken = null, activeSession = null;
  const fail = error => {
    if (broken) return;
    broken = error;
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    pending.clear(); failure(error);
  };
  const send = record => {
    if (broken) throw broken;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...record }) + '\n');
  };
  const receive = record => {
    if (!record || record.jsonrpc !== '2.0') throw new Error('Invalid Kiro ACP record.');
    if (record.method && record.id !== undefined) {
      if (record.method === 'session/request_permission') {
        const params = record.params;
        const option = params?.sessionId === activeSession && params.options?.find(item =>
          item.kind === 'allow_once' && typeof item.optionId === 'string');
        send({ id: record.id, result: { outcome: option
          ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } } });
      } else send({ id: record.id, error: { code: -32601, message: 'Client capability unavailable.' } });
    } else if (record.id !== undefined) {
      const entry = pending.get(record.id);
      if (!entry) return;
      pending.delete(record.id); clearTimeout(entry.timer);
      if (record.error) {
        // Provider errors can contain private details. Keep a bounded, actionable local error instead.
        const error = new Error(record.error.code === -32000 || record.error.code === -32001
          ? 'Kiro request failed; check the native login and account availability.' : 'Kiro ACP request failed.');
        error.code = record.error.code; entry.reject(error);
      } else entry.resolve(record.result);
    } else update(record);
  };
  child.on('error', fail);
  child.once('close', () => fail(new Error('Kiro ACP process closed.')));
  child.stdin.on('error', fail);
  child.stderr?.resume();
  child.stdout.on('data', chunk => {
    if (broken) return;
    buffer += decoder.write(chunk);
    if (Buffer.byteLength(buffer) > 8 * 1024 * 1024) return fail(new Error('Kiro ACP record exceeds the limit.'));
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      try { receive(JSON.parse(line)); } catch { fail(new Error('Invalid Kiro ACP response.')); return; }
    }
  });
  return {
    bind: id => { activeSession = sessionIdentity(id); },
    notify: (method, params) => send({ method, params }),
    request(method, params, timeout = 30000) {
      if (broken) return Promise.reject(broken);
      return new Promise((resolve, reject) => {
        const id = ++serial;
        const timer = timeout ? setTimeout(() => {
          pending.delete(id); reject(new Error('Kiro ACP request timed out.'));
        }, timeout) : null;
        pending.set(id, { resolve, reject, timer });
        try { send({ id, method, params }); } catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
      });
    },
    close() {
      fail(new Error('Kiro ACP connection closed.'));
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      const timer = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 1500);
      timer.unref(); child.once('close', () => clearTimeout(timer));
    },
  };
}

export async function initializeKiro(connection) {
  const info = await connection.request('initialize', { protocolVersion: 1, clientCapabilities: {},
    clientInfo: { name: 'ala', version: '1' } });
  if (info?.protocolVersion !== 1) throw new Error('Unsupported Kiro ACP protocol.');
  if (!info.agentCapabilities?.loadSession && info.authMethods?.length) {
    throw authenticationRequired();
  }
  return info.agentCapabilities || {};
}
