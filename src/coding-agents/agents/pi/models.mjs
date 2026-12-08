// Runs in the native extension, using its authenticated registry and session API.
export function installModels(api, startModels) {
  let context, close;
  api.on('session_start', async (_event, ctx) => {
    if (ctx.hasUI === false) return;
    context = ctx;
    if (close) return;
    close = await startModels({
      usage: piUsage,
      persistence: 'agent-default',
      list: () => context.modelRegistry.getAvailable().map(model => ({
        id: `${model.provider}/${model.id}`, label: model.name || model.id, description: model.provider
      })),
      current: () => context.model ? `${context.model.provider}/${context.model.id}` : null,
      busy: () => !context.isIdle(),
      set: async id => {
        const model = context.modelRegistry.getAvailable().find(entry => `${entry.provider}/${entry.id}` === id);
        if (!model || !await api.setModel(model)) throw new Error('The native agent refused this model.');
      }
    });
  });
  api.on('model_select', (_event, ctx) => { context = ctx; });
  api.on('session_shutdown', () => close?.());
}
import { piUsage } from './usage.mjs';

