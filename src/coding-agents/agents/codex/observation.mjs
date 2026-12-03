import { commandHooks, hookSource, mergeHooks } from '../../observation-config.mjs';

export function normalize(input) {
  if (input.agent_id || !input.session_id || !input.turn_id) return [];
  const base = { sessionId: input.session_id, turnId: input.turn_id };
  if (input.hook_event_name === 'UserPromptSubmit') return [{ ...base, type: 'prompt', text: input.prompt }];
  if (input.hook_event_name === 'Stop') return [{ ...base, type: 'answer', text: input.last_assistant_message }];
  return [];
}

export async function configure({ home, directory, writer, command, read }) {
  return { files: [
    { target: `${directory}/hook.mjs`, content: hookSource(writer, normalize) },
    { target: `${home}/.codex/hooks.json`, content: mergeHooks(await read('.codex/hooks.json'),
      commandHooks(['UserPromptSubmit', 'Stop'], command)) }
  ] };
}
