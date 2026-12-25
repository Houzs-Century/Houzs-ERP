import { sharedConfig, sharedRules } from '../scripts/eslint/houzs-lint-rules.mjs';

export default {
  ...sharedConfig,
  plugins: ['typescript'],
  ignorePatterns: ['node_modules/**', 'dist/**', '.wrangler/**', 'scripts/**', 'tests/**', 'drizzle/**'],
  overrides: [
    { files: ['src/**/*.ts'], rules: sharedRules },
    {
      // `scm/shared/do-shipped-states.ts` IS the declaration the do-status
      // selector points at, and `scm/lib/finance-keys.ts` IS the finance
      // vocabulary. They are allowed to spell the lists out; that is their job.
      files: ['src/scm/shared/do-shipped-states.ts', 'src/scm/lib/finance-keys.ts'],
      rules: { 'houzs/no-restricted-syntax': 'off' },
    },
  ],
};
