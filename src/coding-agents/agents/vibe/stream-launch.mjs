import fs from 'node:fs/promises';
import path from 'node:path';
import { commandParts, childProcess, manageChildren } from '../../observation-transport.mjs';

export async function launchVibe(argv, proxy) {
  const command = commandParts(argv);
  const launcher = await fs.realpath(command.binary);
  const python = path.join(path.dirname(launcher), 'python');
  const server = path.join(path.dirname(launcher), 'vibe-app-server');
  await Promise.all([fs.access(python), fs.access(server)]);
  // Use Vibe's own launcher API, which preserves its bundled TUI and Python environment. The installed
  // launcher's default intentionally overwrites inherited VIBE_APP_SERVER_* values, hence this explicit call.
  const script = 'import sys\nfrom vibe.cli.launcher import exec_rust_cli\n'
    + 'exec_rust_cli(sys.argv[4:], app_server_cmd=[sys.argv[1], sys.argv[2], sys.argv[3]])\n';
  const child = childProcess(python, ['-I', '-c', script, process.execPath, proxy, server, ...command.args],
    command.env, ['inherit', 'inherit', 'inherit']);
  const stop = manageChildren([child]);
  child.on('error', () => stop(1)); child.on('close', code => stop(code || 0));
}
