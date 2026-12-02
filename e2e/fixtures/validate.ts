/**
 * Real DITA-OT strict-validation helpers (`POST /api/validate/strict`).
 *
 * Validation runs the actual OASIS DITA 1.3 DTD/RNG pipeline through DITA-OT 4.2.1, so specs must
 * treat it as slow: a single call can take tens of seconds.
 */
import { E2E_USERS, type E2eServer, type E2EUserId } from './server-fixture';
import type { ManualView } from './manuals';

export interface StrictDiagnostic {
  severity: string;
  message: string;
  filePath?: string | null;
  line?: number | null;
  column?: number | null;
  code?: string | null;
}

export interface StrictValidationResult {
  available: boolean;
  ok: boolean;
  targets: string[];
  entryPoint?: string;
  diagnostics: StrictDiagnostic[];
  durationMs: number;
  command: string;
  logTail: string;
  scope?: string;
  message?: string;
}

export interface StrictValidateOptions {
  paths?: string[];
  path?: string;
  rootMapPath?: string;
  ditavalPath?: string | null;
  scope?: 'my_drafts' | 'baseline';
  userId?: E2EUserId;
}

/** `POST /api/validate/strict` — validated against the caller's own draft overlay by default. */
export async function validateStrict(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  options: StrictValidateOptions = {},
): Promise<StrictValidationResult> {
  return server.api.post<StrictValidationResult>(
    '/api/validate/strict',
    {
      paths: options.paths,
      path: options.path,
      rootMapPath: options.rootMapPath,
      ditavalPath: options.ditavalPath ?? null,
      scope: options.scope ?? 'my_drafts',
    },
    {
      user: options.userId ?? E2E_USERS.admin,
      manualId: manual.id,
      branch: manual.currentBranch,
    },
  );
}

/** `GET /api/validate/runtime` — proves the machine really has a DITA-OT CLI wired up. */
export async function readValidationRuntime(
  server: E2eServer,
): Promise<{ available?: boolean; version?: string | null; command?: string | null }> {
  const response = await server.api.get<{
    runtime: { available?: boolean; version?: string | null; command?: string | null };
  }>('/api/validate/runtime');
  return response.runtime;
}

/** Compact `file:line:column message` rendering for readable assertion failures. */
export function describeDiagnostics(result: StrictValidationResult): string {
  return result.diagnostics
    .map((diagnostic) => {
      const location = diagnostic.filePath
        ? `${diagnostic.filePath}:${diagnostic.line ?? 0}:${diagnostic.column ?? 0}`
        : '<no location>';
      return `[${diagnostic.severity}] ${location} ${diagnostic.message}`;
    })
    .join('\n');
}
