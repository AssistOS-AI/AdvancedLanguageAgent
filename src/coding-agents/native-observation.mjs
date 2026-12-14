import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { modelSocketPath } from './native-models.mjs';
import { getAgent } from './registry.mjs';

const ID = /^[a-f0-9-]{36}$/u;
const MAX_READ = 1024 * 1024;

export function observationPath(home, id) {
  if (!path.isAbsolute(home || '') || !ID.test(id || '')) throw new TypeError('Invalid native observation.');
  return path.join(home, '.ala-observations', `${id}.jsonl`);
}

// Used inside the same confined home as the native terminal. No raw terminal data, tool output or reasoning
// enters this channel. A cursor is a byte offset; an incomplete append is retained for the next read.
export async function readNativeObservations({ home, id, cursor = null }) {
  const file = observationPath(home, id);
  let handle;
  try {
    handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Invalid observation file.');
    if (cursor === null) {
      const tail = Buffer.alloc(Math.min(MAX_READ, stat.size));
      await handle.read(tail, 0, tail.length, stat.size - tail.length);
      return { cursor: stat.size - tail.length + tail.lastIndexOf(10) + 1, events: [] };
    }
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > stat.size) throw new Error('Invalid observation cursor.');
    const buffer = Buffer.alloc(Math.min(MAX_READ, stat.size - cursor));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, cursor);
    const end = buffer.subarray(0, bytesRead).lastIndexOf(10) + 1;
    if (!end && bytesRead === MAX_READ) throw new Error('Oversized observation record.');
    const events = buffer.subarray(0, end).toString('utf8').split('\n').filter(Boolean).map(JSON.parse);
    return { cursor: cursor + end, events };
  } catch (error) {
    if (error.code === 'ENOENT' && (cursor === null || cursor === 0)) return { cursor: 0, events: [] };
    throw error;
  } finally { await handle?.close(); }
}

export function matchNativeAnswer(events, prompt) {
  let turn = null;
  let candidate = null;
  let result = {};
  for (const event of events) {
    if (event.type === 'prompt') {
      turn = event.text === prompt ? event : null;
      candidate = null;
      result = {};
      continue;
    }
    if (!turn || turn.sessionId !== event.sessionId || turn.turnId !== event.turnId) continue;
    if (event.type === 'error') { result = { error: 'native_agent_error', nativeSessionId: turn.sessionId }; continue; }
    if (event.type === 'candidate') { candidate = event.text; continue; }
    const text = event.type === 'answer' ? event.text : event.type === 'complete' ? candidate : null;
    if (typeof text !== 'string' || !/^(YES|NO)$/iu.test(text.trim())) continue;
    result = { answer: text.trim().toUpperCase(), nativeSessionId: turn.sessionId };
  }
  return result;
}

export async function readNativeAnswer({ home, id, cursor = null, prompt = null, agent = null }) {
  const result = await readNativeObservations({ home, id, cursor });
  if (cursor === null) return { cursor: result.cursor };
  if (typeof prompt !== 'string' || prompt.length > 16384) throw new TypeError('Invalid observed prompt.');
  if (agent) {
    const adapter = await getAgent(agent)?.observation?.();
    if (!adapter) throw new Error('Native observation is unavailable.');
    if (adapter.complete) result.events.push(...await adapter.complete(result.events, { home }));
  }
  return matchNativeAnswer(result.events, prompt);
}

export async function nativeChatCapabilities(agent) {
  const adapter = await getAgent(agent)?.observation?.();
  if (!adapter) throw new TypeError('Unknown coding agent.');
  return { commands: [...Object.entries(adapter.commands || {}).map(([name, nativeCommand]) => ({
    name, nativeCommand, transport: name === 'model' ? 'webchat' : 'terminal',
    ...(name === 'model' ? { persistence: adapter.modelPersistence || 'conversation' } : {})
  })), { name: 'status', nativeCommand: null, transport: 'webchat' }], responseMode: adapter.streaming === true ? 'streaming' : 'completed-turn', history: 'native-session',
  terminalMode: adapter.terminalMode || 'native', simultaneousViews: adapter.terminalMode !== 'simplified',
  sessionControl: adapter.sessionControl || 'terminal' };
}

// Serialized into a private, read-only module mounted in this launch alone.
function writeObservation(file, event) {
  if (!event || !['prompt', 'answer', 'candidate', 'complete', 'error', 'cancelled', 'text-delta', 'text-snapshot'].includes(event.type)
      || !/^[A-Za-z0-9_-]{1,128}$/u.test(event.sessionId || '')
      || !/^[A-Za-z0-9_-]{1,128}$/u.test(event.turnId || '')) return;
  if (event.messageId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/u.test(event.messageId)) return;
  if (['text-delta', 'text-snapshot'].includes(event.type)
      && (!event.messageId || !Number.isSafeInteger(event.sequence) || event.sequence < 1
        || typeof event.text !== 'string')) return;
  if (typeof event.text === 'string' && Buffer.byteLength(event.text) > 65536) return;
  const directory = path.dirname(file);
  fsSync.mkdirSync(directory, { mode: 0o700, recursive: true });
  if (!fsSync.lstatSync(directory).isDirectory() || fsSync.realpathSync(directory) !== directory) return;
  const fd = fsSync.openSync(file, fsSync.constants.O_WRONLY | fsSync.constants.O_CREAT
    | fsSync.constants.O_APPEND | fsSync.constants.O_NOFOLLOW, 0o600);
  try {
    const stat = fsSync.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) return;
    // Refuse unbounded storage. Readers retain their timeout when observation is unavailable.
    if (stat.size > 64 * 1024 * 1024) return;
    fsSync.writeSync(fd, JSON.stringify({ ...event, timestamp: Date.now() }) + '\n');
  } finally { fsSync.closeSync(fd); }
}

export async function prepareNativeObservation({ agent, home, targetHome, id, node = process.execPath, env = {}, surface = 'webchat', cwd = null }) {
  if (!['terminal', 'webchat'].includes(surface)) throw new TypeError('Invalid coding session surface.');
  if (cwd !== null && !path.isAbsolute(cwd)) throw new TypeError('Invalid native working directory.');
  const output = observationPath(targetHome, id);
  const adapter = await getAgent(agent)?.observation?.();
  if (!adapter) throw new Error(`Native observation is unavailable: ${agent}`);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ala-observation-'));
  const cleanup = () => fs.rm(directory, { recursive: true, force: true });
  const target = `/tmp/ala-observation-${id}`;
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  const read = async relative => {
    const handle = await fs.open(path.join(home, relative), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
      .catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!handle) return '';
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_READ) throw new Error('Invalid native hook configuration.');
      return await handle.readFile('utf8');
    } finally { await handle.close(); }
  };
  try {
    const writer = `${target}/writer.mjs`;
    const content = `import fsSync from 'node:fs';\nimport path from 'node:path';\n`
      + `const writeObservation = ${writeObservation.toString()};\n`
      + `export const emit = event => writeObservation(${JSON.stringify(output)}, event);\n`;
    const configure = surface === 'terminal' && adapter.terminalMode === 'simplified' ? adapter.configureNative : adapter.configure;
    if (!configure) throw new Error('Native terminal observation is unavailable.');
    const config = await configure({ home: targetHome, directory: target, writer, read, env, node, cwd,
      command: `${quote(node)} ${quote(`${target}/hook.mjs`)}` });
    const files = [{ target: writer, content },
      { target: `${target}/native-usage.mjs`, content: await fs.readFile(new URL('./native-usage.mjs', import.meta.url), 'utf8') },
      { target: `${target}/native-controls.mjs`, content: await fs.readFile(new URL('./native-controls.mjs', import.meta.url), 'utf8') },
      { target: `${target}/models.mjs`, content: await fs.readFile(new URL('./native-models.mjs', import.meta.url), 'utf8') },
      { target: `${target}/model-channel.mjs`, content: `import { serveModels } from './models.mjs';\nexport const startModels = adapter => serveModels(${JSON.stringify(modelSocketPath(targetHome, id))}, adapter);\n`
        + `export const startUsage = adapter => serveModels(${JSON.stringify(modelSocketPath(targetHome, id).replace(/\.sock$/u, '.usage.sock'))}, adapter);\n` },
      ...config.files];
    const fileMounts = [];
    for (const [index, file] of files.entries()) {
      const source = path.join(directory, String(index));
      await fs.writeFile(source, file.content, { mode: 0o600, flag: 'wx' });
      fileMounts.push({ source, target: file.target });
    }
    return { args: config.args || [], env: config.env || {}, fileMounts,
      commandPrefix: config.commandPrefix || [], runtimeBinaries: [node], cleanup };
  } catch (error) { await cleanup(); throw error; }
}
