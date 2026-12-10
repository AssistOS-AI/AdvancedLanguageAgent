import { openCodeControl } from './control.mjs';

// The TUI owns the selected model even before it creates a native session.
export function openCodeModels(ctx, argv = process.argv) {
  const sessionArg = argv.findIndex(arg => arg === '--session' || arg === '-s');
  const modelArg = argv.findIndex(arg => arg === '--model' || arg === '-m');
  const configured = modelArg >= 0 ? argv[modelArg + 1] : null;
  const client = ctx.client, location = ctx.location || ctx.data.location.default();
  const options = () => ({ signal: AbortSignal.timeout(6000) });
  let root = sessionArg >= 0 ? argv[sessionArg + 1] : null, creating, changing = false;
  const reference = (id, effort) => ({ providerID: id.slice(0, id.indexOf('/')), id: id.slice(id.indexOf('/') + 1),
    ...(effort ? { variant: effort } : {}) });
  const readRoot = async () => {
    const id = root || ctx.ui.router.current()?.sessionID;
    if (!id) return null;
    const session = await client.session.get({ sessionID: id }, options());
    if (session.parentID) throw new Error('Controls require the main session.');
    root = id;
    return session;
  };
  const current = async () => {
    const session = await readRoot();
    if (session?.model) return session.model;
    const selected = ctx.ui.model.current();
    if (selected) return { providerID: selected.providerID, id: selected.modelID, variant: selected.variant };
    if (configured) return reference(configured);
    const model = (await client.model.default({ location }, options())).data;
    return model ? { providerID: model.providerID, id: model.id } : null;
  };
  const ensureRoot = async model => {
    if (creating) return creating;
    creating = (async () => {
      const session = await readRoot();
      if (session) return session;
      const created = await client.session.create({ location, model: model || await current() }, options());
      root = created.id;
      ctx.ui.router.navigate({ type: 'session', sessionID: root });
      return created;
    })();
    try { return await creating; } finally { creating = null; }
  };
  const controls = openCodeControl({ client, readRoot, ensureRoot, options, changing: () => changing });
  return {
    control: controls.control,
    async list() {
      const page = await client.model.list({ location, types: ['chat'] }, options());
      return page.data?.filter(row => row.enabled !== false).map(row => ({
        id: `${row.providerID}/${row.id}`, label: row.name || row.id, description: row.providerID,
        efforts: (row.variants || []).map(variant => variant.id)
      }));
    },
    async current() { const model = await current(); return model ? `${model.providerID}/${model.id}` : null; },
    async effort() { return (await current())?.variant || null; },
    busy: controls.busy,
    async set(id, effort) {
      if (!id.includes('/')) throw new Error('Invalid OpenCode model.');
      if (changing) throw new Error('Wait for the current turn to finish.');
      changing = true;
      try {
        if (await controls.busy()) throw new Error('Wait for the current turn to finish.');
        const model = reference(id, effort), session = await ensureRoot(model);
        await client.session.switchModel({ sessionID: session.id, model }, options());
      } finally { changing = false; }
    }
  };
}
