import type { UseStore } from 'idb-keyval';
import { getCachedRss, setCachedRss } from '@/lib/storage/cache';
import type { EvidenceSnippet } from '@/lib/types';
import {
  fetchFactCheckNewsEvidence,
  fetchWithTimeout,
  parseGoogleNewsRss,
} from './googleNews';

export interface FactCheckFeedConfig {
  id: string;
  publisher: string;
  url: string;
}

export const FACT_CHECK_RSS_TTL_MS = 3 * 60 * 60 * 1000;

export const FACT_CHECK_RSS_FEEDS: readonly FactCheckFeedConfig[] = [
  { id: 'politifact', publisher: 'PolitiFact', url: 'https://www.politifact.com/rss/factchecks/' },
  { id: 'snopes', publisher: 'Snopes', url: 'https://www.snopes.com/feed/' },
  { id: 'factcheck_org', publisher: 'FactCheck.org', url: 'https://www.factcheck.org/feed/' },
  { id: 'fullfact', publisher: 'Full Fact', url: 'https://fullfact.org/feed/' },
];

const STOP_WORDS: ReadonlySet<string> = new Set([
  'the',
  'and',
  'for',
  'that',
  'with',
  'this',
  'from',
  'have',
  'were',
  'been',
  'will',
  'would',
  'about',
  'into',
  'more',
  'than',
  'they',
  'their',
  'said',
  'says',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
}

export function matchFactCheckRssItems(
  query: string,
  items: EvidenceSnippet[],
  maxItems: number = 3,
): EvidenceSnippet[] {
  const queryTokens = Array.from(new Set(tokenize(query)));
  if (queryTokens.length === 0 || items.length === 0) return [];

  const scored: Array<{ score: number; item: EvidenceSnippet }> = [];
  for (const item of items) {
    const haystack = new Set(tokenize(`${item.title} ${item.snippet}`));
    let overlap = 0;
    for (const token of queryTokens) {
      if (haystack.has(token)) overlap += 1;
    }
    const minMatches = queryTokens.length >= 3 ? 2 : 1;
    if (overlap >= minMatches) {
      scored.push({ score: overlap, item });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxItems)
    .map((entry) => entry.item);
}

export async function loadFactCheckFeedItems(
  feed: FactCheckFeedConfig,
  options: { fetchImpl?: typeof fetch; cacheStore?: UseStore; now?: number } = {},
): Promise<EvidenceSnippet[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const cacheKey = `factcheck:${feed.id}`;

  const cached = await getCachedRss<EvidenceSnippet[]>(cacheKey, now, options.cacheStore).catch(
    () => null,
  );
  if (cached) return cached;

  try {
    const response = await fetchWithTimeout(feed.url, fetchImpl);
    if (!response.ok) return [];
    const xml = await response.text();
    const parsed = parseGoogleNewsRss(xml, 'fact_check_rss', 30).map((item) => ({
      ...item,
      publisher: item.publisher === 'Google News' ? feed.publisher : item.publisher,
    }));
    await setCachedRss(cacheKey, parsed, FACT_CHECK_RSS_TTL_MS, now, options.cacheStore).catch(
      () => {},
    );
    return parsed;
  } catch {
    return [];
  }
}

export async function fetchFactCheckRssEvidence(
  query: string,
  options: {
    fetchImpl?: typeof fetch;
    cacheStore?: UseStore;
    now?: number;
    feeds?: readonly FactCheckFeedConfig[];
  } = {},
): Promise<EvidenceSnippet[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const feeds = options.feeds ?? FACT_CHECK_RSS_FEEDS;

  const [directResults, scopedNews] = await Promise.all([
    Promise.allSettled(
      feeds.map((feed) =>
        loadFactCheckFeedItems(feed, {
          fetchImpl,
          cacheStore: options.cacheStore,
          now: options.now,
        }),
      ),
    ),
    fetchFactCheckNewsEvidence(query, fetchImpl, 3).catch(() => [] as EvidenceSnippet[]),
  ]);

  const allDirect: EvidenceSnippet[] = [];
  for (const res of directResults) {
    if (res.status === 'fulfilled') {
      allDirect.push(...res.value);
    }
  }

  const matchedDirect = matchFactCheckRssItems(query, allDirect, 3);
  const matchedScoped = matchFactCheckRssItems(query, scopedNews, 3);
  return [...matchedDirect, ...matchedScoped];
}
