// Shared, bounded journal semantics. Native wire formats belong to agent modules.
export const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
export const textContent = blocks => Array.isArray(blocks)
  ? blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('') : '';

export function createObservationStream(emit) {
  let turn = null;
  const messages = new Map();
  return {
    get turn() { return turn; },
    start(sessionId, turnId, text) {
      if (!validId(sessionId) || !validId(turnId) || typeof text !== 'string') return;
      if (turn?.sessionId === sessionId && turn.turnId === turnId) return;
      turn = { sessionId, turnId }; messages.clear();
      emit({ ...turn, type: 'prompt', text });
    },
    matches(sessionId, turnId) { return turn?.sessionId === sessionId && turn.turnId === turnId; },
    text(messageId, text, snapshot = false) {
      if (!turn || !validId(messageId) || typeof text !== 'string') return;
      const previous = messages.get(messageId) || { text: '', sequence: 0 };
      const next = snapshot ? text : previous.text + text;
      if (Buffer.byteLength(next) > 65536 || (!messages.has(messageId) && messages.size >= 200)) return;
      if (next === previous.text && messages.has(messageId)) return;
      const sequence = previous.sequence + 1;
      messages.set(messageId, { text: next, sequence });
      emit({ ...turn, type: snapshot ? 'text-snapshot' : 'text-delta', messageId, sequence, text });
    },
    finish({ text, messageId, failed = false, cancelled = false } = {}) {
      if (!turn) return;
      if (cancelled) emit({ ...turn, type: 'cancelled' });
      else if (failed || typeof text !== 'string' || Buffer.byteLength(text) > 65536) emit({ ...turn, type: 'error' });
      else if (typeof text === 'string') emit({ ...turn, type: 'answer', text,
        ...(validId(messageId) ? { messageId } : {}) });
      turn = null; messages.clear();
    }
  };
}
