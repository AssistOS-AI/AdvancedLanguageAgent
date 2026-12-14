import fs from 'node:fs/promises';
import path from 'node:path';

// A visible-only journal for interactive sessions created through this bridge. Native Kiro storage is opaque;
// it is never parsed or rewritten. Headless runs do not use this journal.
export async function appendHistory(home, sessionId, row) {
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(sessionId)) throw new Error('Invalid Kiro session identifier.');
  const directory = path.join(home, '.kiro/ala-sessions');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (await fs.realpath(directory) !== directory) throw new Error('Invalid Kiro journal directory.');
  const file = await fs.open(path.join(directory, `${sessionId}.jsonl`),
    fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const stat = await file.stat();
    const content = JSON.stringify(row) + '\n';
    if (!stat.isFile() || stat.nlink !== 1 || stat.size + Buffer.byteLength(content) > 32 * 1024 * 1024) {
      throw new Error('Kiro journal limit exceeded.');
    }
    await file.writeFile(content);
  } finally { await file.close(); }
}
