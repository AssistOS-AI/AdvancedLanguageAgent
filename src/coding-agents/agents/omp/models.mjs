import { ompModelDetails } from './model-details.mjs';
// Runs in the native extension, using its authenticated registry and session API.
export function installModels(api, startModels) {
  let context, close, defaultEffort;
  api.on('session_start', async (_event, ctx) => {
    if (ctx.hasUI === false || ctx.agent?.kind !== 'main') return;
    context = ctx;
    defaultEffort ??= api.getThinkingLevel?.();
    if (close) return;
    close = await startModels({
      usage: () => ompUsage(context),
      list: () => context.modelRegistry.getAvailable().map(model => ({
        ...ompModelDetails(model), id: `${model.provider}/${model.id}`, description: model.provider,
        efforts: typeof api.setThinkingLevel === 'function' ? ompModelDetails(model).efforts : []
      })),
      current: () => {
        const model = context.models?.current ? context.models.current() : context.model;
        return model ? `${model.provider}/${model.id}` : null;
      },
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
import { ompUsage } from './usage.mjs';

