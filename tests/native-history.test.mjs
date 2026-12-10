import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readNativeHistory, historyResult } from '../src/coding-agents/native-history.mjs';
import { projectDirectoryName } from '../src/coding-agents/agents/claude/sessions.mjs';
import { sessionDirectoryName } from '../src/coding-agents/agents/pi/sessions.mjs';

const sessionId = '11111111-1111-4111-8111-111111111111';
const cwd = '/workspace/project';
const text = value => [{ type: 'text', text: value }, { type: 'thinking', text: 'private reasoning' },
  { type: 'tool_result', text: 'private tool output' }];
async function fixture(t) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ala-history-')));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const write = async (relative, value) => {
    const file = path.join(home, relative); await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value)); return file;
  };
  const lines = (relative, rows) => write(relative, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const read = (agent, args, extra = {}) => readNativeHistory({ agent, home, cwd, args, before: 3000, ...extra });
  return { home, write, lines, read };
}
function verify(result) {
  assert.deepEqual(result.messages.map(row => [row.role, row.text]), [['user', 'Hello'], ['assistant', 'Saved answer']]);
  assert.deepEqual(result.messages.map(row => row.timestamp), [1000, 2000]);
  assert.equal(result.truncated, false);
}

test('Codex uses visible rollout events once, excludes later live turns and verifies cwd', async t => {
  const f = await fixture(t);
  await f.lines(`.codex/sessions/2026/12/08/rollout-time-${sessionId}.jsonl`, [
    { type: 'session_meta', payload: { id: sessionId, cwd, originator: 'codex-tui' } },
    { type: 'event_msg', timestamp: 1000, payload: { type: 'user_message', message: 'Hello' } },
    { type: 'response_item', timestamp: 1000, payload: { type: 'message', role: 'user', content: text('Hello') } },
    { type: 'event_msg', timestamp: 2000, payload: { type: 'agent_message', message: 'Saved answer' } },
    { type: 'event_msg', timestamp: 4000, payload: { type: 'user_message', message: 'Live message' } },
  ]);
  verify(await f.read('codex', ['resume', sessionId]));
  await assert.rejects(f.read('codex', ['resume', sessionId], { cwd: '/other' }));
});

test('Claude imports user and assistant text but not sidechains, metadata or tools', async t => {
  const f = await fixture(t);
  const row = (type, uuid, content, timestamp, extra = {}) => ({ type, uuid, sessionId, cwd, timestamp, message: { content }, ...extra });
  await f.lines(`.claude/projects/${projectDirectoryName(cwd)}/${sessionId}.jsonl`, [
    row('user', 'u', text('Hello'), 1000), row('assistant', 'a', text('Saved answer'), 2000),
    row('user', 'tool', [{ type: 'tool_result', content: 'hidden' }], 2100),
    row('assistant', 'child', text('hidden'), 2200, { isSidechain: true }),
    row('user', 'meta', text('hidden'), 2300, { isMeta: true }), row('user', 'live', text('live'), 4000),
  ]);
  verify(await f.read('claude', ['--resume', sessionId]));
  assert.deepEqual((await f.read('claude', ['--session-id', sessionId])).messages, []);
});

for (const agent of ['pi', 'omp']) test(`${agent} imports only the active conversation branch`, async t => {
  const f = await fixture(t);
  const folder = agent === 'pi' ? sessionDirectoryName(cwd) : 'native-folder';
  await f.lines(`.${agent}/agent/sessions/${folder}/time_${sessionId}.jsonl`, [
    { type: 'session', id: sessionId, cwd },
    { type: 'message', id: 'u', parentId: null, timestamp: 1000, message: { role: 'user', content: 'Hello' } },
    { type: 'message', id: 'abandoned', parentId: 'u', timestamp: 1800, message: { role: 'assistant', content: text('abandoned branch') } },
    { type: 'message', id: 'a', parentId: 'u', timestamp: 2000, message: { role: 'assistant', content: text('Saved answer') } },
    { type: 'message', id: 'live', parentId: 'a', timestamp: 4000, message: { role: 'user', content: 'live' } },
  ]);
  verify(await f.read(agent, [agent === 'pi' ? '--session' : '--resume', sessionId]));
  await assert.rejects(f.read(agent, [agent === 'pi' ? '--session' : '--resume', sessionId], { cwd: '/other' }));
});

test('Vibe follows the committed projection chunks and ignores orphan chunks and later live messages', async t => {
  const f = await fixture(t), root = `.vibe/logs/session/unified/${sessionId}`, hash = 'a'.repeat(64), generation = '0000000000000001';
  await f.write(`${root}/meta.json`, { session_id: sessionId, environment: { working_directory: cwd } });
  await f.write(`${root}/CURRENT`, { session_id: sessionId, generation });
  await f.write(`${root}/generations/${generation}/manifest.json`, { session_id: sessionId, generation, projection_state: { chunks: [hash] } });
  await f.write(`${root}/chunks/${hash}.json`, [
    { type: 'message', sessionId, id: 'u', role: 'user', content: text('Hello'), createdAt: 1000 },
    { type: 'message', sessionId, id: 'a', role: 'assistant', content: text('Saved answer'), createdAt: 2000 },
    { type: 'reasoning', sessionId, id: 'r', content: text('hidden'), createdAt: 2100 },
    { type: 'message', sessionId, id: 'live', role: 'user', content: text('live'), createdAt: 4000 },
  ]);
  await f.write(`${root}/chunks/${'b'.repeat(64)}.json`, [{ type: 'message', sessionId, id: 'orphan', role: 'user', content: text('orphan'), createdAt: 2500 }]);
  verify(await f.read('vibe', ['--resume', sessionId]));
  await assert.rejects(f.read('vibe', ['--resume', sessionId], { cwd: '/other' }));
  await fs.unlink(path.join(f.home, root, 'chunks', `${hash}.json`));
  await fs.symlink(path.join(f.home, root, 'meta.json'), path.join(f.home, root, 'chunks', `${hash}.json`));
  await assert.rejects(f.read('vibe', ['--resume', sessionId]), /Unsafe history path/);
});

test('Antigravity uses the conversation transcript after catalog folder/parent validation', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const f = await fixture(t), root = '.gemini/antigravity-cli';
  await fs.mkdir(path.join(f.home, root), { recursive: true });
  const db = new DatabaseSync(path.join(f.home, root, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, preview TEXT, workspace_uris TEXT, parent_conversation_id TEXT, last_modified_time TEXT)');
  db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?)').run(sessionId, 'Test', '', JSON.stringify(['file://' + cwd]), null, '2026-12-01T10:00:00Z'); db.close();
  await f.lines(`${root}/brain/${sessionId}/.system_generated/logs/transcript.jsonl`, [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: 1000, content: 'Hello' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: 2000, content: 'Saved answer', thinking: 'hidden' },
    { step_index: 2, source: 'MODEL', type: 'TOOL', status: 'DONE', created_at: 2100, content: 'hidden' },
    { step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: 4000, content: 'live' },
  ]);
  verify(await f.read('agy', ['--conversation', sessionId]));
  await assert.rejects(f.read('agy', ['--conversation', sessionId], { cwd: '/other' }));
});

for (const v2 of [false, true]) test(`OpenCode ${v2 ? 'v2' : 'v1'} reads typed text from the exact session`, async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const f = await fixture(t), root = '.local/share/opencode';
  await fs.mkdir(path.join(f.home, root), { recursive: true });
  const db = new DatabaseSync(path.join(f.home, root, 'opencode.db'));
  const session = v2 ? 'session_v2' : 'session', message = v2 ? 'session_message' : 'message', part = v2 ? 'session_part' : 'part';
  db.exec(`CREATE TABLE ${session}(id TEXT, directory TEXT, parent_id TEXT, revert TEXT);
    CREATE TABLE ${message}(id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
    CREATE TABLE ${part}(id TEXT, session_id TEXT, message_id TEXT, ordinal INTEGER, data TEXT);`);
  db.prepare(`INSERT INTO ${session} VALUES (?,?,NULL,NULL)`).run('ses1', cwd);
  for (const [id, role, content, timestamp] of [['u','user','Hello',1000],['a','assistant','Saved answer',2000],['live','user','live',4000]]) {
    db.prepare(`INSERT INTO ${message} VALUES (?,?,?,?,?,?)`).run(id, 'ses1', role, timestamp, timestamp, JSON.stringify({ role, text: content }));
    for (const [index, entry] of text(content).entries()) db.prepare(`INSERT INTO ${part} VALUES (?,?,?,?,?)`).run(String(index), 'ses1', id, index, JSON.stringify(entry));
  }
  db.close();
  verify(await f.read('opencode', ['--session', 'ses1']));
  await assert.rejects(f.read('opencode', ['--session', 'ses1'], { cwd: '/other' }));
});

test('history limits retain recent messages, repeated text is not deduplicated and invalid roles stay out', () => {
  const rows = Array.from({ length: 205 }, (_, i) => ({ id: String(i), role: 'user', text: 'Repeated', timestamp: 1000 + i }));
  const result = historyResult(rows, { before: 3000 });
  assert.equal(result.messages.length, 200); assert.equal(result.messages[0].id, '5'); assert.equal(result.truncated, true);
  assert.deepEqual(historyResult([{ id: 'x', role: 'system', text: 'hidden', timestamp: 1000 }], { before: 3000 }).messages, []);
});
