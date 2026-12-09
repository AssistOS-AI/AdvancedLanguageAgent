import { piModelDetails } from './model-details.mjs';
// Runs in the native extension, using its authenticated registry and session API.
export function installModels(api, startModels) {
  let context, close, defaultEffort;
  api.on('session_start', async (_event, ctx) => {
    if (ctx.hasUI === false) return;
    context = ctx;
    defaultEffort ??= api.getThinkingLevel?.();
    if (close) return;
    close = await startModels({
      usage: piUsage,
      persistence: 'agent-default',
      list: () => context.modelRegistry.getAvailable().map(model => ({
        ...piModelDetails(model), id: `${model.provider}/${model.id}`, description: model.provider,
        efforts: typeof api.setThinkingLevel === 'function' ? piModelDetails(model).efforts : []
      })),
      current: () => context.model ? `${context.model.provider}/${context.model.id}` : null,
      effort: () => api.getThinkingLevel?.(),
      busy: () => !context.isIdle(),
      set: async (id, effort) => {
        const model = context.modelRegistry.getAvailable().find(entry => `${entry.provider}/${entry.id}` === id);
        if (!model || !await api.setModel(model)) throw new Error('The native agent refused this model.');
        const level = effort === null ? defaultEffort : effort;
        if (level != null && typeof api.setThinkingLevel === 'function') {
          await api.setThinkingLevel(level);
          if (effort != null && api.getThinkingLevel?.() !== effort) throw new Error('The native agent refused this effort.');
        }
      }
    });
  });
  api.on('model_select', (_event, ctx) => { context = ctx; });
  api.on('session_shutdown', () => close?.());
}
import { piUsage } from './usage.mjs';

