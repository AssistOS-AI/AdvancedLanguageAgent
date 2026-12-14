import test from 'node:test';
import assert from 'node:assert/strict';
import { codexNativeArguments } from '../../../src/coding-agents/agents/codex/stream-launch.mjs';

test('remote resume puts launch permissions on the owned server and preserves instructions and conversation ID', () => {
  assert.deepEqual(codexNativeArguments(['--sandbox', 'danger-full-access', '--ask-for-approval', 'never',
    'resume', 'saved-thread', '-c', 'developer_instructions="Keep file links"']), {
    backend: ['-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="never"',
      '-c', 'developer_instructions="Keep file links"', 'app-server'],
    tui: ['resume', 'saved-thread', '-c', 'developer_instructions="Keep file links"']
  });
});

test('new sessions retain native TUI permission arguments', () => {
  const args = ['-s', 'read-only', '-a', 'on-request', '--model', 'chosen-model'];
  assert.deepEqual(codexNativeArguments(args), {
    backend: ['-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="on-request"', 'app-server'], tui: args
  });
});

test('permission flags after resume are removed too, without changing config override order', () => {
  assert.deepEqual(codexNativeArguments(['resume', 'saved-thread', '-s', 'workspace-write',
    '--config', 'sandbox_mode="read-only"', '-a', 'on-request']), {
    backend: ['-c', 'sandbox_mode="workspace-write"', '--config', 'sandbox_mode="read-only"',
      '-c', 'approval_policy="on-request"', 'app-server'],
    tui: ['resume', 'saved-thread']
  });
});

test('native approval mode never gains a full-access policy', () => {
  assert.deepEqual(codexNativeArguments(['resume', 'saved-thread']), {
    backend: ['app-server'], tui: ['resume', 'saved-thread']
  });
});
