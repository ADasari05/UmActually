import 'fake-indexeddb/auto';
import { clear, createStore, type UseStore } from 'idb-keyval';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadFactCheckFeedItems,
  matchFactCheckRssItems,
} from '@/lib/retrieval/factCheckRss';
import {
  MAX_SNIPPETS_PER_CLAIM,
  MAX_SNIPPET_CHARS,
  dedupeAndBudgetSnippets,
  retrieveEvidenceForClaim,
  retrieveEvidenceForClaims,
} from '@/lib/retrieval/waterfall';
import type { EvidenceSnippet, ExtractedClaim } from '@/lib/types';

describe('Fact-Check RSS caching and Option A retrieval waterfall', () => {
  let cacheStore: UseStore;

  beforeEach(async () => {
    cacheStore = createStore('um-actually-rss-test-db', 'cache');
    await clear(cacheStore);
  });

  it('caches direct fact-check RSS feeds in IndexedDB and matches claims by keywords', async () => {
    const rssXml = `
      <rss><channel>
        <item>
          <title>Fact check: Viral claim about microwave water killing plants</title>
          <link>https://www.snopes.com/fact-check/microwave-water/</link>
          <description>Botany tests show boiled and cooled water has no harmful effect.</description>
        </item>
        <item>
          <title>Fact check: Sports championship trophy weight</title>
          <link>https://www.snopes.com/fact-check/trophy-weight/</link>
          <description>The trophy weighs 35 pounds.</description>
        </item>
      </channel></rss>
    `;

    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(rssXml));
    const feed = { id: 'snopes', publisher: 'Snopes', url: 'https://www.snopes.com/feed/' };

    const first = await loadFactCheckFeedItems(feed, { fetchImpl, cacheStore, now: 1000 });
    const second = await loadFactCheckFeedItems(feed, { fetchImpl, cacheStore, now: 2000 });

    expect(first).toHaveLength(2);
    expect(second).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const matched = matchFactCheckRssItems('microwave water kills plants', first);
    expect(matched).toHaveLength(1);
    expect(matched[0]?.url).toContain('microwave-water');
  });

  it('deduplicates snippets, prioritizes fact-checks, and caps at 5 snippets <= MAX_SNIPPET_CHARS', () => {
    const longText = 'A'.repeat(700);
    const items: EvidenceSnippet[] = [
      { sourceType: 'gdelt', title: 'Story One', publisher: 'A', snippet: longText, url: 'https://a.com/1' },
      { sourceType: 'google_news', title: 'Story One!', publisher: 'B', snippet: 'dup headline', url: 'https://b.com/1' },
      { sourceType: 'wikipedia', title: 'Wiki Entry', publisher: 'Wikipedia', snippet: 'fact', url: 'https://wiki.org/1' },
      { sourceType: 'fact_check_rss', title: 'Debunk', publisher: 'Snopes', snippet: 'false', url: 'https://snopes.com/1' },
      { sourceType: 'wikidata', title: 'Entity', publisher: 'Wikidata', snippet: 'meta', url: 'https://wikidata.org/1' },
      { sourceType: 'google_news', title: 'News Two', publisher: 'C', snippet: 'n2', url: 'https://c.com/2' },
      { sourceType: 'gdelt', title: 'News Three', publisher: 'D', snippet: 'n3', url: 'https://d.com/3' },
    ];

    const budgeted = dedupeAndBudgetSnippets(items);
    expect(budgeted).toHaveLength(MAX_SNIPPETS_PER_CLAIM);
    expect(budgeted[0]?.sourceType).toBe('fact_check_rss');
    expect(budgeted.every((s) => s.snippet.length <= MAX_SNIPPET_CHARS)).toBe(true);
  });

  it('filters irrelevant fact-check and wikipedia noise so matching news reaches Stage B', () => {
    const items: EvidenceSnippet[] = [
      {
        sourceType: 'fact_check_rss',
        title: 'Did Abraham Lincoln challenge a rival to a sword fight?',
        publisher: 'PolitiFact',
        snippet: 'History check about Abraham Lincoln.',
        url: 'https://politifact.com/lincoln',
      },
      {
        sourceType: 'wikipedia',
        title: 'Massachusetts',
        publisher: 'Wikipedia',
        snippet: 'State in New England.',
        url: 'https://en.wikipedia.org/wiki/Massachusetts',
      },
      {
        sourceType: 'google_news',
        title: 'US and China agree to six month trade truce extension',
        publisher: 'Reuters',
        snippet: 'Trade truce extended until July 10.',
        url: 'https://news.google.com/trade-truce',
      },
    ];

    const ranked = dedupeAndBudgetSnippets(
      items,
      5,
      'US China trade truce extension six months',
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.url).toBe('https://news.google.com/trade-truce');
  });

  it('queries Google News on evergreen claims and falls back to searchQueries[1] when hits are sparse', async () => {
    const seenUrls: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('en.wikipedia.org/w/api.php')) {
        return new Response(
          JSON.stringify({
            query: {
              search: [
                { title: 'History of tariffs', snippet: 'Tariffs since 1790' },
                { title: 'Iran war', snippet: 'Global oil disruption' },
              ],
            },
          }),
        );
      }
      if (url.includes('/page/summary/')) {
        return new Response(
          JSON.stringify({
            title: 'History of tariffs',
            type: 'standard',
            extract: 'Tariffs have historically played a role since 1790.',
          }),
        );
      }
      if (url.includes('news.google.com/rss/search')) {
        if (url.includes('auto+industry+losses')) {
          return new Response(
            `<rss><channel>
              <item><title>Auto industry faces $103 billion tariff hit - Reuters</title><link>https://news.google.com/auto-1</link><source>Reuters</source></item>
              <item><title>Automakers tally $103 billion tariff cost - AP</title><link>https://news.google.com/auto-2</link><source>AP</source></item>
            </channel></rss>`,
          );
        }
        return new Response('<rss><channel></channel></rss>');
      }
      return new Response('{}');
    });

    const claim: ExtractedClaim = {
      id: 'c-auto',
      startSec: 100,
      endSec: 110,
      claimText: 'The auto industry has taken a $103 billion hit from tariffs.',
      category: 'evergreen',
      searchQueries: ['auto tariffs 103 billion', 'auto industry losses 103 billion'],
    };

    const results = await retrieveEvidenceForClaim(claim, {
      fetchImpl,
      cacheStore,
      feeds: [],
    });
    expect(seenUrls.some((u) => u.includes('auto+industry+losses'))).toBe(true);
    expect(results.some((s) => s.url === 'https://news.google.com/auto-1')).toBe(true);
    expect(results.some((s) => s.url === 'https://news.google.com/auto-2')).toBe(true);
  });

  it('routes evergreen vs viral rumors and stays resilient when upstream endpoints fail', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('en.wikipedia.org/w/api.php')) {
        return new Response(
          JSON.stringify({ query: { search: [{ title: 'Earth', snippet: 'Third planet' }] } }),
        );
      }
      if (url.includes('/page/summary/Earth')) {
        return new Response(
          JSON.stringify({
            title: 'Earth',
            type: 'standard',
            extract: 'Earth is the third planet from the Sun.',
          }),
        );
      }
      if (url.includes('news.google.com')) {
        throw new Error('News RSS unreachable');
      }
      return new Response('{}');
    });

    const evergreen: ExtractedClaim = {
      id: 'c1',
      startSec: 10,
      endSec: 15,
      claimText: 'Earth is the third planet from the Sun.',
      category: 'evergreen',
      searchQueries: ['Earth planet'],
    };

    const rumor: ExtractedClaim = {
      id: 'c2',
      startSec: 30,
      endSec: 35,
      claimText: 'Viral claim about Earth',
      category: 'viral_rumor',
      searchQueries: ['Earth viral rumor'],
    };

    const bundleMap = await retrieveEvidenceForClaims([evergreen, rumor], {
      fetchImpl,
      cacheStore,
      feeds: [],
    });

    expect(bundleMap.get('c1')?.[0]?.publisher).toBe('Wikipedia');
    expect(Array.isArray(bundleMap.get('c2'))).toBe(true);

    // Also verifies single-claim helper does not throw on total outage.
    const downFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    expect(await retrieveEvidenceForClaim(rumor, { fetchImpl: downFetch, cacheStore, feeds: [] })).toEqual([]);
  });

  it('skips GDELT on the hot path when >=2 snippets are found and falls back to GDELT when sparse', async () => {
    const claim: ExtractedClaim = {
      id: 'c-gdelt',
      startSec: 15,
      endSec: 22,
      claimText: 'US and China extended their trade truce for six months.',
      category: 'current_event',
      searchQueries: ['US China trade truce'],
    };

    const richCalls: string[] = [];
    const richFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      richCalls.push(url);
      if (url.includes('news.google.com')) {
        return new Response(
          `<?xml version="1.0"?><rss version="2.0"><channel>
            <item><title>US China trade truce extended six months</title><link>https://news.google.com/1</link><description>Six month extension.</description><source>Reuters</source></item>
            <item><title>China US trade truce update</title><link>https://news.google.com/2</link><description>Truce extended.</description><source>AP</source></item>
          </channel></rss>`,
        );
      }
      return new Response('{}');
    });
    const richRes = await retrieveEvidenceForClaim(claim, {
      fetchImpl: richFetch,
      cacheStore,
      feeds: [],
    });
    expect(richRes.length).toBeGreaterThanOrEqual(2);
    expect(richCalls.some((u) => u.includes('api.gdeltproject.org'))).toBe(false);

    const sparseCalls: string[] = [];
    const sparseFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      sparseCalls.push(url);
      if (url.includes('api.gdeltproject.org')) {
        return new Response(
          JSON.stringify({
            articles: [
              {
                url: 'https://www.reuters.com/trade-truce',
                title: 'US and China extend trade truce for six months',
                domain: 'reuters.com',
                language: 'English',
              },
            ],
          }),
        );
      }
      return new Response('{}');
    });
    const sparseRes = await retrieveEvidenceForClaim(claim, {
      fetchImpl: sparseFetch,
      cacheStore,
      feeds: [],
    });
    expect(sparseCalls.some((u) => u.includes('api.gdeltproject.org'))).toBe(true);
    expect(sparseRes.some((s) => s.sourceType === 'gdelt')).toBe(true);
  });
});
