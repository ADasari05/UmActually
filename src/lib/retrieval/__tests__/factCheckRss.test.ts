import 'fake-indexeddb/auto';
import { clear, createStore, type UseStore } from 'idb-keyval';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FACT_CHECK_RSS_TTL_MS,
  fetchFactCheckRssEvidence,
  loadFactCheckFeedItems,
  matchFactCheckRssItems,
  type FactCheckFeedConfig,
} from '@/lib/retrieval/factCheckRss';
import type { EvidenceSnippet } from '@/lib/types';

const SAMPLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item>
    <title>Tariff auto industry impact hits $103 billion</title>
    <link>https://example.com/auto-tariffs</link>
    <description>Analysis finds auto industry tariff losses reached $103 billion.</description>
    <pubDate>Sun, 27 Dec 2026 10:00:00 GMT</pubDate>
  </item>
  <item>
    <title>Viral post misleads on tariff policy</title>
    <link>https://example.com/tariff-post</link>
    <description>A claim about trade tariffs lacks official backing.</description>
  </item>
  <item>
    <title>Does chocolate cure seasonal colds?</title>
    <link>https://example.com/chocolate</link>
    <description>Medical studies find no cure for seasonal colds from chocolate.</description>
  </item>
</channel></rss>`;

describe('Fact-check RSS retrieval and matching', () => {
  let store: UseStore;

  beforeEach(async () => {
    store = createStore('um-actually-fcrss-test-db', 'cache');
    await clear(store);
  });

  it('scores keyword overlap, ignores stop words, enforces minMatches, and caps results', () => {
    const items: EvidenceSnippet[] = [
      {
        sourceType: 'fact_check_rss',
        title: 'Auto industry tariff losses reach 103 billion',
        publisher: 'PolitiFact',
        snippet: 'Tariff impact hit automakers hard.',
        url: 'https://example.com/1',
      },
      {
        sourceType: 'fact_check_rss',
        title: 'Auto news roundup',
        publisher: 'Snopes',
        snippet: 'One matching token only.',
        url: 'https://example.com/2',
      },
      {
        sourceType: 'fact_check_rss',
        title: 'Unrelated celebrity rumor',
        publisher: 'Full Fact',
        snippet: 'No overlapping keywords here.',
        url: 'https://example.com/3',
      },
    ];

    // Empty inputs.
    expect(matchFactCheckRssItems('', items)).toEqual([]);
    expect(matchFactCheckRssItems('the and for that', items)).toEqual([]);
    expect(matchFactCheckRssItems('auto tariff', [])).toEqual([]);

    // >=3 query tokens require at least 2 matches (excludes single-token item #2).
    const multiMatch = matchFactCheckRssItems('the auto industry tariff losses', items, 2);
    expect(multiMatch.map((i) => i.url)).toEqual(['https://example.com/1']);

    // <3 query tokens allow 1 match and rank highest overlap first.
    const shortMatch = matchFactCheckRssItems('auto tariff', items, 2);
    expect(shortMatch.map((i) => i.url)).toEqual(['https://example.com/1', 'https://example.com/2']);
  });

  it('caches parsed feeds in IndexedDB, rewrites default publisher, and handles HTTP/network errors', async () => {
    const feed: FactCheckFeedConfig = {
      id: 'politifact-test',
      publisher: 'PolitiFact',
      url: 'https://www.politifact.com/rss/factchecks/',
    };

    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(SAMPLE_RSS, { status: 200 }));

    const first = await loadFactCheckFeedItems(feed, {
      fetchImpl,
      cacheStore: store,
      now: 1000,
    });
    expect(first).toHaveLength(3);
    expect(first[0]?.publisher).toBe('PolitiFact');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Within TTL -> returns cached items with 0 network calls.
    const cached = await loadFactCheckFeedItems(feed, {
      fetchImpl,
      cacheStore: store,
      now: 1000 + FACT_CHECK_RSS_TTL_MS - 10,
    });
    expect(cached).toHaveLength(3);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Expired TTL + HTTP 500 -> returns [] gracefully.
    fetchImpl.mockResolvedValueOnce(new Response('server error', { status: 500 }));
    const failedHttp = await loadFactCheckFeedItems(feed, {
      fetchImpl,
      cacheStore: store,
      now: 1000 + FACT_CHECK_RSS_TTL_MS + 10,
    });
    expect(failedHttp).toEqual([]);

    // Network throw -> returns [] gracefully.
    fetchImpl.mockRejectedValueOnce(new Error('offline'));
    const failedNet = await loadFactCheckFeedItems(
      { ...feed, id: 'snopes-test' },
      { fetchImpl, cacheStore: store, now: 1000 },
    );
    expect(failedNet).toEqual([]);
  });

  it('filters both direct RSS feeds and scoped Google News results by claim relevance', async () => {
    const feeds: readonly FactCheckFeedConfig[] = [
      { id: 'direct-test', publisher: 'FactCheck.org', url: 'https://www.factcheck.org/feed/' },
    ];
    const scopedNewsXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>Fact check: auto tariff losses hit 103 billion - Reuters</title>
        <link>https://news.google.com/articles/relevant</link>
        <description>Auto tariff losses check.</description>
        <source>Reuters</source>
      </item>
      <item>
        <title>Abraham Lincoln sword fight rumor - PolitiFact</title>
        <link>https://news.google.com/articles/noise</link>
        <description>Historical myth check.</description>
        <source>PolitiFact</source>
      </item>
    </channel></rss>`;

    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('factcheck.org/feed/')) {
        return new Response(SAMPLE_RSS, { status: 200 });
      }
      return new Response(scopedNewsXml, { status: 200 });
    });

    const results = await fetchFactCheckRssEvidence('auto industry tariff 103 billion', {
      fetchImpl,
      cacheStore: store,
      now: 5000,
      feeds,
    });

    const urls = results.map((r) => r.url);
    expect(urls).toContain('https://example.com/auto-tariffs');
    expect(urls).toContain('https://news.google.com/articles/relevant');
    expect(urls).not.toContain('https://example.com/chocolate');
    expect(urls).not.toContain('https://news.google.com/articles/noise');
  });
});
