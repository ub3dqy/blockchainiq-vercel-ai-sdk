import assert from 'node:assert/strict';
import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export async function temporaryJournal(allowedFiles) {
  const dir = await mkdtemp(join(tmpdir(), 'market-window-'));
  const directory = pathToFileURL(dir + sep);

  async function cleanup() {
    const files = await readdir(dir);
    for (const file of files) assert.ok(allowedFiles.includes(file), `Unexpected journal file: ${file}`);
    for (const file of files) await unlink(join(dir, file));

    // Windows can still report a nonempty directory just after the last unlink.
    for (let retry = 0; ; retry++) {
      try {
        return await rmdir(dir);
      } catch (error) {
        if (error.code !== 'ENOTEMPTY' || retry === 5) throw error;
        await delay(50 * (retry + 1));
      }
    }
  }
  return { directory, cleanup };
}
