import { vibeUsage } from './usage.mjs';

export function vibeModels(request) {
  let root, model, effort, busy = false;
  const defaults = new Map();
  const rememberDefaults = config => {
    for (const row of config?.models || []) if (!defaults.has(row.alias)) defaults.set(row.alias, row.thinking);
  };
  const turns = new Set();
  return {
    ready: () => Boolean(root),
    usage: async () => {
      if (!root) throw new Error('Account is still loading.');
      return vibeUsage(await request('account/read', { sessionId: root }));
    },
    async list() {
      const result = await request('config/read', { ...(root ? { sessionId: root } : { cwd: process.cwd() }), refreshModelCatalog: true });
      model = result.config?.activeModel?.alias;
      effort = result.config?.activeModel?.thinking;
      rememberDefaults(result.config);
      return result.config?.models?.filter(row => !row.requires).map(row => ({
        id: row.alias, label: row.displayName || row.name, description: row.source?.name || '',
        efforts: row.thinkingLevels?.some(level => level !== 'off') ? row.thinkingLevels : [], defaultEffort: defaults.get(row.alias)
      }));
    },
    current: () => model,
    effort: () => effort,
    busy: () => busy,
    async set(id, level) {
      if (!root) throw new Error('Vibe is still opening the conversation. Try again shortly.');
      // Reset needs native effort metadata even when no model menu has been opened.
      if (level === null && !defaults.has(id)) {
        rememberDefaults((await request('config/read', { sessionId: root, refreshModelCatalog: true })).config);
      }
      const thinking = level === null ? defaults.get(id) : level;
      const result = await request('config/model/write', { sessionId: root, modelAlias: id, sessionOnly: true,
        ...(thinking != null ? { reasoningEffort: thinking } : {}) });
      if (result.rejected || result.failures?.length) throw new Error('Vibe refused this model.');
      model = id;
      effort = thinking;
    },
    client(record) {
      if (record.method === 'turn/start' && record.params?.sessionId === root) {
        busy = true;
        if (record.id !== undefined && turns.size < 100) turns.add(record.id);
      }
    },
    receive(record) {
      if (turns.delete(record.id) && record.error) busy = false;
      const state = record.result?.state || record.params?.state;
      if (state?.session?.id && !state.session.parentSessionId) {
        root = state.session.id;
        model = state.session.model || model;
        if (Object.hasOwn(state.session, 'reasoningEffort')) effort = state.session.reasoningEffort;
        busy = state.session.status?.type === 'running';
      }
      if (record.params?.sessionId !== root) return;
      if (record.method === 'turn/started') busy = true;
      if (record.method === 'turn/completed') busy = false;
      const active = record.method === 'runtime/updated' ? record.params.runtime?.config?.activeModel
        : record.method === 'config/updated' ? record.params.config?.activeModel : null;
      if (active) { model = active.alias; effort = active.thinking; }
    }
  };
}
