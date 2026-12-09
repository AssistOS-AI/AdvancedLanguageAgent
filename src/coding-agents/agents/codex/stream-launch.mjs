import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { commandParts, childProcess, jsonLines, manageChildren } from '../../observation-transport.mjs';
import { privateWebSocket } from '../../observation-websocket.mjs';
import { createCodexObserver } from './native-stream.mjs';
import { modelRpc } from '../../model-rpc.mjs';
import { codexModels } from './models.mjs';

export async function launchCodex(argv, emit, startModels) {
  const { binary, args, env } = commandParts(argv);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-native-'));
  const socketPath = path.join(directory, 'rpc.sock');
  const children = [];
  let peer, server, closeModels, rpc;
  const stop = manageChildren(children, () => {
    peer?.close(); server?.close(); void fs.rm(directory, { recursive: true, force: true });
    closeModels?.(); rpc?.close();
  });
  // Server configuration and per-session developer/MCP instructions must match the TUI's.
  const config = [];
  for (let i = 0; i < args.length; i++) if (['-c', '--config'].includes(args[i])) config.push(args[i], args[++i]);
  const backend = childProcess(binary, [...config, 'app-server'], env);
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
    peer.socket.on('close', () => stop());
    backend.stdin.on('drain', () => peer.socket.resume());
    return text => {
      const record = models.client(JSON.parse(text));
      observe.client(record);
      if (!backend.stdin.write(JSON.stringify(record) + '\n')) peer.socket.pause();
    };
  }); } catch (error) { stop(1); throw error; }
  await fs.chmod(socketPath, 0o600);
  if (startModels) closeModels = await startModels(models).catch(error => { stop(1); throw error; });
  const tui = childProcess(binary, ['--remote', `unix://${socketPath}`, ...args], env,
    ['inherit', 'inherit', 'inherit']);
  children.push(tui);
  tui.on('error', () => stop(1)); tui.on('close', code => stop(code || 0));
}
