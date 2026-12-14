import { streamFiles } from '../../observation-files.mjs';
import { commandHooks } from '../../observation-config.mjs';
import { devinConfig } from './config.mjs';

export const streaming = true;
export const terminalMode = 'simplified';
export const sessionControl = 'protocol';
export const commands = { model: '/model <id>', login: null };

async function settings({ home, read }, hooks = {}) {
  const config = devinConfig(await read('.config/devin/config.json'));
  for (const [event, additions] of Object.entries(hooks)) {
    config.hooks ??= {};
    const existing = config.hooks[event] || [];
    if (!Array.isArray(existing)) throw new Error('Invalid Devin hooks.');
    config.hooks[event] = [...existing, ...additions];
  }
  return { target: `${home}/.config/devin/config.json`, content: JSON.stringify(config) };
}

export async function configureNative(options) {
  const { directory, writer, command } = options;
  return { env: { ALA_DEVIN_HOOK_STATE: `${directory}-state/root.json` }, files: [
    await settings(options, commandHooks(['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd'], command)),
    ...await streamFiles(directory, {
      'native-hook.mjs': new URL('./native-hook.mjs', import.meta.url),
      'history-store.mjs': new URL('./history-store.mjs', import.meta.url),
      'store.mjs': new URL('./store.mjs', import.meta.url),
    }),
    { target: `${directory}/hook.mjs`, content: `import { observeHook } from './native-hook.mjs';\n`
      + `import { emit } from ${JSON.stringify(writer)};\nlet text = '';\n`
      + `for await (const chunk of process.stdin) { text += chunk; if (Buffer.byteLength(text) > 1048576) process.exit(1); }\n`
      + `await observeHook(JSON.parse(text), emit);\n` },
  ] };
}

export async function configure(options) {
  const { directory, node } = options;
  return { commandPrefix: [node, `${directory}/launch.mjs`], files: [
    await settings(options),
    ...await streamFiles(directory, {
      'protocol.mjs': new URL('./protocol.mjs', import.meta.url),
      'interactive-session.mjs': new URL('./interactive-session.mjs', import.meta.url),
      'agent-models.mjs': new URL('./models.mjs', import.meta.url),
      'turn.mjs': new URL('./turn.mjs', import.meta.url),
      'history-store.mjs': new URL('./history-store.mjs', import.meta.url),
      'usage.mjs': new URL('./usage.mjs', import.meta.url),
      'native-launch.mjs': new URL('./stream-launch.mjs', import.meta.url),
      'terminal.mjs': new URL('../../observation-terminal.mjs', import.meta.url),
    }),
    { target: `${directory}/launch.mjs`, content: `import { launchDevin } from './native-launch.mjs';\n`
      + `import { startModels } from './model-channel.mjs';\nimport { emit } from './writer.mjs';\n`
      + `await launchDevin(process.argv.slice(2), emit, startModels);\n` },
  ] };
}
