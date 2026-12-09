import { createObservationStream, textContent } from '../../observation-stream.mjs';
import { codexThreadTracker } from './thread-tracker.mjs';

export function createCodexObserver(emit) {
  const stream = createObservationStream(emit);
  let turnId = null, last = null;
  const threads = codexThreadTracker();
  const receive = record => {
    if (threads.receive(record)) { turnId = null; last = null; }
    const root = threads.current;
    const p = record.params;
    if (!root || !p || p.threadId !== root) return;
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
      stream.finish({ failed: p.turn.status !== 'completed', cancelled: p.turn.status === 'interrupted',
        messageId: last?.id, text: last?.text });
    }
  };
  receive.client = threads.client;
  return receive;
}
