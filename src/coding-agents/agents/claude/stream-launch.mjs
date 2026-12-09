import { randomUUID } from 'node:crypto';
import { commandParts, childProcess, jsonLines, manageChildren } from '../../observation-transport.mjs';
import { streamTerminal } from '../../observation-terminal.mjs';
import { registerInteractive } from '../../observation-catalog.mjs';
import { createClaudeObserver } from './native-stream.mjs';
import { claudeUsageAdapter } from './usage.mjs';

export async function launchClaude(argv, emit, startModels) {
  const { binary, args, env } = commandParts(argv);
  const sessionId = args[args.indexOf('--resume') + 1] && args.includes('--resume')
    ? args[args.indexOf('--resume') + 1] : args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : randomUUID();
  if (!args.includes('--resume') && !args.includes('--session-id')) args.push('--session-id', sessionId);
  const child = childProcess(binary, [...args, '-p', '--input-format', 'stream-json', '--output-format',
    'stream-json', '--verbose', '--include-partial-messages'], env);
  let terminal, pending, closeModels, model, effort;
  if (args.includes('--model')) model = args[args.indexOf('--model') + 1];
  if (args.includes('--effort')) effort = args[args.indexOf('--effort') + 1];
  const defaultEffort = effort ?? null;
  const controls = new Map();
  const observer = createClaudeObserver(event => {
    emit(event);
    if (event.type === 'text-delta') terminal?.write(event.text);
  });
  const send = value => child.stdin.write(JSON.stringify(value) + '\n');
  const control = request => new Promise((resolve, reject) => {
    const request_id = randomUUID();
    const timer = setTimeout(() => { controls.delete(request_id); reject(new Error('Native control timed out.')); }, 15000);
    controls.set(request_id, { resolve, reject, timer });
    send({ type: 'control_request', request_id, request });
  });
  const stop = manageChildren([child], () => {
    observer.fail(); pending?.reject(new Error('Native session closed.')); pending = null;
    for (const entry of controls.values()) { clearTimeout(entry.timer); entry.reject(new Error('Native session closed.')); }
    controls.clear(); terminal?.close(); closeModels?.();
  });
  const usage = claudeUsageAdapter(control);
  child.on('error', () => stop(1)); child.on('close', code => stop(code || 0));
  child.stdout.on('data', jsonLines(record => {
    usage.receive(record);
    if (record.type === 'control_response') {
      const entry = controls.get(record.response?.request_id);
      if (entry) {
        controls.delete(record.response.request_id); clearTimeout(entry.timer);
        if (record.response.subtype === 'success') entry.resolve(record.response.response);
        else entry.reject(new Error(record.response.error || 'Native control failed.'));
      }
    } else if (record.type === 'control_request') {
      send({ type: 'control_response', response: { subtype: 'success', request_id: record.request_id,
        response: { behavior: 'deny', message: 'Interactive approvals require the native terminal.' } } });
    } else {
      if (record.type === 'system' && record.subtype === 'init' && record.session_id === sessionId) model = record.model;
      observer.receive(record);
      if (record.type === 'result' && record.session_id === sessionId && !record.parent_tool_use_id) {
        pending?.resolve(); pending = null;
      }
    }
  }, () => stop(1)));
  const initialized = await control({ subtype: 'initialize' }).catch(error => { stop(1); throw error; });
  const setModel = async (id, level) => {
    if (level !== undefined) {
      await control({ subtype: 'apply_flag_settings', settings: { model: id, effortLevel: level ?? defaultEffort } });
      effort = level ?? defaultEffort;
    } else await control({ subtype: 'set_model', model: id });
    model = id;
  };
  if (startModels) closeModels = await startModels({
    usage: () => usage.read(),
    list: () => initialized.models?.map(row => ({ id: row.value, label: row.displayName, description: row.description,
      efforts: row.supportedEffortLevels || [] })),
    set: setModel, current: () => model, effort: () => effort, busy: () => Boolean(pending)
  }).catch(error => { stop(1); throw error; });
  terminal = streamTerminal({ close: () => stop(), interrupt: () => control({ subtype: 'interrupt' }),
    command: async (value, write) => {
      if (!value.startsWith('/model ')) return false;
      await setModel(value.slice(7).trim()); write('Model updated.\n'); return true;
    }, submit: async prompt => {
      await registerInteractive(env.HOME, 'claude', sessionId, process.cwd());
      observer.start(sessionId, randomUUID(), prompt);
      await new Promise((resolve, reject) => {
        pending = { resolve, reject };
        send({ type: 'user', session_id: sessionId, parent_tool_use_id: null,
          message: { role: 'user', content: prompt } });
      });
    } });
}
