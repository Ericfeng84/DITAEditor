/**
 * Shared shape of the "install the components I ticked during setup" run.
 *
 * The snapshot is broadcast from the Electron main process to the renderer on every transition
 * (`dita:bootstrap-state`), so the banner never has to poll and a re-opened window still shows
 * the current progress.
 */

import { BOOTSTRAP_COMPONENTS, type BootstrapComponentId } from './components.js';

export type BootstrapPhase =
  | 'pending'
  | 'downloading'
  | 'extracting'
  | 'installing'
  | 'done'
  | 'error';

export interface BootstrapComponentState {
  id: BootstrapComponentId;
  phase: BootstrapPhase;
  /** Progress of the current phase, 0-100. */
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  /** `already-installed`, an error message, or a short diagnostic. */
  message: string | null;
}

export type BootstrapStatus = 'idle' | 'running' | 'done' | 'error';

export interface DesktopBootstrapState {
  status: BootstrapStatus;
  components: BootstrapComponentState[];
  currentId: BootstrapComponentId | null;
  /** 0-100 across every requested component (the banner's single progress bar). */
  overallPercent: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  /** Ids the installer asked for that this shell does not know about. */
  unknownComponents: string[];
}

export function createIdleBootstrapState(): DesktopBootstrapState {
  return {
    status: 'idle',
    components: [],
    currentId: null,
    overallPercent: 0,
    startedAt: null,
    finishedAt: null,
    error: null,
    unknownComponents: [],
  };
}

/** Initial snapshot for a run: every requested component queued as `pending`. */
export function createBootstrapState(
  ids: readonly BootstrapComponentId[],
): DesktopBootstrapState {
  const startedAt = new Date().toISOString();
  return {
    ...createIdleBootstrapState(),
    status: ids.length > 0 ? 'running' : 'idle',
    startedAt: ids.length > 0 ? startedAt : null,
    components: ids.map((id) => ({
      id,
      phase: 'pending' as const,
      percent: 0,
      receivedBytes: 0,
      totalBytes: BOOTSTRAP_COMPONENTS[id].approxBytes,
      message: null,
    })),
  };
}

/** Mean of the per-component progress, rounded to a whole percent. */
export function overallBootstrapPercent(
  components: readonly BootstrapComponentState[],
): number {
  if (components.length === 0) return 0;
  const total = components.reduce((sum, component) => sum + component.percent, 0);
  return Math.min(100, Math.max(0, Math.round(total / components.length)));
}
