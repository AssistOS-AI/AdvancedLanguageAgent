import { vibeUsage } from './usage.mjs';

export function vibeModels(request) {
  let root, model, busy = false;
  const turns = new Set();
  return {
    usage: async () => {
      if (!root) throw new Error('Account is still loading.');
      return vibeUsage(await request('account/read', { sessionId: root }));
    },
    async list() {
      const result = await request('config/read', { ...(root ? { sessionId: root } : { cwd: process.cwd() }), refreshModelCatalog: true });
      model = result.config?.activeModel?.alias;
      return result.config?.models?.filter(row => !row.requires).map(row => ({
        id: row.alias, label: row.displayName || row.name, description: row.source?.name || ''
      }));
    },
    current: () => model,
    busy: () => busy,
    async set(id) {
      if (!root) throw new Error('Vibe is still opening the conversation. Try again shortly.');
      const result = await request('config/model/write', { sessionId: root, modelAlias: id, sessionOnly: true });
      if (result.rejected || result.failures?.length) throw new Error('Vibe refused this model.');
      model = id;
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
        busy = state.session.status?.type === 'running';
      }
      if (record.params?.sessionId !== root) return;
      if (record.method === 'turn/started') busy = true;
      if (record.method === 'turn/completed') busy = false;
      if (record.method === 'config/updated' && record.params.config?.activeModel) model = record.params.config.activeModel.alias;
    }
  };
}
