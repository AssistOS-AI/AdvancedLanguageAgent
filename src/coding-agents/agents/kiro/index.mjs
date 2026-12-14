import path from 'node:path';
import { defineAgent } from '../../define-agent.mjs';
import { queryLoginDatabase } from '../../login-helpers.mjs';
import { SANDBOX_HOME } from '../../paths.mjs';

export default defineAgent({
  name: 'kiro', label: 'Kiro CLI', description: 'Kiro CLI (V3)',
  binary: { env: 'KIRO_BIN', command: 'kiro-cli', installPaths: home => [path.join(home, '.local/bin/kiro-cli'), 'kiro-cli'] },
  capabilities: { approvals: false, privateProc: false },
  state: (env, home) => [
    { source: path.join(home, '.kiro'), target: `${SANDBOX_HOME}/.kiro` },
    { source: path.join(env.XDG_DATA_HOME || path.join(home, '.local/share'), 'kiro-cli'),
      target: `${SANDBOX_HOME}/.local/share/kiro-cli`, login: true },
  ],
  sandbox: { envAllow: ['KIRO_API_KEY'], envSet: {}, credentialEnv: ['KIRO_API_KEY'] },
  login: {
    files: ['data.sqlite3', 'data.sqlite3-wal'],
    detect: directory => queryLoginDatabase(path.join(directory, 'data.sqlite3'), (db, tables) =>
      tables.has('auth_kv') && Boolean(db.prepare(
        "SELECT 1 FROM auth_kv WHERE key LIKE 'kirocli:%:token' AND value IS NOT NULL AND value != '' LIMIT 1"
      ).get())),
  },
  // Launch-local steering and MCP files are read-only overlays; the robot's configuration is never rewritten.
  nativeInstructions: ({ text, name }) => ({
    env: { ALA_KIRO_SESSION_BINDING: /^Session binding: ([a-f0-9-]{36})$/mu.exec(text)?.[1] || '' }, files: [{
      target: `${SANDBOX_HOME}/.kiro/steering/${name}.md`, content: `---\ninclusion: always\n---\n${text}\n`,
    }] }),
  nativeMcp: ({ name, command, args }) => ({ files: [{
    target: `${SANDBOX_HOME}/.kiro/settings/mcp.json`,
    content: JSON.stringify({ mcpServers: { [name]: { command, args, disabled: false } } }),
  }] }),
  nativeInterrupt: '\u001b',
  fullAccess: { args: ['chat', '--v3', '--trust-all-tools', '--trust-workspace'], env: {} },
  adapter: () => import('./adapter.mjs'),
  observation: () => import('./observation.mjs'),
  sessions: () => import('./sessions.mjs'),
});
