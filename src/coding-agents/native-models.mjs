import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { usageController } from './native-usage.mjs';

const MAX_FRAME = 65536;
export const validModelId = value => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 256 && !/[\s\u0000-\u001f\u007f]/u.test(value);
export function validModelRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (['status', 'usage'].includes(value.action)) return Object.keys(value).join(',') === 'action';
  if (value.action === 'set') return Object.keys(value).sort().join(',') === 'action,model' && validModelId(value.model);
  return value.action === 'list' && Object.keys(value).sort().join(',') === 'action,offset,query'
    && typeof value.query === 'string' && value.query.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(value.query)
    && Number.isSafeInteger(value.offset) && value.offset >= 0 && value.offset <= 10000;
}
export function modelSocketPath(home, id) {
  if (!path.isAbsolute(home || '') || !/^[a-f0-9-]{36}$/u.test(id || '')) throw new Error('Invalid model channel.');
  return path.join(home, '.ala-observations', `${id}.sock`);
}

// The native process owns the catalog and session selection. Only bounded public model fields leave it.
export function modelController(adapter) {
  const usage = usageController(adapter);
  let cache, expires = 0, loading, changing = false;
  const catalog = async () => {
    if (cache && Date.now() < expires) return cache;
    if (!loading) loading = Promise.resolve().then(() => adapter.list()).then(rows => {
      if (!Array.isArray(rows) || rows.length > 10000) throw new Error('Invalid native model catalog.');
      const seen = new Set();
      cache = rows.filter(row => validModelId(row?.id) && !seen.has(row.id) && seen.add(row.id)).map(row => ({
        id: row.id, label: String(row.label || row.id).slice(0, 128), description: String(row.description || '').slice(0, 256)
      }));
      expires = Date.now() + 30000;
      return cache;
    }).finally(() => { loading = null; });
    return loading;
  };
  return async input => {
    if (!validModelRequest(input)) throw new Error('Invalid model request.');
    if (input.action === 'usage') return usage();
    const rows = await catalog();
    if (input.action === 'status') {
      const current = await adapter.current?.();
      return { current: validModelId(current) ? current : null,
        modelState: validModelId(current) ? 'ready' : rows.length ? 'agent-default' : 'unavailable' };
    }
    if (input.action === 'list') {
      const query = input.query.toLowerCase();
      const matching = rows.filter(row => `${row.id} ${row.label} ${row.description}`.toLowerCase().includes(query));
      return { models: matching.slice(input.offset, input.offset + 24),
        nextOffset: input.offset + 24 < matching.length ? input.offset + 24 : null,
        current: await adapter.current?.() || null };
    }
    if (!rows.some(row => row.id === input.model)) throw new Error('Choose a model from the available catalog.');
    if (changing) throw new Error('Another model change is in progress.');
    changing = true;
    try {
      if (await adapter.busy?.()) throw new Error('Wait for the current turn to finish before changing model.');
      const result = await adapter.set(input.model);
      return { model: input.model, ...(result?.pending ? { pending: true } : {}),
        ...(adapter.persistence === 'agent-default' ? { persistence: 'agent-default' } : {}) };
    } finally { changing = false; }
  };
}

// Linux pathname sockets have a short address limit. An open directory also keeps the endpoint
// anchored while a confined caller uses a different mount path for the same home.
async function socketAddress(file) {
  if (process.platform !== 'linux') return { address: file, close: async () => {} };
  const handle = await fs.open(path.dirname(file), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  return { address: `/proc/self/fd/${handle.fd}/${path.basename(file)}`, close: () => handle.close() };
}

export async function serveModels(file, adapter) {
  const directory = path.dirname(file);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (await fs.realpath(directory) !== directory) throw new Error('Invalid model channel directory.');
  const dispatch = modelController(adapter), sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {}); socket.setTimeout(15000, () => socket.destroy());
    let buffer = '', admitted = false;
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      if (admitted) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer) > 4096) { socket.destroy(); return; }
      if (!buffer.includes('\n')) return;
      admitted = true;
      Promise.resolve().then(() => dispatch(JSON.parse(buffer.trim()))).then(
        result => socket.end(JSON.stringify({ ok: true, ...result }) + '\n'),
        error => socket.end(JSON.stringify({ ok: false, message: error.message.slice(0, 512) }) + '\n')
      );
    });
  });
  server.maxConnections = 8;
  const endpoint = await socketAddress(file);
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(endpoint.address, resolve); });
    await fs.chmod(file, 0o600);
  } catch (error) { await endpoint.close(); throw error; }
  server.unref();
  return () => { for (const socket of sockets) socket.destroy(); server.close(() => { void endpoint.close(); }); };
}

export async function requestNativeModels({ home, id, request }) {
  if (!validModelRequest(request)) throw new Error('Invalid model request.');
  let file = modelSocketPath(home, id);
  if (request.action === 'usage') {
    const usageFile = file.replace(/\.sock$/u, '.usage.sock');
    const stat = await fs.lstat(usageFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (stat) {
      if (!stat.isSocket()) throw new Error('Invalid usage channel.');
      file = usageFile;
    }
  }
  const directory = path.dirname(file);
  if (await fs.realpath(directory) !== directory || !(await fs.lstat(file)).isSocket()) throw new Error('Invalid model channel.');
  const endpoint = await socketAddress(file);
  try { return await new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint.address);
    let buffer = '', complete = false;
    const fail = error => { socket.destroy(); reject(error); };
    socket.setEncoding('utf8');
    socket.setTimeout(16000, () => fail(new Error('Model request timed out. Check the session before retrying.')));
    socket.once('error', () => fail(new Error('Model controls are unavailable. Reopen this coding session.')));
    socket.once('connect', () => socket.write(JSON.stringify(request) + '\n'));
    socket.on('data', chunk => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_FRAME) return fail(new Error('Model response too large.'));
      if (!buffer.includes('\n')) return;
      try {
        const result = JSON.parse(buffer.trim()); complete = true; socket.destroy();
        if (result.ok !== true) reject(new Error(result.message || 'Model request failed.'));
        else resolve(result);
      } catch { fail(new Error('Invalid model response.')); }
    });
    socket.once('close', () => { if (!complete) reject(new Error('Model channel closed before confirmation.')); });
  }); } finally { await endpoint.close(); }
}
