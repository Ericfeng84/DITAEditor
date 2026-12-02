/**
 * Phase 10 assignment + delegation helpers.
 *
 * Assignment state is plain HTTP bookkeeping in this product, but the *user visible* consequence
 * (a hub card, a banner in the editor, a check-in that closes the task) is what the Stage 2 spec
 * asserts, so the helpers stay close to the documented route contract.
 */
import type { E2eServer } from './server-fixture';
import { E2E_USERS, type E2EUserId } from './server-fixture';
import type { ManualView } from './manuals';

export type AssignmentStatus = 'pending' | 'in_progress' | 'done' | 'cancelled';
export type AssignmentScope = 'mine' | 'delegated' | 'all';

export interface AssignmentPerson {
  id: string;
  displayName: string;
  initials: string;
  role: 'admin' | 'writer' | 'viewer';
}

export interface AssignmentView {
  id: string;
  manualId: string;
  manualName: string;
  branch: string;
  topicPath: string;
  topicTitle: string | null;
  topicExists: boolean;
  status: AssignmentStatus;
  note: string;
  dueDate: string | null;
  overdue: boolean;
  assignee: AssignmentPerson | null;
  assigner: AssignmentPerson | null;
  lockOwnerId: string | null;
  lockOwnerName: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CreateAssignmentOptions {
  topicPath: string;
  assigneeId: E2EUserId;
  note?: string;
  dueDate?: string | null;
  /** Assignment routes read the manual scope from the same headers as every other module. */
  userId?: E2EUserId;
  branch?: string;
}

function scope(manual: ManualView, userId: E2EUserId, branch?: string) {
  return { user: userId, manualId: manual.id, branch: branch ?? manual.currentBranch };
}

export async function createAssignment(
  server: E2eServer,
  manual: ManualView,
  options: CreateAssignmentOptions,
): Promise<AssignmentView> {
  const { assignment } = await server.api.post<{ assignment: AssignmentView }>(
    '/api/assignments',
    {
      manualId: manual.id,
      branch: options.branch ?? manual.currentBranch,
      topicPath: options.topicPath,
      assigneeId: options.assigneeId,
      note: options.note,
      dueDate: options.dueDate ?? null,
    },
    scope(manual, options.userId ?? E2E_USERS.admin),
  );
  return assignment;
}

export async function listAssignments(
  server: E2eServer,
  manual: ManualView,
  options: { scope?: AssignmentScope; status?: string; userId?: E2EUserId } = {},
): Promise<AssignmentView[]> {
  // `status` defaults to "active" server-side, which hides completed rows — specs want them all.
  const query = new URLSearchParams({
    manualId: manual.id,
    branch: manual.currentBranch,
    status: options.status ?? 'all',
  });
  if (options.scope) query.set('scope', options.scope);
  const { assignments } = await server.api.get<{ assignments: AssignmentView[] }>(
    `/api/assignments?${query.toString()}`,
    scope(manual, options.userId ?? E2E_USERS.admin),
  );
  return assignments;
}

export async function findAssignment(
  server: E2eServer,
  manual: ManualView,
  topicPath: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<AssignmentView | undefined> {
  const all = await listAssignments(server, manual, { scope: 'all', userId });
  return all.find((item) => item.topicPath === topicPath);
}

export async function updateAssignment(
  server: E2eServer,
  manual: ManualView,
  assignmentId: string,
  patch: { status?: AssignmentStatus; assigneeId?: E2EUserId; note?: string; dueDate?: string | null },
  userId: E2EUserId = E2E_USERS.admin,
): Promise<AssignmentView> {
  const { assignment } = await server.api.patch<{ assignment: AssignmentView }>(
    `/api/assignments/${assignmentId}`,
    patch,
    scope(manual, userId),
  );
  return assignment;
}

/** Poll until an assignment reaches a status — check-in completion is asynchronous in the UI. */
export async function waitForAssignmentStatus(
  server: E2eServer,
  manual: ManualView,
  assignmentId: string,
  expected: AssignmentStatus,
  options: { userId?: E2EUserId; timeoutMs?: number } = {},
): Promise<AssignmentView> {
  const deadline = Date.now() + (options.timeoutMs ?? 20_000);
  let latest: AssignmentView | undefined;
  while (Date.now() < deadline) {
    const all = await listAssignments(server, manual, {
      scope: 'all',
      userId: options.userId ?? E2E_USERS.admin,
    });
    latest = all.find((item) => item.id === assignmentId);
    if (latest?.status === expected) return latest;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(
    `[assignments] ${assignmentId} stayed ${latest?.status ?? 'missing'} instead of ${expected}`,
  );
}
