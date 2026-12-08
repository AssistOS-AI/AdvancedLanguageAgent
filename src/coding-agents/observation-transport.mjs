import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

// These helpers run only inside the already constructed native-session sandbox.
export function commandParts(argv) {
  const args = [...argv];
  const env = { ...process.env, ALA_NATIVE_STREAM_ACTIVE: '1' };
  while (args[0] === '/usr/bin/env') {
    args.shift();
    while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(args[0] || '')) {
      const value = args.shift(), index = value.indexOf('=');
      env[value.slice(0, index)] = value.slice(index + 1);
    }
  }
  const binary = args.shift();
  if (!binary?.startsWith('/')) throw new Error('Native stream executable must be absolute.');
  return { binary, args, env };
}

export function jsonLines(receive, fail = () => {}) {
  const decoder = new StringDecoder('utf8');
  let buffer = '', broken = false;
  return chunk => {
    if (broken) return;
    buffer += decoder.write(chunk);
    if (Buffer.byteLength(buffer) > 8 * 1024 * 1024) { broken = true; fail(new Error('Native protocol record too large.')); return; }
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      try { receive(JSON.parse(line)); } catch (error) { broken = true; fail(error); return; }
    }
  };
}

export function childProcess(binary, args, env, stdio = ['pipe', 'pipe', 'inherit']) {
  const child = spawn(binary, args, { env, stdio });
  child.stdin?.on('error', () => {});
  return child;
}

export function manageChildren(children, cleanup = () => {}) {
  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    cleanup();
    for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => {
      for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
    }, 1500);
    timer.unref();
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => stop(130));
  return stop;
}

// The proxy forwards bytes unchanged, including requests it does not understand. Only allowlisted text
// events are copied to the journal. Neither credentials nor raw protocol frames are persisted.
export function proxyStdio(command, observe) {
  const child = childProcess(command.binary, command.args, command.env);
  const stop = manageChildren([child], () => { process.stdin.unpipe(); process.stdin.pause(); });
  child.on('error', () => stop(1));
  child.on('close', code => stop(code || 0));
  const read = jsonLines(observe, () => stop(1));
  child.stdout.on('data', read);
  child.stdout.pipe(process.stdout);
  process.stdin.pipe(child.stdin);
  process.stdin.once('end', () => child.stdin.end());
  return child;
}
