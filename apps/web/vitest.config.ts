import { defineConfig } from 'vitest/config';

// Pure node environment: the lib tests use the fakes in src/lib/__tests__/fakes.ts for
// window, document, navigator, WebSocket, AudioWorkletNode and fetch. No browser or jsdom needed.
export default defineConfig({
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
