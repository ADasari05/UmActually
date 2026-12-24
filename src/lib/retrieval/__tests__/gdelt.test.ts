import { describe, expect, it, vi } from 'vitest';
import { fetchGdeltEvidence, filterGdeltArticles } from '@/lib/retrieval/gdelt';

describe('GDELT 2.0 Doc API adapter', () => {
  it('filters non-English items, deduplicates near-identical headlines, and down-ranks low-signal domains', () => {
    const filtered = filterGdeltArticles([
      {
        title: 'Global emissions hit record high!',
        url: 'https://www.msn.com/article-1',
        domain: 'msn.com',
        sourcelang: 'English',
      },
      {
        title: 'Global emissions hit record high',
        url: 'https://apnews.com/emissions',
        domain: 'apnews.com',
        sourcelang: 'English',
      },
      {
        title: 'Les émissions mondiales augmentent',
        url: 'https://example.fr/article',
        domain: 'example.fr',
        sourcelang: 'French',
      },
      {
        title: 'New solar record reported in 2026',
        url: 'https://www.reuters.com/solar',
        domain: 'reuters.com',
        sourcelang: 'English',
      },
      {
        title: 'Press release about solar battery',
        url: 'https://www.prnewswire.com/solar-pr',
        domain: 'prnewswire.com',
        sourcelang: 'English',
      },
    ]);

    expect(filtered.map((item) => item.publisher)).toEqual([
      'reuters.com',
      'msn.com',
      'prnewswire.com',
    ]);
  });

  it('returns empty array safely when GDELT returns non-JSON error text', async () => {
    const badFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Query too short or rate limited', { status: 200 }));
    expect(await fetchGdeltEvidence('x', badFetch)).toEqual([]);

    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          articles: [
            {
              title: 'Senate passes funding bill',
              url: 'https://apnews.com/bill',
              domain: 'apnews.com',
              language: 'English',
            },
          ],
        }),
      ),
    );
    const items = await fetchGdeltEvidence('Senate funding bill', okFetch);
    expect(items).toHaveLength(1);
    expect(items[0]?.sourceType).toBe('gdelt');
  });
});
