import { streamFiles } from '../../observation-files.mjs';

export const streaming = true;
export const terminalMode = 'simplified';
export const sessionControl = 'protocol';
export const commands = { model: '/model <id>', login: null };
export async function configureNative({ directory, node }) {
  return { commandPrefix: [node, `${directory}/terminal-launch.mjs`], files: [
    ...await streamFiles(directory, {
      'native-terminal.mjs': new URL('./native-terminal.mjs', import.meta.url),
      'native-proxy.mjs': new URL('./native-proxy.mjs', import.meta.url),
      'native-observer.mjs': new URL('./native-observer.mjs', import.meta.url),
      'turn.mjs': new URL('./turn.mjs', import.meta.url),
      'history-store.mjs': new URL('./history-store.mjs', import.meta.url),
    }),
    { target: `${directory}/terminal-launch.mjs`, content: `import { launchKiroTerminal } from './native-terminal.mjs';\n`
      + `await launchKiroTerminal(process.argv.slice(2), ${JSON.stringify(`${directory}/terminal-proxy.mjs`)});\n` },
    { target: `${directory}/terminal-proxy.mjs`, content: `import { proxyKiroTerminal } from './native-proxy.mjs';\n`
      + `import { emit } from './writer.mjs';\nproxyKiroTerminal(emit);\n` },
  ] };
}
export async function configure({ directory, node }) {
  return { commandPrefix: [node, `${directory}/launch.mjs`], files: [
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
    { target: `${directory}/launch.mjs`, content: `import { launchKiro } from './native-launch.mjs';\n`
      + `import { startModels } from './model-channel.mjs';\nimport { emit } from './writer.mjs';\n`
      + `await launchKiro(process.argv.slice(2), emit, startModels);\n` },
  ] };
}
