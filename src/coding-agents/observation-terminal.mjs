import { StringDecoder } from 'node:string_decoder';

// Small terminal for native protocols without an attachable TUI. Bracketed paste keeps multiline prompts
// intact; WebChat and a human terminal use exactly the same input path and process.
export function streamTerminal({ submit, interrupt, command = async () => false, close,
  input = process.stdin, output = process.stdout }) {
  const decoder = new StringDecoder('utf8');
  let buffer = '', text = '', pasted = false, busy = false, closed = false, escapeTimer, queued = null;
  const write = value => output.write(value.replace(/[\x00-\x08\x0b-\x1f\x7f]/gu, ''));
  const draw = () => output.write('\r\n> ');
  const stop = () => {
    if (closed) return;
    closed = true; clearTimeout(escapeTimer); input.off('data', read); input.pause();
    if (input.isTTY) input.setRawMode(false);
    output.write('\x1b[?2004l\r\n'); close();
  };
  const send = async value => {
    if (!value.trim()) { draw(); return; }
    if (['/quit', '/exit'].includes(value.trim())) return stop();
    if (busy) {
      if (queued === null) { queued = value; write('Queued until the active turn stops.\n'); }
      else write('One message is already queued.\n');
      return;
    }
    busy = true;
    try {
      if (value.startsWith('/')) {
        if (!await command(value, write)) write('Command unavailable. Use /model <id> or /quit.\n');
      } else await submit(value);
    } catch (error) { write(`\n${error.message}\n`); }
    finally {
      busy = false;
      if (!closed && queued !== null) { const next = queued; queued = null; void send(next); }
      else if (!closed) draw();
    }
  };
  const read = chunk => {
    clearTimeout(escapeTimer);
    buffer += decoder.write(chunk);
    while (buffer && !closed) {
      if (buffer === '\x1b') {
        escapeTimer = setTimeout(() => { buffer = ''; if (busy) void interrupt().catch(error => write(error.message)); }, 20);
        return;
      }
      if (buffer.startsWith('\x1b[200~')) { pasted = true; buffer = buffer.slice(6); continue; }
      if (buffer.startsWith('\x1b[201~')) { pasted = false; buffer = buffer.slice(6); continue; }
      if (buffer.startsWith('\x1b[')) {
        const csi = /^\x1b\[[0-9;]*[A-Za-z~]/u.exec(buffer);
        if (!csi && buffer.length < 32) return;
        buffer = buffer.slice(csi?.[0].length || 2); continue;
      }
      const character = String.fromCodePoint(buffer.codePointAt(0)); buffer = buffer.slice(character.length);
      if (character === '\x1b' || character === '\x03') {
        if (busy) void interrupt().catch(error => write(error.message));
        else if (character === '\x03') stop();
        continue;
      }
      if (character === '\x04') { stop(); continue; }
      if (!pasted && (character === '\r' || character === '\n')) {
        const value = text; text = ''; output.write('\r\n'); void send(value); continue;
      }
      if (!pasted && (character === '\x7f' || character === '\b')) {
        text = [...text].slice(0, -1).join(''); output.write('\b \b'); continue;
      }
      if (character === '\t' || character === '\n' || character >= ' ' && character !== '\x7f') {
        if (Buffer.byteLength(text + character) <= 12000) { text += character; write(character); }
      }
    }
  };
  if (input.isTTY) input.setRawMode(true);
  output.write('ALA streaming terminal. Enter sends; Esc stops; /quit exits.\r\n\x1b[?2004h');
  draw(); input.on('data', read); input.once('end', stop); input.resume();
  return { write, close: stop };
}
