import { commandHooks, hookSource, mergeHooks } from '../../observation-config.mjs';

export function normalize(input) {
  if (input.agent_id || !input.session_id || !input.prompt_id) return [];
  const base = { sessionId: input.session_id, turnId: input.prompt_id };
  if (input.hook_event_name === 'UserPromptSubmit') {
    const text = typeof input.prompt === 'string' ? input.prompt.replaceAll('\r\n', '\n')
      .replace(/^<pasted_content id="([^"]+)">\n([\s\S]*)\n<\/pasted_content id="\1">$/u, '$2') : input.prompt;
    return [{ ...base, type: 'prompt', text }];
  }
  if (input.hook_event_name === 'Stop') return [{ ...base, type: 'answer', text: input.last_assistant_message }];
  if (input.hook_event_name === 'StopFailure') return [{ ...base, type: 'error' }];
  return [];
}

export async function configure({ home, directory, writer, command, read }) {
  return { files: [
    { target: `${directory}/hook.mjs`, content: hookSource(writer, normalize) },
    { target: `${home}/.claude/settings.json`, content: mergeHooks(await read('.claude/settings.json'),
      commandHooks(['UserPromptSubmit', 'Stop', 'StopFailure'], command)) }
  ] };
}
