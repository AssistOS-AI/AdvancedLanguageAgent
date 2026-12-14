import fs from 'node:fs/promises';
import path from 'node:path';
import { appendHistory } from './history-store.mjs';
import { nativeHistory, validId } from './store.mjs';

// Hooks run in the native agent's sandbox. Only the first root SessionStart is observed;
// child sessions, tool payloads and private thinking never enter the public journal.
export async function observeHook(input, emit, { home = process.env.HOME, cwd = process.cwd(),
  statePath = process.env.ALA_DEVIN_HOOK_STATE, binding = process.env.ALA_DEVIN_SESSION_BINDING } = {}) {
  if (!statePath || !validId(input.session_id) || input.agent_id) return;
  const directory = path.dirname(statePath);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (await fs.realpath(directory) !== directory) throw new Error('Unsafe Devin hook state.');
  let state;
  try {
    const handle = await fs.open(statePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { if ((await handle.stat()).size > 131072) throw new Error('Oversized Devin hook state.'); state = JSON.parse(await handle.readFile('utf8')); }
    finally { await handle.close(); }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!state) {
    if (input.hook_event_name !== 'SessionStart') return;
    state = { sessionId: input.session_id };
    await fs.writeFile(statePath, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    const journal = path.join(home, '.local/share/devin/ala-sessions', `${state.sessionId}.jsonl`);
    if (!await fs.lstat(journal).catch(() => null)) await appendHistory(home, state.sessionId, {
      type: 'session', sessionId: state.sessionId, cwd, sessionBinding: binding || null, timestamp: Date.now(),
    });
  }
  if (state.sessionId !== input.session_id || !validId(input.prompt_id)) return;
  const base = { sessionId: state.sessionId, turnId: input.prompt_id };
  if (input.hook_event_name === 'UserPromptSubmit' && typeof input.prompt === 'string') {
    if (Buffer.byteLength(input.prompt) > 65536) return;
    state = { ...state, completed: false, turnId: input.prompt_id, prompt: input.prompt, started: Date.now() };
    const handle = await fs.open(statePath, fs.constants.O_WRONLY | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW);
    try { await handle.writeFile(JSON.stringify(state)); } finally { await handle.close(); }
    await appendHistory(home, state.sessionId, { role: 'user', text: input.prompt, id: `${base.turnId}-user`, timestamp: state.started });
    emit({ ...base, type: 'prompt', text: input.prompt });
  } else if (input.hook_event_name === 'Stop' && state.turnId === input.prompt_id) {
    const rows = await nativeHistory(home, cwd, state.sessionId);
    const user = rows?.findLastIndex(row => row.role === 'user') ?? -1;
    const answer = rows?.at(-1);
    if (user < 0 || rows[user].text !== state.prompt || answer?.role !== 'assistant'
        || answer.timestamp < state.started - 1000) {
      emit({ ...base, type: 'error' }); return;
    }
    await appendHistory(home, state.sessionId, { ...answer, id: `${base.turnId}-assistant` });
    emit({ ...base, type: 'answer', text: answer.text });
    const handle = await fs.open(statePath, fs.constants.O_WRONLY | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW);
    try { await handle.writeFile(JSON.stringify({ ...state, completed: true })); } finally { await handle.close(); }
  } else if (input.hook_event_name === 'SessionEnd' && !state.completed && state.turnId === input.prompt_id) {
    // A native exit does not prove a completed assistant turn.
    emit({ ...base, type: 'cancelled' });
  }
}
