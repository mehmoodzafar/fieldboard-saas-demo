import next from '@next/eslint-plugin-next'
import hooks from 'eslint-plugin-react-hooks'
import { defineConfig, globalIgnores } from 'eslint/config'
import ts from 'typescript-eslint'

export default defineConfig([
  globalIgnores(['.data/', '.next/', 'demo-dist/', 'next-env.d.ts', 'test-results/', 'playwright-report/']),
  ts.configs.recommendedTypeChecked,
  ts.configs.strict,
  { languageOptions: { parserOptions: { projectService: { allowDefaultProject: ['eslint.config.mjs'] }, tsconfigRootDir: import.meta.dirname } } },
  {
    rules: {
      // Interfaces here use the short method form, and none of those methods use `this`.
      '@typescript-eslint/unbound-method': 'off',
      // Async without await is how a function promises to match an async interface.
      '@typescript-eslint/require-await': 'off',
    },
  },
  { files: ['app/**', 'src/ui/**', 'demo/**'], ...hooks.configs.flat.recommended },
  { files: ['app/**'], plugins: { '@next/next': next }, rules: { ...next.configs.recommended.rules, ...next.configs['core-web-vitals'].rules } },
  { files: ['**/*.mjs'], extends: [ts.configs.disableTypeChecked] },
])
