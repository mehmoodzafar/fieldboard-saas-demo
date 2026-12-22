import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/db/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 40_000,
    maxWorkers: 4,
  },
})
