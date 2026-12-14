import test from 'node:test';
import assert from 'node:assert/strict';
import { openCodeModels } from '../../../src/coding-agents/agents/opencode/models.mjs';
import { openCodeContext } from './fixtures/opencode-context.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('OpenCode sends its first and subsequent prompts natively with the selected model and effort', async () => {
  const { ctx, calls, active, sessions } = openCodeContext({ variant: 'high' });
  const adapter = openCodeModels(ctx, []);
  assert.equal(await adapter.current(), 'vendor/one');
  assert.equal(await adapter.effort(), 'high');
  assert.equal(calls.length, 0);
  assert.equal((await adapter.control({ action: 'send', text: 'first' })).submitted, true);
  assert.deepEqual(sessions.get('root').model, { providerID: 'vendor', id: 'one', variant: 'high' });
  assert.deepEqual(calls.at(-1), ['prompt', { sessionID: 'root', text: 'first' }]);
  await assert.rejects(adapter.control({ action: 'send', text: 'overlap' }), /current turn/);
  await assert.rejects(adapter.set('vendor/other'), /current turn/);
  delete active.root;
  await adapter.control({ action: 'send', text: 'second' });
  assert.equal(calls.filter(([method]) => method === 'create').length, 1);
  assert.deepEqual(calls.at(-1), ['prompt', { sessionID: 'root', text: 'second' }]);
});

test('OpenCode cancellation stops native execution, cancels queued prompts and leaves the conversation reusable', async () => {
  const { ctx, calls, active, inbox, sessions } = openCodeContext({ resumed: true });
  const adapter = openCodeModels(ctx, []);
  active.root = { type: 'running' };
  active.child = { type: 'running' };
  inbox.push({ id: 'queued' });
  assert.equal((await adapter.control({ action: 'interrupt' })).stoppedConfirmed, true);
  assert.deepEqual(calls, [['interrupt', { sessionID: 'root', resume: false }], ['cancel', { sessionID: 'root', inboxID: 'queued' }]]);
  assert.ok(active.child); assert.ok(sessions.has('root')); assert.equal(inbox.length, 0);
  await adapter.control({ action: 'send', text: 'continue' });
  assert.equal(active.root.type, 'running');
});

test('OpenCode cancellation waits for admission, coalesces repeated stops and blocks concurrent sends', async () => {
  const { ctx, calls, active } = openCodeContext();
  let admit;
  ctx.client.session.prompt = () => new Promise(resolve => { admit = () => { active.root = { type: 'running' }; resolve({ id: 'message' }); }; });
  const adapter = openCodeModels(ctx, []);
  const sending = adapter.control({ action: 'send', text: 'first' });
  await tick();
  const stopping = adapter.control({ action: 'interrupt' });
  const repeated = adapter.control({ action: 'interrupt' });
  await assert.rejects(adapter.control({ action: 'send', text: 'racing' }), /current turn/);
  assert.ok(!calls.some(([method]) => method === 'interrupt'));
  admit(); await sending;
  assert.equal((await stopping).stoppedConfirmed, true);
  assert.equal((await repeated).stoppedConfirmed, true);
  assert.equal(calls.filter(([method]) => method === 'interrupt').length, 1);
});

test('OpenCode confirms idle state, not just an interrupt acknowledgement', async () => {
  const { ctx, active } = openCodeContext({ resumed: true });
  active.root = { type: 'running' };
  ctx.client.session.interrupt = async () => ({ interrupted: true });
  const adapter = openCodeModels(ctx, []);
  const result = await adapter.control({ action: 'interrupt' });
  assert.equal(result.stoppedConfirmed, false);
  delete active.root;
  assert.equal((await adapter.control({ action: 'interrupt' })).stoppedConfirmed, true);
});

test('OpenCode failed admission is not replayed; stop still reaches a potentially admitted turn', async () => {
  const { ctx, active, calls } = openCodeContext();
  let attempts = 0;
  ctx.client.session.prompt = async () => { attempts++; active.root = { type: 'running' }; throw new Error('Connection lost'); };
  const adapter = openCodeModels(ctx, []);
  await assert.rejects(adapter.control({ action: 'send', text: 'once' }), /Connection lost/);
  assert.equal((await adapter.control({ action: 'interrupt' })).stoppedConfirmed, true);
  assert.equal(attempts, 1); assert.equal(calls.at(-1)[0], 'interrupt');
});

test('OpenCode before-first-prompt cancellation creates nothing; fallback reads the native default', async () => {
  const { ctx, calls, select } = openCodeContext();
  const adapter = openCodeModels(ctx, []);
  assert.equal((await adapter.control({ action: 'interrupt' })).stoppedConfirmed, true);
  select(undefined);
  assert.equal(await adapter.current(), 'vendor/native-default');
  assert.equal(calls.length, 0);
});

test('OpenCode model mutation and prompt admission cannot overlap', async () => {
  const { ctx } = openCodeContext({ resumed: true });
  const adapter = openCodeModels(ctx, []);
  let finish;
  ctx.client.session.switchModel = () => new Promise(resolve => { finish = resolve; });
  const selection = adapter.set('vendor/other');
  await assert.rejects(adapter.control({ action: 'send', text: 'racing selection' }), /current turn/);
  await tick();
  finish(); await selection;
  assert.equal((await adapter.control({ action: 'send', text: 'after selection' })).submitted, true);
});
