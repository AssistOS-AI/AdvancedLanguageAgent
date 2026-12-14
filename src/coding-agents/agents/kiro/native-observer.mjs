import { randomUUID } from 'node:crypto';
import { createObservationStream } from '../../observation-stream.mjs';
import { createTurn } from './turn.mjs';
import { appendHistory } from './history-store.mjs';

// Observe only client-opened root conversations and text addressed to their active turn.
// Raw RPC, authentication, reasoning and tool payloads are never stored.
export function createKiroNativeObserver(emit, { home, cwd, binding = null, append = appendHistory }) {
  const requests = new Map(), sessions = new Map();
  let writing = Promise.resolve();
  const save = (id, row) => { writing = writing.then(() => append(home, id, row)); };
  const identity = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
  return {
    flush: () => writing,
    client(record) {
      if (['session/new', 'session/load'].includes(record.method) && record.id !== undefined) {
        if (requests.size >= 128) throw new Error('Too many pending Kiro session requests.');
        requests.set(record.id, { method: record.method, sessionId: record.params?.sessionId });
      }
      if (record.method !== 'session/prompt' || record.id === undefined) return;
      const sessionId = record.params?.sessionId, session = sessions.get(sessionId);
      if (!session || session.active) return;
      const parts = record.params?.prompt;
      if (!Array.isArray(parts)) return;
      const text = parts.filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
      if (!text || Buffer.byteLength(text) > 65536) return;
      const turnId = randomUUID();
      session.active = turnId;
      session.turn.start(sessionId); session.stream.start(sessionId, turnId, text);
      save(sessionId, { role: 'user', text, id: `${turnId}-user`, timestamp: Date.now() });
      requests.set(record.id, { method: record.method, sessionId });
    },
    server(record) {
      if (record.method === 'session/update') {
        const session = sessions.get(record.params?.sessionId);
        if (session?.active) session.turn.receive(record);
        return;
      }
      if (record.method || record.id === undefined) return;
      const request = requests.get(record.id);
      if (!request) return;
      requests.delete(record.id);
      const sessionId = request.sessionId || record.result?.sessionId;
      if (!identity(sessionId)) return;
      if (['session/new', 'session/load'].includes(request.method)) {
        if (record.error || sessions.has(sessionId)) return;
        if (sessions.size >= 128) throw new Error('Too many Kiro conversations in one terminal.');
        const stream = createObservationStream(emit);
        sessions.set(sessionId, { stream, turn: createTurn((text, meta) => { if (text) stream.text(meta.outputId, text); }) });
        if (request.method === 'session/new') save(sessionId, { type: 'session', sessionId, cwd,
          sessionBinding: binding, timestamp: Date.now() });
        return;
      }
      const session = sessions.get(sessionId);
      if (!session?.active) return;
      try {
        if (record.error) throw new Error('Kiro turn failed.');
        const text = session.turn.finish(record.result);
        save(sessionId, { role: 'assistant', text, id: `${session.active}-assistant`, timestamp: Date.now() });
        session.stream.finish({ text, messageId: session.turn.messageId() });
      } catch (error) { session.stream.finish({ failed: true, cancelled: error.name === 'AbortError' }); }
      finally { session.active = null; }
    },
  };
}
