export async function install(ctx, emit) {
  const pending = new Map();
  const registration = await ctx.session.hook('prompt', async event => {
    const session = await ctx.session.get({ sessionID: event.sessionID });
    if (session.parentID) return;
    const turn = { sessionId: event.sessionID, turnId: event.messageID };
    pending.set(event.sessionID, turn);
    emit({ ...turn, type: 'prompt', text: event.prompt.text });
  });
  const controller = new AbortController();
  const watching = (async () => {
    for await (const event of ctx.event.subscribe({ signal: controller.signal,
      types: ['session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted'] })) {
      const turn = pending.get(event.data?.sessionID);
      if (!turn) continue;
      // An interruption of the previous execution can arrive after the next prompt has been admitted.
      if (event.type === 'session.execution.interrupted') continue;
      if (event.type === 'session.execution.failed') { emit({ ...turn, type: 'error' }); continue; }
      const messages = await ctx.session.context({ sessionID: turn.sessionId });
      const index = messages.findIndex(message => message.id === turn.turnId);
      if (index < 0 || messages.slice(index + 1).some(message => message.type === 'user')) continue;
      const last = messages.at(-1);
      if (last?.type !== 'assistant' || !last.time?.completed) continue;
      if (last.error) emit({ ...turn, type: 'error' });
      else emit({ ...turn, type: 'answer',
        text: last.content.filter(part => part.type === 'text').map(part => part.text).join('') });
      pending.delete(turn.sessionId);
    }
  })();
  watching.catch(() => { for (const turn of pending.values()) emit({ ...turn, type: 'error' }); });
  return async () => { controller.abort(); await registration.dispose(); await watching.catch(() => {}); };
}

export async function configure({ directory, writer, env }) {
  const target = `${directory}/plugin/index.js`;
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
  const content = `import { emit } from ${JSON.stringify(writer)};\n`
    + `const install = ${install.toString()};\n`
    + `export default { id: 'ala-native-observation', setup: ctx => install(ctx, emit) };\n`;
  return { env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config,
    plugins: [...(config.plugins || []), `${directory}/plugin`] }) }, files: [{ target, content }] };
}
