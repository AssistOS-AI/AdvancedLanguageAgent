import { streamFiles } from '../../observation-files.mjs';

export const streaming = true;
export const sessionControl = 'protocol';
export const commands = { model: '/model', login: null };

export async function configure({ directory, node }) {
  // App-server already supplies prompt, delta and completion events. Installing
  // redundant command hooks would interrupt the first prompt for trust review.
  return { commandPrefix: [node, `${directory}/launch.mjs`], files: [
    ...await streamFiles(directory, { 'usage.mjs': new URL('./usage.mjs', import.meta.url), 'agent-models.mjs': new URL('./models.mjs', import.meta.url), 'native-stream.mjs': new URL('./native-stream.mjs', import.meta.url),
      'native-launch.mjs': new URL('./stream-launch.mjs', import.meta.url),
      'thread-tracker.mjs': new URL('./thread-tracker.mjs', import.meta.url),
      'websocket.mjs': new URL('../../observation-websocket.mjs', import.meta.url) }),
    { target: `${directory}/launch.mjs`, content: `import { launchCodex } from './native-launch.mjs';\n`
      + `import { startModels } from './model-channel.mjs';\nimport { emit } from './writer.mjs';\nawait launchCodex(process.argv.slice(2), emit, startModels);\n` }
  ] };
}
