import http from 'node:http';
import { createHash } from 'node:crypto';

const LIMIT = 8 * 1024 * 1024;
function frame(opcode, bytes) {
  const header = Buffer.alloc(bytes.length < 126 ? 2 : bytes.length <= 65535 ? 4 : 10);
  header[0] = 0x80 | opcode;
  if (header.length === 2) header[1] = bytes.length;
  else if (header.length === 4) { header[1] = 126; header.writeUInt16BE(bytes.length, 2); }
  else { header[1] = 127; header.writeBigUInt64BE(BigInt(bytes.length), 2); }
  return Buffer.concat([header, bytes]);
}

// One private local TUI connection. No TCP listener, compression or external clients.
export function privateWebSocket(file, connect) {
  let used = false;
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  server.on('upgrade', (req, socket, head) => {
    const key = req.headers['sec-websocket-key'];
    if (used || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket'
        || req.headers['sec-websocket-version'] !== '13'
        || typeof key !== 'string' || Buffer.from(key, 'base64').length !== 16) return socket.destroy();
    used = true;
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buffer = Buffer.alloc(0), fragments = [], size = 0;
    const api = { socket, send: text => socket.write(frame(1, Buffer.from(text))), close: () => socket.destroy() };
    const receive = connect(api);
    const parse = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > LIMIT + 14) return socket.destroy();
      while (buffer.length >= 2) {
        const first = buffer[0], second = buffer[1], opcode = first & 15, fin = Boolean(first & 128);
        if (first & 0x70 || !(second & 128)) return socket.destroy();
        let length = second & 127, offset = 2;
        if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
        else if (length === 127) {
          if (buffer.length < 10) return;
          const value = buffer.readBigUInt64BE(2);
          if (value > BigInt(LIMIT)) return socket.destroy();
          length = Number(value); offset = 10;
        }
        if (length > LIMIT || opcode >= 8 && (!fin || length > 125)) return socket.destroy();
        if (buffer.length < offset + 4 + length) return;
        const mask = buffer.subarray(offset, offset + 4);
        const bytes = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
        for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i % 4];
        buffer = buffer.subarray(offset + 4 + length);
        if (opcode === 8) { socket.end(frame(8, bytes)); return; }
        if (opcode === 9) { socket.write(frame(10, bytes)); continue; }
        if (opcode === 10) continue;
        if (opcode !== 0 && opcode !== 1 || opcode === 0 && !fragments.length
            || opcode === 1 && fragments.length) return socket.destroy();
        size += bytes.length;
        if (size > LIMIT) return socket.destroy();
        fragments.push(bytes);
        if (fin) {
          const text = new TextDecoder('utf-8', { fatal: true });
          try { receive(text.decode(Buffer.concat(fragments))); } catch { socket.destroy(); return; }
          fragments = []; size = 0;
        }
      }
    };
    socket.on('error', () => {});
    socket.on('data', parse);
    if (head.length) parse(head);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(file, () => resolve(server));
  });
}
