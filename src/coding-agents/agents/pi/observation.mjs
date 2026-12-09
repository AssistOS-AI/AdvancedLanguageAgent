import { observationFiles } from '../../observation-files.mjs';
export const streaming = true;
export const modelPersistence = 'agent-default';
export const commands = { model: '/model', login: '/login' };

export function install(api, emit, uuid) {
  let turn = null;
  let messageNumber = 0;
  let sequence = 0;
  let answer = null;
  api.on('before_agent_start', (event, ctx) => {
    if (ctx.hasUI === false) return;
    turn = { sessionId: ctx.sessionManager.getSessionId(), turnId: uuid() };
    answer = null;
    messageNumber = 0;
    sequence = 0;
    emit({ ...turn, type: 'prompt', text: event.prompt });
  });
  const current = ctx => turn && !(ctx.hasUI === false)
    && ctx.sessionManager.getSessionId() === turn.sessionId;
  api.on('message_start', (event, ctx) => {
    if (!current(ctx) || event.message?.role !== 'assistant') return;
    messageNumber++;
    sequence = 0;
  });
  api.on('message_update', (event, ctx) => {
    if (!current(ctx) || !messageNumber || event.message?.role !== 'assistant') return;
    const update = event.assistantMessageEvent;
    if (update?.type !== 'text_delta' || typeof update.delta !== 'string') return;
    emit({ ...turn, type: 'text-delta', messageId: `message-${messageNumber}`,
      sequence: ++sequence, text: update.delta });
  });
  api.on('message_end', (event, ctx) => {
    if (!current(ctx) || !messageNumber || event.message?.role !== 'assistant') return;
    const text = event.message.content?.filter(part => part.type === 'text').map(part => part.text).join('');
    if (typeof text === 'string') emit({ ...turn, type: 'text-snapshot', messageId: `message-${messageNumber}`,
      sequence: ++sequence, text });
  });
  api.on('agent_end', (event, ctx) => {
    if (!turn || ctx.sessionManager.getSessionId() !== turn.sessionId) return;
    answer = [...event.messages].reverse().find(message => message.role === 'assistant');
  });
  api.on('agent_settled', (event, ctx) => {
    if (!turn || event.aborted || ctx.sessionManager.getSessionId() !== turn.sessionId || !answer) return;
    const text = answer.content?.filter(part => part.type === 'text').map(part => part.text).join('');
    if (answer.stopReason === 'error') emit({ ...turn, type: 'error' });
    else if (answer.stopReason !== 'aborted' && answer.stopReason !== 'toolUse') {
      emit({ ...turn, type: 'answer', text, ...(messageNumber ? { messageId: `message-${messageNumber}` } : {}) });
    }
    turn = null;
  });
}

export async function configure({ directory, writer }) {
  const target = `${directory}/extension.mjs`;
  const content = `import { emit } from ${JSON.stringify(writer)};\nimport { randomUUID } from 'node:crypto';\n`
    + `import { startModels } from './model-channel.mjs';\nimport { installModels } from './agent-models.mjs';\n`
    + `const install = ${install.toString()};\nexport default api => { installModels(api, startModels); install(api, emit, randomUUID); };\n`;
  return { args: ['--extension', target], files: [{ target, content }, ...await observationFiles(directory, { 'usage.mjs': new URL('./usage.mjs', import.meta.url),
    'model-details.mjs': new URL('./model-details.mjs', import.meta.url), 'agent-models.mjs': new URL('./models.mjs', import.meta.url) })] };
}
