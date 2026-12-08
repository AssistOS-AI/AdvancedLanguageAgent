import { createObservationStream, textContent } from '../../observation-stream.mjs';

export function createCodexObserver(emit) {
  const stream = createObservationStream(emit);
  let root = null, turnId = null, last = null;
  const opens = new Set();
  const receive = record => {
    // Root identity comes from the TUI's own start/resume response. Child starts are notifications only.
    if (opens.delete(record.id)) {
      const thread = record.result?.thread;
      if (thread?.id && !thread.parentThreadId && !thread.source?.subAgent) root = thread.id;
    }
    const p = record.params;
    if (!p || p.threadId !== root) return;
    if (record.method === 'turn/started') { turnId = p.turn?.id; last = null; }
    if (p.turnId && p.turnId !== turnId) return;
    if (['item/started', 'item/completed'].includes(record.method) && p.item?.type === 'userMessage') {
      stream.start(root, turnId, textContent(p.item.content));
    }
    if (!stream.matches(root, turnId)) return;
    if (record.method === 'item/agentMessage/delta') stream.text(p.itemId, p.delta);
    if (record.method === 'item/completed' && p.item?.type === 'agentMessage') {
      last = p.item; stream.text(last.id, last.text, true);
    }
    if (record.method === 'turn/completed' && p.turn?.id === turnId) {
      stream.finish({ failed: p.turn.status !== 'completed', messageId: last?.id, text: last?.text });
    }
  };
  receive.client = record => {
    if (['thread/start', 'thread/resume'].includes(record.method) && record.id !== undefined && opens.size < 100) {
      opens.add(record.id);
    }
  };
  return receive;
}
