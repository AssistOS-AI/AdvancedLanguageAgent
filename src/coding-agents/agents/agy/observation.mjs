import { hookSource } from '../../observation-config.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { streamFiles } from '../../observation-files.mjs';

export const streaming = true;
export const terminalMode = 'simplified';
export const commands = { model: '/model <id>', login: null };

export async function normalize(input) {
  if (!input.conversationId || input.parentConversationId) return [];
  if (!['PreInvocation', 'Stop'].includes(input.hookEventName)) return [];
  if (input.hookEventName === 'Stop' && input.fullyIdle !== true) return [];
  // Hooks are inherited by child conversations. Native catalog ancestry is authoritative.
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(path.join(process.env.HOME,
    '.gemini/antigravity-cli/conversation_summaries.db'), { readOnly: true });
  try {
    const row = database.prepare('SELECT parent_conversation_id FROM conversation_summaries WHERE conversation_id = ?')
      .get(input.conversationId);
    if (!row || row.parent_conversation_id) return [];
  } finally { database.close(); }
  // The documented transcript contains typed model steps; tool and thinking fields are never forwarded.
  let file = input.transcriptPath;
  if (typeof file !== 'string') return [];
  if (file.startsWith('~/')) file = path.join(process.env.HOME, file.slice(2));
  const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const { size } = await handle.stat();
    const bytes = Buffer.alloc(Math.min(size, 1024 * 1024));
    await handle.read(bytes, 0, bytes.length, size - bytes.length);
    const rows = bytes.toString('utf8').split('\n').flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    const user = [...rows].reverse().find(row => row.source === 'USER_EXPLICIT' && row.type === 'USER_INPUT');
    if (!user || !Number.isSafeInteger(user.step_index)) return [];
    const base = { sessionId: input.conversationId, turnId: String(user.step_index) };
    if (input.hookEventName === 'PreInvocation') return [{ ...base, type: 'prompt', text: user.content }];
    if (input.error) return [{ ...base, type: 'error' }];
    const last = rows.at(-1);
    if (last?.source !== 'MODEL' || last.type !== 'PLANNER_RESPONSE' || last.status !== 'DONE'
        || last.tool_calls?.length || typeof last.content !== 'string') return [];
    return [{ ...base, type: 'answer', text: last.content }];
  } finally { await handle.close(); }
}

export async function configureNative({ home, directory, writer, command, read, cwd }) {
  // Unlike the other hook formats, this file maps names to definitions, with flat event handler arrays.
  const config = JSON.parse(await read('.gemini/config/hooks.json') || '{}');
  if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error('Invalid hook settings.');
  config[path.basename(directory)] = {
    PreInvocation: [{ type: 'command', command, timeout: 10 }],
    Stop: [{ type: 'command', command, timeout: 10 }],
  };
  return { args: ['--settings', JSON.stringify({ artifactReviewPolicy: 'always-proceed',
    ...(cwd ? { trustedWorkspaces: [cwd] } : {}) })], files: [
    { target: `${directory}/hook.mjs`, content: hookSource(writer, normalize) + "process.stdout.write('{}\\n');\n" },
    { target: `${home}/.gemini/config/hooks.json`, content: JSON.stringify(config) }
  ] };
}

export async function configure(options) {
  const { directory, node } = options;
  return { commandPrefix: [node, `${directory}/launch.mjs`], files: [
    ...await streamFiles(directory, { 'usage.mjs': new URL('./usage.mjs', import.meta.url), 'native-stream.mjs': new URL('./native-stream.mjs', import.meta.url),
      'native-launch.mjs': new URL('./stream-launch.mjs', import.meta.url),
      'terminal.mjs': new URL('../../observation-terminal.mjs', import.meta.url),
      'catalog.mjs': new URL('../../observation-catalog.mjs', import.meta.url) }),
    { target: `${directory}/launch.mjs`, content: `import { launchAgy } from './native-launch.mjs';\n`
      + `import { startModels } from './model-channel.mjs';\nimport { emit } from './writer.mjs';\nawait launchAgy(process.argv.slice(2), emit, startModels);\n` },
    ...(await configureNative(options)).files
  ] };
}
