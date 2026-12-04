import { defineConfig } from 'vitest/config'

// Vite resolves the `.js` suffixes used by TypeScript sources to `.ts` on its own.
export default defineConfig({
  test: {
    include: ['tests/**/*.spec.ts'],
  },
})
