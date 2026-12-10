import { observationFiles } from '../../observation-files.mjs';
export const streaming = true;
export const sessionControl = 'protocol';
export const commands = { model: '/models', login: '/connect' };

export async function install(ctx, emit) {
  const pending = new Map();
  const registration = await ctx.session.hook('prompt', async event => {
    const session = await ctx.session.get({ sessionID: event.sessionID });
    if (session.parentID) return;
    const turn = { sessionId: event.sessionID, turnId: event.messageID };
    pending.set(event.sessionID, { ...turn, admittedAt: Date.now(), sequences: new Map() });
    emit({ ...turn, type: 'prompt', text: event.prompt.text });
  });
  const controller = new AbortController();
  const watching = (async () => {
    for await (const event of ctx.event.subscribe({ signal: controller.signal,
      types: ['session.text.delta', 'session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted'] })) {
      const turn = pending.get(event.data?.sessionID);
      if (!turn) continue;
      const base = { sessionId: turn.sessionId, turnId: turn.turnId };
      if (event.type === 'session.text.delta') {
        const { assistantMessageID: messageId, delta: text } = event.data;
        if (typeof text !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(messageId || '')) continue;
        const sequence = (turn.sequences.get(messageId) || 0) + 1;
        if (!turn.sequences.has(messageId) && turn.sequences.size >= 200) continue;
        turn.sequences.set(messageId, sequence);
        emit({ ...base, type: 'text-delta', messageId, sequence, text });
        continue;
      }
      // An interruption of the previous execution can arrive after the next prompt has been admitted.
      if (event.type === 'session.execution.interrupted') {
        if (!['user', 'shutdown', 'inactivity'].includes(event.data.reason) || event.created < turn.admittedAt) continue;
        emit({ ...base, type: 'cancelled' }); pending.delete(turn.sessionId); continue;
      }
      if (event.type === 'session.execution.failed') {
        emit({ ...base, type: 'error' }); pending.delete(turn.sessionId); continue;
      }
      const messages = await ctx.session.context({ sessionID: turn.sessionId });
      const index = messages.findIndex(message => message.id === turn.turnId);
      if (index < 0 || messages.slice(index + 1).some(message => message.type === 'user')) continue;
      // OpenCode appends an idle record after the assistant on completion.
      // Match the answer within this turn instead of assuming it ends the context.
      const last = messages.slice(index + 1).findLast(message => message.type === 'assistant');
      if (!last?.time?.completed) continue;
      if (last.error) emit({ ...base, type: 'error' });
      else emit({ ...base, type: 'answer', messageId: last.id,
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
  const usageContent = `import { startModels, startUsage } from '../model-channel.mjs';\n`
    + `import { openCodeModels } from '../agent-models.mjs';\n`
    + `import { installUsage } from '../usage.mjs';\n`
    + `export default { id: 'ala-native-controls', async setup(ctx) {\n`
    + `  const closeModels = await startModels(openCodeModels(ctx));\n`
    + `  try { const closeUsage = await installUsage(ctx, startUsage);\n`
    + `    return () => { closeUsage?.(); closeModels(); };\n`
    + `  } catch (error) { closeModels(); throw error; }\n} };\n`;
  return { env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config,
    plugins: [...(config.plugins || []), `${directory}/plugin`] }) }, files: [
    { target, content }, { target: `${directory}/plugin/tui.js`, content: usageContent },
    ...await observationFiles(directory, { 'usage.mjs': new URL('./usage.mjs', import.meta.url),
    'agent-models.mjs': new URL('./models.mjs', import.meta.url),
    'control.mjs': new URL('./control.mjs', import.meta.url) })] };
}
