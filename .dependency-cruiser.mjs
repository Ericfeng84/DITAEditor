// ---------------------------------------------------------------------------
// DITAEditor — dependency-cruiser rules.
//
// Advisory modularity checks (`warn`) plus the AGENTS.md §4 architecture invariants
// expressed as hard violations (`error`). Run with `pnpm audit:deps`; the collector in
// `tools/maintainability/collectors/depcruise-collector.mjs` parses `--output-type json`.
//
// NOTE: severity `error` still leaves the CLI exit code at 0 unless `--exit-code` is
// passed, so this file cannot break `pnpm build`/`pnpm test`.
// ---------------------------------------------------------------------------

/** Entry points that are legitimately never imported by other modules. */
const ENTRY_POINTS = [
  '^packages/dita-core/src/index\\.ts$',
  '^apps/api/src/index\\.ts$',
  '^apps/web/src/main\\.tsx$',
  '^apps/desktop/src/main\\.ts$',
  '^apps/desktop/src/preload\\.ts$',
  '^apps/site/src/pages/',
  '^apps/site/src/content/',
  '^apps/site/src/env\\.d\\.ts$',
  '\\.d\\.ts$',
];

export default {
  forbidden: [
    // --- Generic modularity ---------------------------------------------------
    {
      name: 'no-circular',
      comment: 'Circular imports make the module graph impossible to reason about.',
      severity: 'warn',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-orphans',
      comment: 'Files nothing imports and that export nothing useful (entry points exempt).',
      severity: 'warn',
      from: {
        orphan: true,
        pathNot: ENTRY_POINTS,
      },
      to: {},
    },
    {
      name: 'not-to-deprecated',
      comment: 'Do not depend on npm packages that are formally deprecated.',
      severity: 'warn',
      from: {},
      to: { dependencyTypes: ['deprecated'] },
    },
    {
      name: 'no-duplicate-dep-types',
      comment: 'A package listed in both dependencies and devDependencies.',
      severity: 'warn',
      from: {},
      to: { moreThanOneDependencyType: true, dependencyTypesNot: ['type-only'] },
    },

    // --- DITAEditor architecture invariants (AGENTS.md §4) ---------------------
    {
      name: 'dita-core-no-node-builtins',
      comment:
        'AGENTS.md §4.5 — @dita/core is isomorphic; node:* / core modules must never be imported from src/.',
      severity: 'error',
      from: { path: '^packages/dita-core/src' },
      // `node:fs` and bare builtins are both reported with dependencyType `core`.
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'dita-core-no-app-imports',
      comment: '@dita/core is the bottom of the dependency graph and must not depend on apps/*.',
      severity: 'error',
      from: { path: '^packages/dita-core/src' },
      to: { path: '^apps/' },
    },
    {
      name: 'site-strict-isolation',
      comment:
        'AGENTS.md §4.6 — @dita/site only depends on @dita/core, never on apps/web, apps/api or apps/desktop sources.',
      severity: 'error',
      from: { path: '^apps/site/src' },
      to: { path: '^apps/(web|api|desktop)/' },
    },
    {
      name: 'web-no-api-or-langchain',
      comment:
        'AGENTS.md §4.7 — apps/web talks to @dita/api over HTTP/SSE; @langchain/* is server-only.',
      severity: 'error',
      from: { path: '^apps/web/src' },
      // dependency-cruiser accepts only one `to` object per rule, so OR both targets in one regex:
      // `apps/api/...` (sample paths) and `@langchain/*` (npm module names).
      to: { path: '^(apps/api/|@langchain/)' },
    },
    // Apps must reach each other through workspace package exports, never by relative
    // path into another app's src/. dependency-cruiser cannot compare the two `path`
    // captures, so the invariant is spelled out once per forbidden target app.
    {
      name: 'no-direct-cross-app-src',
      comment: 'apps/* must not import apps/web/src via a relative path.',
      severity: 'error',
      from: { path: '^apps/(api|desktop|site)/src' },
      to: { path: '^apps/web/src' },
    },
    {
      name: 'no-direct-cross-app-src',
      comment: 'apps/* must not import apps/api/src via a relative path.',
      severity: 'error',
      from: { path: '^apps/(web|desktop|site)/src' },
      to: { path: '^apps/api/src' },
    },
    {
      name: 'no-direct-cross-app-src',
      comment: 'apps/* must not import apps/desktop/src via a relative path.',
      severity: 'error',
      from: { path: '^apps/(web|api|site)/src' },
      to: { path: '^apps/desktop/src' },
    },
    {
      name: 'no-direct-cross-app-src',
      comment: 'apps/* must not import apps/site/src via a relative path.',
      severity: 'error',
      from: { path: '^apps/(web|api|desktop)/src' },
      to: { path: '^apps/site/src' },
    },
  ],

  options: {
    // Measure TypeScript sources before compilation so type-only imports are visible.
    tsPreCompilationDeps: true,
    doNotFollow: { path: ['node_modules'] },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.astro'],
    },
    reporterOptions: {
      dot: { collapsePattern: 'node_modules/[^/]+' },
    },
  },
};
