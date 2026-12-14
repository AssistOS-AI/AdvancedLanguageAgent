import path from 'node:path';
import { defineAgent } from '../../define-agent.mjs';
import { readDotenvValue } from '../../login-helpers.mjs';
import { SANDBOX_HOME } from '../../paths.mjs';

export default defineAgent({
  name: 'devin', label: 'Devin CLI', description: 'Devin CLI (local ACP)',
  binary: { env: 'DEVIN_BIN', installPaths: home => [path.join(home, '.local/bin/devin')] },
  capabilities: { approvals: false, privateProc: false },
  state: (env, home) => [
    { source: path.join(env.XDG_DATA_HOME || path.join(home, '.local/share'), 'devin'),
      target: `${SANDBOX_HOME}/.local/share/devin`, login: true },
    { source: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'devin'), target: `${SANDBOX_HOME}/.config/devin` },
    { source: path.join(home, '.devin'), target: `${SANDBOX_HOME}/.devin` },
  ],
  sandbox: { envAllow: ['WINDSURF_API_KEY'], envSet: {}, credentialEnv: ['WINDSURF_API_KEY'] },
  login: { files: ['credentials.toml'], detect: async directory =>
    Boolean(await readDotenvValue(path.join(directory, 'credentials.toml'), 'windsurf_api_key')) },
  nativeInstructions: ({ text, name }) => ({
    env: { ALA_DEVIN_SESSION_BINDING: /^Session binding: ([a-f0-9-]{36})$/mu.exec(text)?.[1] || '' },
    files: [{ target: `${SANDBOX_HOME}/.devin/rules/${name}.md`, content: `---\ntrigger: always_on\n---\n${text}\n` }],
  }),
  nativeMcp: ({ name, command, args }) => ({ files: [{
    target: `${SANDBOX_HOME}/.config/devin/mcp_config.json`,
    content: JSON.stringify({ mcpServers: { [name]: { command, args } } }),
  }] }),
  nativeInterrupt: '\u001b',
  fullAccess: { args: ['--permission-mode', 'bypass', '--respect-workspace-trust', 'false', '--process-model', 'in-process'], env: {} },
  adapter: () => import('./adapter.mjs'),
  observation: () => import('./observation.mjs'),
  sessions: () => import('./sessions.mjs'),
});
