import { codexUsage } from './usage.mjs';

export function codexModels(request) {
  const opens = new Set(), turns = new Set();
  let root, model, selected, tuiModel, busy = false;
  return {
    usage: async () => codexUsage(await request('account/rateLimits/read', {})),
    async list() {
      const models = []; let cursor = null;
      do {
        const page = await request('model/list', { cursor, limit: 100 });
        if (!Array.isArray(page.data)) throw new Error('Invalid Codex model catalog.');
        models.push(...page.data.map(row => ({ id: row.model || row.id, label: row.displayName, description: row.description })));
        if (page.nextCursor && page.nextCursor === cursor || models.length > 10000) throw new Error('Invalid Codex model cursor.');
        cursor = page.nextCursor;
      } while (cursor);
      return models;
    },
    current: () => model,
    busy: () => busy,
    async set(id) {
      // App-server applies model overrides on turn/start. Rejoining a loaded thread does not
      // change its configuration, and a new thread may not have a persisted rollout yet.
      selected = model = id;
      return { pending: true };
    },
    client(record) {
      if (['thread/start', 'thread/resume'].includes(record.method) && record.id !== undefined && opens.size < 100) opens.add(record.id);
      if (record.method === 'turn/start' && record.params?.threadId === root) {
        const nativeModel = record.params.model;
        if (nativeModel && tuiModel && nativeModel !== tuiModel) selected = null;
        tuiModel = nativeModel;
        if (selected) record.params = { ...record.params, model: selected, effort: null };
        busy = true;
        if (record.id !== undefined && turns.size < 100) turns.add(record.id);
      }
      return record;
    },
    receive(record) {
      if (turns.delete(record.id) && record.error) busy = false;
      if (opens.delete(record.id) && record.result?.thread && !record.result.thread.parentThreadId) {
        root = record.result.thread.id; tuiModel = record.result.model; model = selected || tuiModel;
      }
      if (record.params?.threadId !== root) return;
      if (record.method === 'turn/started') busy = true;
      if (record.method === 'turn/completed') busy = false;
      if (record.method === 'thread/settings/updated' && record.params.model) model = record.params.model;
    }
  };
}
