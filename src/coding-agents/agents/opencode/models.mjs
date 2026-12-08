export function openCodeModels(ctx, argv = process.argv) {
  const sessionArg = argv.findIndex(arg => arg === '--session' || arg === '-s');
  const modelArg = argv.findIndex(arg => arg === '--model' || arg === '-m');
  const configured = modelArg >= 0 ? argv[modelArg + 1] : null;
  let root = sessionArg >= 0 ? argv[sessionArg + 1] : null, selected = null;
  const reference = id => ({ providerID: id.slice(0, id.indexOf('/')), id: id.slice(id.indexOf('/') + 1) });
  const readRoot = async () => {
    if (!root) return null;
    const session = await ctx.session.get({ sessionID: root });
    if (session.parentID) throw new Error('Model controls require the main session.');
    return session;
  };
  return {
    async list() {
      const page = await ctx.model.list({ types: ['chat'] });
      return page.data?.filter(row => row.enabled !== false).map(row => ({
        id: `${row.providerID}/${row.id}`, label: row.name || row.id, description: row.providerID
      }));
    },
    async current() {
      const model = (await readRoot())?.model;
      return model ? `${model.providerID}/${model.id}` : selected || configured;
    },
    async busy() { return root ? Boolean((await ctx.session.active())[root]) : false; },
    async set(id) {
      if (!id.includes('/')) throw new Error('Invalid OpenCode model.');
      if (!await readRoot()) { selected = id; return { pending: true }; }
      await ctx.session.switchModel({ sessionID: root, model: reference(id) }); selected = null;
    },
    async prompt(event) {
      const session = await ctx.session.get({ sessionID: event.sessionID });
      if (session.parentID) return;
      root = event.sessionID;
      if (selected) { await ctx.session.switchModel({ sessionID: root, model: reference(selected) }); selected = null; }
    },
    async receive(event) {
      if (!['session.created', 'session.viewed', 'tui.session.select'].includes(event.type)) return;
      const id = event.data?.sessionID;
      if (!id) return;
      const session = await ctx.session.get({ sessionID: id });
      if (!session.parentID) root = id;
    }
  };
}
