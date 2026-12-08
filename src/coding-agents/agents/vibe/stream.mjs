import { createObservationStream, textContent } from '../../observation-stream.mjs';

// Vibe's public app-server history projection streams JSON patches, including append operations.
// Only root-session message content is retained; effects, callbacks, reasoning and config are ignored.
export function createVibeObserver(emit) {
  const stream = createObservationStream(emit);
  let root = null, lastId = null, watermark = -1;
  const entries = new Map();
  return record => {
    const state = record.result?.state || record.params?.state;
    if (state?.session?.id && !state.session.parentSessionId) {
      if (root !== state.session.id) { root = state.session.id; entries.clear(); watermark = -1; }
    }
    const p = record.params;
    if (!p || !root || p.sessionId !== root) return;
    if (Number.isSafeInteger(p.eventId)) {
      if (p.eventId <= watermark) return;
      watermark = p.eventId;
    }
    if (record.method === 'history/entryAdded') {
      const entry = p.entry;
      if (entry?.sessionId !== root || entry.type !== 'message') return;
      if (entry.role === 'user' && entry.source === 'turn_start') {
        stream.start(root, entry.turnId, textContent(entry.content)); entries.clear(); lastId = null;
      } else if (entry.role === 'assistant' && stream.matches(root, entry.turnId)) {
        if (entries.size >= 200) return;
        const content = entry.content.map(block => block.type === 'text' ? { type: 'text', text: block.text } : null);
        entries.set(entry.id, content); lastId = entry.id;
        stream.text(entry.id, textContent(content), true);
      }
    } else if (record.method === 'history/entryUpdated' && stream.matches(root, p.turnId)) {
      const content = entries.get(p.entryId);
      if (!content || !Array.isArray(p.patch)) return;
      for (const patch of p.patch) {
        if (patch.path === '/outcome' && patch.value?.type === 'discarded') {
          entries.set(p.entryId, []); stream.text(p.entryId, '', true); return;
        }
        const match = /^\/content\/(\d+)\/text$/u.exec(patch.path);
        if (!match || typeof patch.value !== 'string') continue;
        const block = content[Number(match[1])];
        if (block?.type !== 'text') continue;
        const text = patch.op === 'append' ? block.text + patch.value
          : patch.op === 'replace' ? patch.value : block.text;
        if (Buffer.byteLength(text) <= 65536) block.text = text;
      }
      stream.text(p.entryId, textContent(content), true);
    } else if (record.method === 'turn/completed' && stream.matches(root, p.turn?.id)) {
      stream.finish({ failed: p.turn.status !== 'completed', messageId: lastId,
        text: p.turn.finalAnswer ?? textContent(entries.get(lastId)) });
      entries.clear();
    }
  };
}
