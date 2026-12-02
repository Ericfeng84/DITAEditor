import path from 'node:path';
import { DITA_FULL_SYNTAX_DIR } from './env.js';
import { createManual, readFixtureFiles, type ManualView } from './manuals.js';
import type { E2eServer } from './server-fixture.js';

/**
 * The full-syntax fixture manual.
 *
 * Every file here is DTD-valid against the OASIS DITA 1.3 DTDs shipped with DITA-OT 4.2.1 and is
 * reachable from {@link FULL_SYNTAX_MAP}, so a real `dita --format=html5|pdf` build covers the whole
 * grammar. `misc/edge-cases.dita` is deliberately *not* referenced by the map: it carries CDATA,
 * processing instructions and specialized/unknown elements that must survive the editor losslessly
 * but would be rejected by the DTD.
 */
export const FULL_SYNTAX_MAP = 'full-syntax.ditamap';
export const FULL_SYNTAX_TOPIC = 'topics/full-topic.dita';
export const FULL_SYNTAX_CONCEPT = 'topics/full-concept.dita';
export const FULL_SYNTAX_TASK = 'topics/full-task.dita';
export const FULL_SYNTAX_REFERENCE = 'topics/full-reference.dita';
export const FULL_SYNTAX_UNORDERED_TASK = 'topics/task-unordered.dita';
export const FULL_SYNTAX_INFORMAL_TASK = 'topics/task-informal.dita';
export const FULL_SYNTAX_EDGE_CASES = 'misc/edge-cases.dita';
export const FULL_SYNTAX_WAREHOUSE = 'shared/reuse-warehouse.dita';
export const FULL_SYNTAX_DITAVAL = 'filters/print-only.ditaval';
export const FULL_SYNTAX_IMAGE = 'images/pixel.png';

/** Every topic the root map publishes; used to assert each one rendered in the HTML5 output. */
export const FULL_SYNTAX_PUBLISHED_TOPICS = [
  FULL_SYNTAX_TOPIC,
  FULL_SYNTAX_CONCEPT,
  FULL_SYNTAX_TASK,
  FULL_SYNTAX_REFERENCE,
  FULL_SYNTAX_UNORDERED_TASK,
  FULL_SYNTAX_INFORMAL_TASK,
] as const;

/** Creates a fresh manual from `e2e/fixtures/sample-files/dita-full-syntax`. */
export function createFullSyntaxManual(server: E2eServer, name: string): Promise<ManualView> {
  return createManual(server, {
    name,
    description: 'Stage 2 full DITA 1.3 syntax fixture',
    files: readFixtureFiles(DITA_FULL_SYNTAX_DIR),
  });
}

/** Absolute path of a fixture file on disk (for byte-level expectations). */
export function fixturePath(relative: string): string {
  return path.join(DITA_FULL_SYNTAX_DIR, relative);
}
