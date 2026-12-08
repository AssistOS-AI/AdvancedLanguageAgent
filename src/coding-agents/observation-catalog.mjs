import fs from 'node:fs/promises';
import path from 'node:path';

// Only bridge-owned interactive sessions may supplement a native catalog's terminal-origin filter.
export async function registerInteractive(home, agent, id, cwd) {
  if (![agent, id].every(value => /^[A-Za-z0-9_-]{1,128}$/u.test(value)) || !path.isAbsolute(cwd)) return;
  const directory = path.join(home, '.ala-observations', 'interactive', agent);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (await fs.realpath(directory) !== directory) throw new Error('Invalid interactive catalog.');
  const file = await fs.open(path.join(directory, `${id}.json`), fs.constants.O_WRONLY | fs.constants.O_CREAT
    | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid interactive catalog file.');
    await file.truncate(0); await file.writeFile(JSON.stringify({ cwd }));
  } finally { await file.close(); }
}

export async function isRegisteredInteractive(home, agent, id, cwd) {
  if (![agent, id].every(value => /^[A-Za-z0-9_-]{1,128}$/u.test(value))) return false;
  let file;
  try {
    file = await fs.open(path.join(home, '.ala-observations', 'interactive', agent, `${id}.json`),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = await file.stat();
    return stat.isFile() && stat.size <= 8192 && JSON.parse(await file.readFile('utf8')).cwd === cwd;
  } catch (error) {
    if (['ENOENT', 'ELOOP'].includes(error.code) || error instanceof SyntaxError) return false;
    throw error;
  } finally { await file?.close(); }
}
