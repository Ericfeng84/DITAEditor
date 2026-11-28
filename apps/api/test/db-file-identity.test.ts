import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDatabaseFileIdentity, openDatabase } from '../src/db/client.js';

const tempDirs: string[] = [];

function tempDbPath(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dita-db-identity-'));
  tempDirs.push(dir);
  return path.join(dir, 'dita-editor.sqlite');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('database file identity watchdog', () => {
  it('answers `unknown` for a database this process never opened', () => {
    expect(checkDatabaseFileIdentity(tempDbPath())).toBe('unknown');
  });

  it('reports `ok`, then `missing` and `replaced` when the data root is wiped underneath', () => {
    const dbPath = tempDbPath();
    const handle = openDatabase(dbPath);
    try {
      expect(checkDatabaseFileIdentity(dbPath)).toBe('ok');

      // What deleting `.dita-workspaces` while the server runs actually does.
      rmSync(dbPath);
      expect(checkDatabaseFileIdentity(dbPath)).toBe('missing');

      // A fresh database created at the same path is a different inode.
      writeFileSync(dbPath, '');
      expect(checkDatabaseFileIdentity(dbPath)).toBe('replaced');
    } finally {
      handle.close();
    }
  });

  it('ignores in-memory databases', () => {
    expect(checkDatabaseFileIdentity(':memory:')).toBe('ok');
  });
});
