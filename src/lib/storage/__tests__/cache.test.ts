import 'fake-indexeddb/auto';
import { clear, createStore, type UseStore } from 'idb-keyval';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearVideoCache,
  deleteCachedVideo,
  getCachedRss,
  getCachedVideo,
  listCachedVideoIds,
  saveVideoBlockVerdicts,
  setCachedRss,
} from '@/lib/storage/cache';
import type { FactCheckVerdict } from '@/lib/types';

function makeVerdict(id: string, videoId: string, startSec: number, claimText: string): FactCheckVerdict {
  return {
    id,
    videoId,
    startSec,
    endSec: startSec + 10,
    claimText,
    verdict: 'true',
    explanation: 'Verified by source.',
    sources: [{ title: 'Source', publisher: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Test' }],
    providerUsed: 'gemini',
    modelUsed: 'gemini-3.5-flash-lite',
    checkedAt: 1000,
  };
}

describe('IndexedDB cache', () => {
  let store: UseStore;

  beforeEach(async () => {
    store = createStore('um-actually-test-db', 'cache');
    await clear(store);
  });

  it('returns null on cache miss', async () => {
    expect(await getCachedVideo('missing', store)).toBeNull();
  });

  it('merges video blocks, deduplicates verdicts by id, and sorts chronologically', async () => {
    await saveVideoBlockVerdicts(
      'vid-1',
      2,
      [
        makeVerdict('v-late', 'vid-1', 1200, 'Later claim'),
        makeVerdict('v-shared', 'vid-1', 900, 'Initial claim'),
      ],
      1000,
      store,
    );

    const merged = await saveVideoBlockVerdicts(
      'vid-1',
      0,
      [
        makeVerdict('v-early', 'vid-1', 100, 'First claim'),
        makeVerdict('v-shared', 'vid-1', 900, 'Updated claim'),
      ],
      2000,
      store,
    );

    expect(merged.videoId).toBe('vid-1');
    expect(merged.checkedBlocks).toEqual([0, 2]);
    expect(merged.updatedAt).toBe(2000);
    expect(merged.verdicts.map((v) => v.id)).toEqual(['v-early', 'v-shared', 'v-late']);
    expect(merged.verdicts[1]?.claimText).toBe('Updated claim');

    const fetched = await getCachedVideo('vid-1', store);
    expect(fetched).toEqual(merged);
  });

  it('lists and deletes individual cached videos', async () => {
    await saveVideoBlockVerdicts('vid-b', 0, [], 1000, store);
    await saveVideoBlockVerdicts('vid-a', 0, [], 1000, store);

    expect(await listCachedVideoIds(store)).toEqual(['vid-a', 'vid-b']);

    await deleteCachedVideo('vid-a', store);
    expect(await listCachedVideoIds(store)).toEqual(['vid-b']);
    expect(await getCachedVideo('vid-a', store)).toBeNull();
  });

  it('clears video cache without removing cached RSS entries', async () => {
    await saveVideoBlockVerdicts('vid-1', 0, [makeVerdict('v-1', 'vid-1', 10, 'A')], 1000, store);
    await setCachedRss('snopes', [{ title: 'Fact check' }], 60_000, 1000, store);

    await clearVideoCache(store);

    expect(await getCachedVideo('vid-1', store)).toBeNull();
    expect(await listCachedVideoIds(store)).toEqual([]);
    expect(await getCachedRss('snopes', 2000, store)).toEqual([{ title: 'Fact check' }]);
  });

  it('enforces TTL expiry for cached RSS feeds', async () => {
    await setCachedRss('politifact', { items: [1, 2] }, 5_000, 10_000, store);

    expect(await getCachedRss('politifact', 14_999, store)).toEqual({ items: [1, 2] });
    expect(await getCachedRss('politifact', 15_000, store)).toBeNull();
    expect(await getCachedRss('politifact', 20_000, store)).toBeNull();
  });
});
