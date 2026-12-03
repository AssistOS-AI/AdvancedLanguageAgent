export function install(api, emit, uuid) {
  let turn = null;
  api.on('before_agent_start', (event, ctx) => {
    if (event.reason === 'revive' || ctx.agent?.kind !== 'main' || ctx.hasUI === false) return;
    turn = { sessionId: ctx.sessionManager.getSessionId(), turnId: uuid() };
    emit({ ...turn, type: 'prompt', text: event.prompt });
  });
  // This main-session boundary excludes subagents and waits for agent-owned background work.
  api.on('session_stop', (_event, ctx) => {
    if (!turn || ctx.agent?.kind !== 'main' || ctx.sessionManager.getSessionId() !== turn.sessionId) return;
    const branch = ctx.sessionManager.getBranch();
    const message = [...branch].reverse().find(entry => entry.type === 'message')?.message;
    if (message?.role !== 'assistant') return;
    const text = message.content?.filter(part => part.type === 'text').map(part => part.text).join('');
    if (message.stopReason === 'error') emit({ ...turn, type: 'error' });
    else if (message.stopReason !== 'aborted' && message.stopReason !== 'toolUse') {
      emit({ ...turn, type: 'answer', text });
    }
  });
}

export async function configure({ directory, writer }) {
  const target = `${directory}/extension.mjs`;
  const content = `import { emit } from ${JSON.stringify(writer)};\nimport { randomUUID } from 'node:crypto';\n`
    + `const install = ${install.toString()};\nexport default api => install(api, emit, randomUUID);\n`;
  return { args: ['--extension', target], files: [{ target, content }] };
}
