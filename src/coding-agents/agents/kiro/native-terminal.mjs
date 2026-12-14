import { commandParts, childProcess, manageChildren } from '../../observation-transport.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Kiro's own TUI still owns input, rendering, login and approvals. Observe its ACP
// connection without replacing the UI or injecting requests into its conversation.
export async function launchKiroTerminal(argv, proxy) {
  const command = commandParts(argv);
  // The host explicitly selected full access inside its sandbox. Kiro otherwise
  // asks once before honoring --trust-all-tools, even with workspace trust set.
  await promisify(execFile)(command.binary, ['settings', 'chat.disableTrustAllConfirmation', 'true'],
    { env: command.env, timeout: 10000, maxBuffer: 65536 });
  const child = childProcess(command.binary, command.args, { ...command.env,
    ALA_KIRO_BINARY: command.binary, KIRO_KAS_SERVER_PATH: proxy, KIRO_KAS_NODE_PATH: process.execPath,
  }, ['inherit', 'inherit', 'inherit']);
  const stop = manageChildren([child]);
  child.on('error', () => stop(1)); child.on('close', code => stop(code || 0));
}
