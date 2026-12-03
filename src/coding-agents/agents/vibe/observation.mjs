import { hookSource } from '../../observation-config.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function normalize(input) {
  if (input.parent_session_id || !/^[a-zA-Z0-9_-]+$/u.test(input.session_id || '')) return [];
  if (!input.turn_id) return [];
  const base = { sessionId: input.session_id, turnId: input.turn_id };
  if (input.hook_event_name === 'pre_agent') return [{ ...base, type: 'prompt', text: input.prompt }];
  return [];
}

// post_agent can still be rejected by another hook. Poll the committed checkpoint for this exact native turn;
// notification hooks are asynchronous and carry no turn id, so they cannot prove which answer was committed.
export async function complete(events, { home }) {
  const prompt = [...events].reverse().find(event => event.type === 'prompt');
  if (!prompt || !/^[a-zA-Z0-9_-]+$/u.test(prompt.sessionId)) return [];
  const root = path.join(home, '.vibe/logs/session/unified', prompt.sessionId);
  const json = async file => {
    const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Invalid native checkpoint.');
      return JSON.parse(await handle.readFile('utf8'));
    } finally { await handle.close(); }
  };
  try {
    const current = await json(path.join(root, 'CURRENT'));
    if (current.session_id !== prompt.sessionId || !/^[0-9]{16}$/u.test(current.generation)) return [];
    const checkpoint = await json(path.join(root, 'generations', current.generation, 'checkpoint.json'));
    const turn = checkpoint.turn;
    if (checkpoint.last_finished_turn_id !== prompt.turnId || turn?.type !== 'terminal'
        || turn.turn_id !== prompt.turnId) return [];
    const base = { sessionId: prompt.sessionId, turnId: prompt.turnId };
    if (turn.outcome?.type === 'failed') return [{ ...base, type: 'error' }];
    if (turn.outcome?.type !== 'completed' || !Array.isArray(turn.outcome.output)) return [];
    return [{ ...base, type: 'answer',
      text: turn.outcome.output.filter(part => part.type === 'text').map(part => part.text).join('') }];
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return [];
    throw error;
  }
}

export async function configure({ home, directory, writer, command, read }) {
  const additions = ['pre_agent'].map(type => `\n[[hooks]]\n`
    + `name = "ala-observe-${type}"\ntype = "${type}"\ncommand = ${JSON.stringify(command)}\n`
    + (type === 'notification' ? '' : 'match = "main"\n')).join('');
  return { files: [
    { target: `${directory}/hook.mjs`, content: hookSource(writer, normalize) },
    { target: `${home}/.vibe/hooks.toml`, content: await read('.vibe/hooks.toml') + additions }
  ] };
}
