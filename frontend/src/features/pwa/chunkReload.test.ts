import { afterEach, expect, it, vi } from 'vitest';

import { CHUNK_RELOAD_GAP_MS, claimChunkReload } from './chunkReload';

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

it('reloads once, then not again within the guard window (no reload loop)', () => {
  expect(claimChunkReload(1_000_000)).toBe(true);
  expect(claimChunkReload(1_000_000 + CHUNK_RELOAD_GAP_MS - 1)).toBe(false);
  expect(claimChunkReload(1_000_000 + CHUNK_RELOAD_GAP_MS + 1)).toBe(true);
});

it('does not auto-reload when session storage is unavailable', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
  expect(claimChunkReload()).toBe(false);
});
