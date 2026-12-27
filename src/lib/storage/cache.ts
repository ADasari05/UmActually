import { createStore, del, get, keys, set, type UseStore } from 'idb-keyval';
import type { FactCheckVerdict } from '@/lib/types';

// Bump prefix to v2 to invalidate stale 10k-char block caches cleanly.
export const VIDEO_KEY_PREFIX = 'video:v2:';
export const RSS_KEY_PREFIX = 'rss:';

export interface CachedVideoEntry {
  videoId: string;
  verdicts: FactCheckVerdict[];
  checkedBlocks: number[];
  updatedAt: number;
}

interface CachedRssEntry<T> {
  data: T;
  expiresAt: number;
}

let defaultStore: UseStore | null = null;

function getDefaultStore(): UseStore {
  if (!defaultStore) {
    defaultStore = createStore('um-actually-db', 'cache');
  }
  return defaultStore;
}

function videoKey(videoId: string): string {
  return `${VIDEO_KEY_PREFIX}${videoId}`;
}

function rssKey(feedKey: string): string {
  return `${RSS_KEY_PREFIX}${feedKey}`;
}

export async function getCachedVideo(
  videoId: string,
  store: UseStore = getDefaultStore(),
): Promise<CachedVideoEntry | null> {
  const entry = await get<CachedVideoEntry>(videoKey(videoId), store);
  return entry ?? null;
}

export async function saveVideoBlockVerdicts(
  videoId: string,
  blockIndex: number,
  newVerdicts: FactCheckVerdict[],
  now: number = Date.now(),
  store: UseStore = getDefaultStore(),
): Promise<CachedVideoEntry> {
  const existing = await getCachedVideo(videoId, store);
  const byId = new Map<string, FactCheckVerdict>();

  for (const verdict of existing?.verdicts ?? []) {
    byId.set(verdict.id, verdict);
  }
  for (const verdict of newVerdicts) {
    byId.set(verdict.id, verdict);
  }

  const verdicts = Array.from(byId.values()).sort((a, b) => a.startSec - b.startSec);
  const checkedBlocks = Array.from(new Set([...(existing?.checkedBlocks ?? []), blockIndex])).sort(
    (a, b) => a - b,
  );

  const entry: CachedVideoEntry = {
    videoId,
    verdicts,
    checkedBlocks,
    updatedAt: now,
  };

  await set(videoKey(videoId), entry, store);
  return entry;
}

export async function deleteCachedVideo(
  videoId: string,
  store: UseStore = getDefaultStore(),
): Promise<void> {
  await del(videoKey(videoId), store);
}

export async function listCachedVideoIds(store: UseStore = getDefaultStore()): Promise<string[]> {
  const allKeys = await keys(store);
  const ids: string[] = [];
  for (const key of allKeys) {
    if (typeof key === 'string' && key.startsWith(VIDEO_KEY_PREFIX)) {
      ids.push(key.slice(VIDEO_KEY_PREFIX.length));
    }
  }
  return ids.sort();
}

export async function clearVideoCache(store: UseStore = getDefaultStore()): Promise<void> {
  const allKeys = await keys(store);
  const deletions = allKeys
    .filter((key): key is string => typeof key === 'string' && key.startsWith(VIDEO_KEY_PREFIX))
    .map((key) => del(key, store));
  await Promise.all(deletions);
}

export async function getCachedRss<T>(
  feedKey: string,
  now: number = Date.now(),
  store: UseStore = getDefaultStore(),
): Promise<T | null> {
  const entry = await get<CachedRssEntry<T>>(rssKey(feedKey), store);
  if (!entry || entry.expiresAt <= now) {
    return null;
  }
  return entry.data;
}

export async function setCachedRss<T>(
  feedKey: string,
  data: T,
  ttlMs: number,
  now: number = Date.now(),
  store: UseStore = getDefaultStore(),
): Promise<void> {
  const entry: CachedRssEntry<T> = {
    data,
    expiresAt: now + ttlMs,
  };
  await set(rssKey(feedKey), entry, store);
}
