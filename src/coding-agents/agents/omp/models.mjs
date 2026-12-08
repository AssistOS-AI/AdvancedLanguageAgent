// Runs in the native extension, using its authenticated registry and session API.
export function installModels(api, startModels) {
  let context, close;
  api.on('session_start', async (_event, ctx) => {
    if (ctx.hasUI === false || ctx.agent?.kind !== 'main') return;
    context = ctx;
    if (close) return;
    close = await startModels({
      usage: () => ompUsage(context),
      list: () => context.modelRegistry.getAvailable().map(model => ({
        id: `${model.provider}/${model.id}`, label: model.name || model.id, description: model.provider
      })),
      current: () => {
        const model = context.models?.current ? context.models.current() : context.model;
        return model ? `${model.provider}/${model.id}` : null;
      },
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
import { ompUsage } from './usage.mjs';

