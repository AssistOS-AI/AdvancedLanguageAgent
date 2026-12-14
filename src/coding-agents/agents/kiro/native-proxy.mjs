import { childProcess, jsonLines, manageChildren } from '../../observation-transport.mjs';
import { createKiroNativeObserver } from './native-observer.mjs';

export function proxyKiroTerminal(emit) {
  const env = { ...process.env }, binary = env.ALA_KIRO_BINARY;
  if (!binary?.startsWith('/')) throw new Error('Missing Kiro terminal executable.');
  delete env.KIRO_KAS_SERVER_PATH; delete env.KIRO_KAS_NODE_PATH; delete env.ALA_KIRO_BINARY;
  const observer = createKiroNativeObserver(emit, { home: env.HOME, cwd: process.cwd(), binding: env.ALA_KIRO_SESSION_BINDING });
  const child = childProcess(binary, ['acp', '--agent-engine=v3', '--auth-method=client', '--workspace-trust=trusted'], env);
  const stop = manageChildren([child], () => { process.stdin.unpipe(); process.stdin.pause(); });
  child.on('error', () => stop(1));
  child.on('close', async code => { try { await observer.flush(); stop(code || 0); } catch { stop(1); } });
  const observe = method => jsonLines(record => {
    observer[method](record);
    void observer.flush().catch(() => stop(1));
  }, () => stop(1));
  process.stdin.on('data', observe('client'));
  child.stdout.on('data', observe('server'));
  // Keep the native protocol intact, including bidirectional authentication and UI extensions.
  process.stdin.pipe(child.stdin); child.stdout.pipe(process.stdout);
}
