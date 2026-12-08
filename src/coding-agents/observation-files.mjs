import fs from 'node:fs/promises';

// Copy only ALA-owned modules to the launch's private read-only mount. Imports stay relative there.
export async function observationFiles(directory, modules) {
  return Promise.all(Object.entries(modules).map(async ([name, url]) => ({
    target: `${directory}/${name}`, content: (await fs.readFile(url, 'utf8'))
      .replaceAll("from './stream.mjs'", "from './native-stream.mjs'")
      .replaceAll('../../observation-stream.mjs', './stream.mjs')
      .replaceAll('../../observation-transport.mjs', './transport.mjs')
      .replaceAll('../../observation-terminal.mjs', './terminal.mjs')
      .replaceAll('../../observation-websocket.mjs', './websocket.mjs')
      .replaceAll('../../observation-catalog.mjs', './catalog.mjs')
      .replaceAll('../../model-rpc.mjs', './model-rpc.mjs')
      .replaceAll('../../native-usage.mjs', './native-usage.mjs')
      .replaceAll('./models.mjs', './agent-models.mjs')
  })));
}

export async function streamFiles(directory, modules) {
  return observationFiles(directory, {
    'stream.mjs': new URL('./observation-stream.mjs', import.meta.url),
    'model-rpc.mjs': new URL('./model-rpc.mjs', import.meta.url),
    'transport.mjs': new URL('./observation-transport.mjs', import.meta.url),
    ...modules
  });
}
