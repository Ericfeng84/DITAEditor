import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { DitaDatabase } from '../../db/client.js';
import { fileLocks } from '../../db/schema.js';
import { httpError } from '../errors.js';
import type { LockService, LockView } from './lock-service.js';

/** A file whose live lock belongs to somebody else (any role, `admin` included). */
export interface LockConflict {
  filePath: string;
  userId: string;
  userName: string;
}

export type LockStatus = 'owned' | 'unlocked' | 'locked-by-other';

export function lockStatusOf(lock: LockView | null, userId: string): LockStatus {
  if (!lock) return 'unlocked';
  return lock.userId === userId ? 'owned' : 'locked-by-other';
}

export function toLockConflict(lock: LockView): LockConflict {
  return { filePath: lock.filePath, userId: lock.userId, userName: lock.userName };
}

/**
 * Every path currently checked out by a *different* user.
 *
 * Phase 13 forbids taking over another user's lock for **any** role, `admin` included, so a batch
 * write must surface these as conflicts instead of reclaiming them.
 */
export function collectLockConflicts(
  locks: LockService,
  owner: { projectId: string; branch: string; userId: string },
  filePaths: Iterable<string>,
): LockConflict[] {
  const conflicts: LockConflict[] = [];
  const seen = new Set<string>();
  for (const filePath of filePaths) {
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    const lock = locks.find(owner.projectId, owner.branch, filePath);
    if (lock && lock.userId !== owner.userId) conflicts.push(toLockConflict(lock));
  }
  return conflicts;
}

/**
 * Insert-or-refresh the caller's lock, inside an open SQLite transaction.
 *
 * better-sqlite3 is synchronous and both `DitaDatabase` and its transaction handle share the same
 * connection, so these statements join the caller's transaction (lock + draft + audit are atomic).
 * Returns `true` when a new lock row was created (i.e. the file was auto-checked-out).
 */
export function upsertLockSync(
  tx: DitaDatabase,
  params: {
    projectId: string;
    branch: string;
    filePath: string;
    userId: string;
    locks: LockService;
  },
): boolean {
  const { projectId, branch, filePath, userId, locks } = params;
  const now = Date.now();
  const existing = tx
    .select()
    .from(fileLocks)
    .where(
      and(
        eq(fileLocks.projectId, projectId),
        eq(fileLocks.branch, branch),
        eq(fileLocks.filePath, filePath),
      ),
    )
    .get();
  if (existing) {
    if (existing.userId !== userId) {
      const owner = locks.find(projectId, branch, filePath);
      throw httpError(409, 'locks.alreadyCheckedOut', {
        user: owner?.userName ?? existing.userId,
      });
    }
    tx.update(fileLocks).set({ updatedAt: now }).where(eq(fileLocks.id, existing.id)).run();
    return false;
  }
  tx.insert(fileLocks)
    .values({
      id: randomUUID(),
      projectId,
      branch,
      filePath,
      userId,
      lockedAt: now,
      updatedAt: now,
    })
    .run();
  return true;
}

/** Drop a lock row, inside an open SQLite transaction (used when a `create` draft moves away). */
export function removeLockSync(
  tx: DitaDatabase,
  params: { projectId: string; branch: string; filePath: string },
): void {
  tx.delete(fileLocks)
    .where(
      and(
        eq(fileLocks.projectId, params.projectId),
        eq(fileLocks.branch, params.branch),
        eq(fileLocks.filePath, params.filePath),
      ),
    )
    .run();
}
