// Configuration helpers shared by hook adapters. Existing hooks remain in their original order.
export function mergeHooks(text, hooks) {
  const config = text ? JSON.parse(text) : {};
  if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error('Invalid hook settings.');
  config.hooks ??= {};
  for (const [event, additions] of Object.entries(hooks)) {
    const existing = config.hooks[event] || [];
    if (!Array.isArray(existing)) throw new Error('Invalid native hooks.');
    config.hooks[event] = [...existing, ...additions];
  }
  return JSON.stringify(config);
}

export function commandHooks(events, command) {
  return Object.fromEntries(events.map(event => [event, [{ hooks: [{ type: 'command', command, timeout: 10 }] }]]));
}

export function hookSource(writer, normalize) {
  return `import { emit } from ${JSON.stringify(writer)};\nimport fs from 'node:fs/promises';\n`
    + `import path from 'node:path';\nconst normalize = ${normalize.toString()};\n`
    + `let data = '';\nfor await (const chunk of process.stdin) { data += chunk; if (data.length > 1048576) process.exit(1); }\n`
    + `if (process.env.ALA_NATIVE_STREAM_ACTIVE !== '1') for (const event of await normalize(JSON.parse(data))) emit(event);\n`;
}
