// ---------------------------------------------------------------------------
// DITAEditor — maintainability-oriented ESLint 9 Flat Config (Advisory mode)
//
// Every rule is set to `warn`: the audit reports complexity, file/function size and
// code smells, but never fails a build or blocks a merge. The architecture invariants
// from AGENTS.md §4 that can be expressed as lint rules live in
// `.dependency-cruiser.mjs`; this file only covers per-file code health.
// ---------------------------------------------------------------------------
import sonarjs from 'eslint-plugin-sonarjs';
import tseslint from 'typescript-eslint';

/** The five product packages only — e2e, tools/ and dita-ot-plugins/ stay out of the audit. */
const SOURCE_TS = [
  'packages/dita-core/src/**/*.ts',
  'apps/api/src/**/*.ts',
  'apps/web/src/**/*.ts',
  'apps/desktop/src/**/*.ts',
  'apps/site/src/**/*.ts',
];

const SOURCE_TSX = [
  'packages/dita-core/src/**/*.tsx',
  'apps/api/src/**/*.tsx',
  'apps/web/src/**/*.tsx',
  'apps/desktop/src/**/*.tsx',
  'apps/site/src/**/*.tsx',
];

const advisoryRules = {
  // --- Size / nesting / parameter pressure ---------------------------------
  complexity: ['warn', 12],
  'max-lines': ['warn', { max: 500, skipBlankLines: true, skipComments: true }],
  'max-lines-per-function': ['warn', { max: 60, skipBlankLines: true, skipComments: true }],
  'max-depth': ['warn', 4],
  'max-params': ['warn', 5],

  // --- Type-safety escape hatches ------------------------------------------
  '@typescript-eslint/no-explicit-any': 'warn',

  // --- Selected sonarjs maintainability smells ------------------------------
  // Rule names verified against eslint-plugin-sonarjs 3.0.7 (269 rules).
  'sonarjs/cognitive-complexity': ['warn', 15],
  'sonarjs/no-identical-functions': 'warn',
  'sonarjs/no-collapsible-if': 'warn',
  'sonarjs/no-duplicated-branches': 'warn',
  'sonarjs/no-redundant-boolean': 'warn',
  'sonarjs/no-nested-conditional': 'warn',
  'sonarjs/no-ignored-return': 'warn',
};

export default tseslint.config(
  {
    name: 'dita-editor/ignores',
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/*.d.ts',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.spec.ts',
      '**/*.spec.tsx',
    ],
  },
  {
    name: 'dita-editor/typescript',
    files: SOURCE_TS,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      sonarjs,
    },
    rules: advisoryRules,
  },
  {
    name: 'dita-editor/typescript-react',
    files: SOURCE_TSX,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      sonarjs,
    },
    rules: advisoryRules,
  },
);
