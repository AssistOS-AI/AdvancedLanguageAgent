import { createObservationStream, textContent } from '../../observation-stream.mjs';

export function createClaudeObserver(emit) {
  const stream = createObservationStream(emit);
  let messageId = null, last = null;
  return {
    start(sessionId, turnId, prompt) { messageId = null; last = null; stream.start(sessionId, turnId, prompt); },
    fail() { stream.finish({ failed: true }); },
    receive(record) {
      if (!stream.turn || record.parent_tool_use_id || record.session_id && record.session_id !== stream.turn.sessionId) return;
      if (record.type === 'stream_event') {
        const event = record.event;
        if (event?.type === 'message_start') messageId = event.message?.id;
        if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
          stream.text(messageId, event.delta.text);
        }
      } else if (record.type === 'assistant' && record.message?.role === 'assistant') {
        last = { id: record.message.id, text: textContent(record.message.content) };
        stream.text(last.id, last.text, true);
      } else if (record.type === 'result') {
        stream.finish({ failed: record.is_error || record.subtype !== 'success',
          messageId: last?.id || messageId, text: typeof record.result === 'string' ? record.result : last?.text });
      }
    }
  };
}
