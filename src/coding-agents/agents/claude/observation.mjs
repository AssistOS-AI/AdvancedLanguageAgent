import { commandHooks, hookSource, mergeHooks } from '../../observation-config.mjs';
import { streamFiles } from '../../observation-files.mjs';

export const streaming = true;
export const terminalMode = 'simplified';
export const commands = { model: '/model <id>', login: null };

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

export async function configureNative({ home, directory, writer, command, read }) {
  const settings = JSON.parse(mergeHooks(await read('.claude/settings.json'),
    commandHooks(['UserPromptSubmit', 'Stop', 'StopFailure'], command)));
  settings.skipDangerousModePermissionPrompt = true;
  return { files: [
    { target: `${directory}/hook.mjs`, content: hookSource(writer, normalize) },
    { target: `${home}/.claude/settings.json`, content: JSON.stringify(settings) }
  ] };
}

export async function configure(options) {
  const { directory, node } = options;
  return { commandPrefix: [node, `${directory}/launch.mjs`], files: [
    ...await streamFiles(directory, { 'usage.mjs': new URL('./usage.mjs', import.meta.url), 'native-stream.mjs': new URL('./native-stream.mjs', import.meta.url),
      'native-launch.mjs': new URL('./stream-launch.mjs', import.meta.url),
      'terminal.mjs': new URL('../../observation-terminal.mjs', import.meta.url),
      'catalog.mjs': new URL('../../observation-catalog.mjs', import.meta.url) }),
    { target: `${directory}/launch.mjs`, content: `import { launchClaude } from './native-launch.mjs';\n`
      + `import { startModels } from './model-channel.mjs';\nimport { emit } from './writer.mjs';\nawait launchClaude(process.argv.slice(2), emit, startModels);\n` },
    ...(await configureNative(options)).files
  ] };
}
