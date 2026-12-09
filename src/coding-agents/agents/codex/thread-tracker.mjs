// The TUI also starts hidden root threads for titles and recaps. Track only
// persistent user conversations, using native metadata rather than prompt text.
const auxiliary = value => value?.ephemeral === true || Boolean(value?.parentThreadId
  || value?.source?.subAgent || value?.source?.feature
  || value?.threadSource?.subAgent || value?.threadSource?.feature);

export function codexThreadTracker() {
  const opens = new Set();
  let current;
  return {
    get current() { return current; },
    client(record) {
      if (['thread/start', 'thread/resume'].includes(record.method)
        && record.id !== undefined && !auxiliary(record.params) && opens.size < 100) opens.add(record.id);
    },
    receive(record) {
      if (!opens.delete(record.id)) return false;
      const thread = record.result?.thread;
      if (record.error || !thread?.id || auxiliary(thread)) return false;
      current = thread.id;
      return true;
    }
  };
}
