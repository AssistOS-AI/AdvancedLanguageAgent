import { randomUUID } from 'node:crypto';
import { commandParts, childProcess, jsonLines, manageChildren } from '../../observation-transport.mjs';
import { streamTerminal } from '../../observation-terminal.mjs';
import { registerInteractive } from '../../observation-catalog.mjs';
import { createAgyObserver } from './native-stream.mjs';
import { readAgyUsage } from './usage.mjs';

export function acpArguments(args) {
  let resume = null;
  const native = [];
  for (let i = 0; i < args.length; i++) {
    if (['--conversation', '--resume', '-r'].includes(args[i])) resume = args[++i];
    else native.push(args[i]);
  }
  return { resume, args: ['acp', ...native] };
}

export async function launchAgy(argv, emit, startModels) {
  const command = commandParts(argv);
  const native = acpArguments(command.args);
  const child = childProcess(command.binary, native.args, command.env);
  const pending = new Map();
  let serial = 0, terminal, sessionId, closeModels, model, busy = false;
  const observer = createAgyObserver(event => {
    emit(event); if (event.type === 'text-delta') terminal?.write(event.text);
  });
  const send = record => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...record }) + '\n');
  const request = (method, params, timeout = 15000) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = timeout ? setTimeout(() => { pending.delete(id); reject(new Error('Native request timed out.')); }, timeout) : null;
    pending.set(id, { resolve, reject, timer }); send({ id, method, params });
  });
  const stop = manageChildren([child], () => {
    observer.finish(null, true);
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Native session closed.')); }
    pending.clear(); terminal?.close(); closeModels?.();
  });
  child.on('error', () => stop(1)); child.on('close', code => stop(code || 0));
  child.stdout.on('data', jsonLines(record => {
    if (record.method && record.id !== undefined) {
      // Tools stay in the native agent's sandbox. No client file/terminal capabilities are advertised.
      if (record.method === 'session/request_permission') send({ id: record.id, result: { outcome: { outcome: 'cancelled' } } });
      else send({ id: record.id, error: { code: -32601, message: 'Client capability unavailable.' } });
    } else if (record.id !== undefined) {
      const entry = pending.get(record.id);
      if (!entry) return;
      pending.delete(record.id); clearTimeout(entry.timer);
      if (record.error) entry.reject(new Error(record.error.message || 'Native request failed.'));
      else entry.resolve(record.result);
    } else observer.receive(record);
  }, () => stop(1)));
  try {
    const initialized = await request('initialize', { protocolVersion: 1, clientCapabilities: {},
      clientInfo: { name: 'ala', version: '1' } });
    if (initialized.protocolVersion !== 1) throw new Error('Unsupported native ACP version.');
    if (native.resume && !initialized.agentCapabilities?.loadSession) throw new Error('Native ACP cannot resume this session.');
    const session = await request(native.resume ? 'session/load' : 'session/new', {
      ...(native.resume ? { sessionId: native.resume } : {}), cwd: process.cwd(), mcpServers: []
    }, 30000);
    sessionId = native.resume || session.sessionId;
    if (!/^[A-Za-z0-9_-]{1,128}$/u.test(sessionId || '')) throw new Error('Invalid native session identity.');
    model = session.models?.currentModelId;
    const setModel = async id => { await request('session/set_model', { sessionId, modelId: id }); model = id; };
    if (startModels) closeModels = await startModels({
      usage: () => readAgyUsage(command.binary, command.env),
      list: () => session.models?.availableModels?.map(row => ({ id: row.modelId, label: row.name, description: row.description })),
      set: setModel, current: () => model, busy: () => busy
    });
    terminal = streamTerminal({ close: () => stop(), interrupt: async () => send({ method: 'session/cancel', params: { sessionId } }),
      command: async (value, write) => {
        if (!value.startsWith('/model ')) return false;
        await setModel(value.slice(7).trim());
        write('Model updated.\n'); return true;
      }, submit: async prompt => {
        await registerInteractive(command.env.HOME, 'agy', sessionId, process.cwd());
        observer.start(sessionId, randomUUID(), prompt);
        busy = true;
        try { observer.finish(await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] }, 0)); }
        catch (error) { observer.finish(null, true); throw error; }
        finally { busy = false; }
      } });
  } catch (error) { stop(1); throw error; }
}
