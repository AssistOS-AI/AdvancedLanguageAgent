import { observationFiles } from '../../observation-files.mjs';
import { openCodeModels } from './models.mjs';
export const streaming = true;
export const commands = { model: '/models', login: '/connect' };

export async function install(ctx, emit, startModels) {
  const models = startModels && ctx.location?.directory === process.cwd() ? openCodeModels(ctx) : null;
  const closeModels = models ? await startModels(models) : null;
  const pending = new Map();
  const registration = await ctx.session.hook('prompt', async event => {
    await models?.prompt(event);
    const session = await ctx.session.get({ sessionID: event.sessionID });
    if (session.parentID) return;
    const turn = { sessionId: event.sessionID, turnId: event.messageID };
    pending.set(event.sessionID, { ...turn, sequences: new Map() });
    emit({ ...turn, type: 'prompt', text: event.prompt.text });
  });
  const controller = new AbortController();
  const watching = (async () => {
    for await (const event of ctx.event.subscribe({ signal: controller.signal,
      types: ['session.created', 'session.viewed', 'tui.session.select', 'session.text.delta', 'session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted'] })) {
      await models?.receive(event);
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
      if (event.type === 'session.execution.interrupted') continue;
      if (event.type === 'session.execution.failed') {
        emit({ ...base, type: 'error' }); pending.delete(turn.sessionId); continue;
      }
      const messages = await ctx.session.context({ sessionID: turn.sessionId });
      const index = messages.findIndex(message => message.id === turn.turnId);
      if (index < 0 || messages.slice(index + 1).some(message => message.type === 'user')) continue;
      const last = messages.at(-1);
      if (last?.type !== 'assistant' || !last.time?.completed) continue;
      if (last.error) emit({ ...base, type: 'error' });
      else emit({ ...base, type: 'answer', messageId: last.id,
        text: last.content.filter(part => part.type === 'text').map(part => part.text).join('') });
      pending.delete(turn.sessionId);
    }
  })();
  watching.catch(() => { for (const turn of pending.values()) emit({ ...turn, type: 'error' }); });
  return async () => { closeModels?.(); controller.abort(); await registration.dispose(); await watching.catch(() => {}); };
}

export async function configure({ directory, writer, env }) {
  const target = `${directory}/plugin/index.js`;
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
  const content = `import { emit } from ${JSON.stringify(writer)};\n`
    + `import { startModels } from '../model-channel.mjs';\nimport { openCodeModels } from '../agent-models.mjs';\n`
    + `const install = ${install.toString()};\n`
    + `export default { id: 'ala-native-observation', setup: ctx => install(ctx, emit, startModels) };\n`;
  const usageContent = `import { startUsage } from '../model-channel.mjs';\n`
    + `import { installUsage } from '../usage.mjs';\n`
    + `export default { id: 'ala-native-usage', setup: ctx => installUsage(ctx, startUsage) };\n`;
  return { env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config,
    plugins: [...(config.plugins || []), `${directory}/plugin`] }) }, files: [
    { target, content }, { target: `${directory}/plugin/tui.js`, content: usageContent },
    ...await observationFiles(directory, { 'usage.mjs': new URL('./usage.mjs', import.meta.url),
    'agent-models.mjs': new URL('./models.mjs', import.meta.url) })] };
}
