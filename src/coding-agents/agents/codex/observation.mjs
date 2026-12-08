import { commandHooks, hookSource, mergeHooks } from '../../observation-config.mjs';
import { streamFiles } from '../../observation-files.mjs';

export const streaming = true;
export const commands = { model: '/model', login: null };

export function normalize(input) {
  if (input.agent_id || !input.session_id || !input.turn_id) return [];
  const base = { sessionId: input.session_id, turnId: input.turn_id };
  if (input.hook_event_name === 'UserPromptSubmit') return [{ ...base, type: 'prompt', text: input.prompt }];
  if (input.hook_event_name === 'Stop') return [{ ...base, type: 'answer', text: input.last_assistant_message }];
  return [];
}

export async function configure({ home, directory, writer, command, read, node }) {
  return { commandPrefix: [node, `${directory}/launch.mjs`], files: [
    ...await streamFiles(directory, { 'usage.mjs': new URL('./usage.mjs', import.meta.url), 'agent-models.mjs': new URL('./models.mjs', import.meta.url), 'native-stream.mjs': new URL('./native-stream.mjs', import.meta.url),
      'native-launch.mjs': new URL('./stream-launch.mjs', import.meta.url),
      'websocket.mjs': new URL('../../observation-websocket.mjs', import.meta.url) }),
    { target: `${directory}/launch.mjs`, content: `import { launchCodex } from './native-launch.mjs';\n`
      + `import { startModels } from './model-channel.mjs';\nimport { emit } from './writer.mjs';\nawait launchCodex(process.argv.slice(2), emit, startModels);\n` },
    { target: `${directory}/hook.mjs`, content: hookSource(writer, normalize) },
    { target: `${home}/.codex/hooks.json`, content: mergeHooks(await read('.codex/hooks.json'),
      commandHooks(['UserPromptSubmit', 'Stop'], command)) }
  ] };
}
