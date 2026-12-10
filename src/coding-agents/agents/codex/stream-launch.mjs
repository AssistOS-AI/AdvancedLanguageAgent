import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { commandParts, childProcess, jsonLines, manageChildren } from '../../observation-transport.mjs';
import { privateWebSocket } from '../../observation-websocket.mjs';
import { createCodexObserver } from './native-stream.mjs';
import { modelRpc } from '../../model-rpc.mjs';
import { codexModels } from './models.mjs';

export function codexNativeArguments(args) {
  const config = [], entries = [];
  const permissions = { '--sandbox': 'sandbox_mode', '-s': 'sandbox_mode',
    '--ask-for-approval': 'approval_policy', '-a': 'approval_policy' };
  let resume = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (['-c', '--config'].includes(arg)) {
      const value = args[++i];
      config.push(arg, value);
      entries.push({ args: [arg, value], permission: /^(?:sandbox_mode|approval_policy)\s*=/u.test(value) });
    } else if (Object.hasOwn(permissions, arg)) {
      const value = args[++i];
      config.push('-c', `${permissions[arg]}=${JSON.stringify(value)}`);
      entries.push({ args: [arg, value], permission: true });
    } else {
      if (arg === 'resume') resume = true;
      entries.push({ args: [arg] });
    }
  }
  // The owned server receives the caller's policy. Remote resume rejects TUI
  // permission overrides and uses the existing thread's server-side policy.
  return { backend: [...config, 'app-server'],
    tui: entries.filter(entry => !resume || !entry.permission).flatMap(entry => entry.args) };
}

export async function launchCodex(argv, emit, startModels) {
  const { binary, args, env } = commandParts(argv);
  const nativeArgs = codexNativeArguments(args);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-native-'));
  const socketPath = path.join(directory, 'rpc.sock');
  const children = [];
  let peer, server, closeModels, rpc;
  const stop = manageChildren(children, () => {
    peer?.close(); server?.close(); void fs.rm(directory, { recursive: true, force: true });
    closeModels?.(); rpc?.close();
  });
  const backend = childProcess(binary, nativeArgs.backend, env);
  children.push(backend);
  backend.on('error', () => stop(1)); backend.on('close', code => stop(code || 0));
  const observe = createCodexObserver(emit);
  rpc = modelRpc(record => backend.stdin.write(JSON.stringify(record) + '\n'));
  const models = codexModels(rpc.request, args);
  backend.stdout.on('data', jsonLines(record => {
    if (rpc.receive(record)) return;
    models.receive(record);
    observe(record);
    if (peer && !peer.send(JSON.stringify(record))) backend.stdout.pause();
  }, () => stop(1)));
  try { server = await privateWebSocket(socketPath, connection => {
    peer = connection;
    peer.socket.on('drain', () => backend.stdout.resume());
    peer.socket.on('close', () => {
      peer = null;
      backend.stdout.resume();
    });
    backend.stdin.on('drain', () => peer?.socket.resume());
    return text => {
      const record = models.client(JSON.parse(text));
      observe.client(record);
      if (!backend.stdin.write(JSON.stringify(record) + '\n')) peer.socket.pause();
    };
  }); } catch (error) { stop(1); throw error; }
  await fs.chmod(socketPath, 0o600);
  if (startModels) closeModels = await startModels(models).catch(error => { stop(1); throw error; });
  // The TUI owns session lifetime, including printing a startup error after it
  // closes its socket. Killing it on socket close loses both error and exit code.
  const tui = childProcess(binary, ['--remote', `unix://${socketPath}`, ...nativeArgs.tui], env,
    ['inherit', 'inherit', 'inherit']);
  children.push(tui);
  tui.on('error', () => stop(1)); tui.on('close', code => stop(code || 0));
}
