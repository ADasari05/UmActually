import { describe, expect, it, vi } from 'vitest';
import {
  fetchWikidataEvidence,
  fetchWikipediaEvidence,
  queryWikiKnowledge,
} from '@/lib/retrieval/wikipedia';

describe('Wikipedia and Wikidata adapter', () => {
  it('fetches MediaWiki search hits then REST summaries, skipping disambiguation pages', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('w/api.php')) {
        return new Response(
          JSON.stringify({
            query: {
              search: [
                { title: 'Mercury', snippet: 'Mercury disambig' },
                {
                  title: 'Mercury (planet)',
                  snippet: 'Orbital period is 87.97 Earth days around the Sun.',
                },
              ],
            },
          }),
        );
      }
      if (url.includes('/page/summary/Mercury_(planet)')) {
        return new Response(
          JSON.stringify({
            title: 'Mercury (planet)',
            type: 'standard',
            extract: 'Mercury is the smallest planet in the Solar System.',
            content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Mercury_(planet)' } },
          }),
        );
      }
      return new Response(JSON.stringify({ title: 'Mercury', type: 'disambiguation' }));
    });

    const snippets = await fetchWikipediaEvidence('Mercury planet', fetchImpl);
    expect(snippets).toHaveLength(1);
    expect(snippets[0]).toMatchObject({
      sourceType: 'wikipedia',
      title: 'Mercury (planet)',
      publisher: 'Wikipedia',
      url: 'https://en.wikipedia.org/wiki/Mercury_(planet)',
    });
    expect(snippets[0]?.snippet).toContain('Orbital period is 87.97 Earth days');
    expect(
      (fetchImpl.mock.calls[0]?.[1]?.headers as Record<string, string>)['Api-User-Agent'],
    ).toContain('UmActually');
  });

  it('parses Wikidata entities and handles partial network failures safely', async () => {
    const makeWdResponse = () =>
      new Response(
        JSON.stringify({
          search: [
            {
              id: 'Q308',
              label: 'Mercury',
              description: 'innermost planet in the Solar System',
              concepturi: 'https://www.wikidata.org/entity/Q308',
            },
            { id: 'Q999', label: 'NoDesc' },
          ],
        }),
      );
    const wdFetch = vi.fn<typeof fetch>().mockImplementation(async () => makeWdResponse());
    const wd = await fetchWikidataEvidence('Mercury', wdFetch);
    expect(wd).toHaveLength(1);
    expect(wd[0]?.snippet).toContain('innermost planet');

    const mixedFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      if (String(input).includes('wikipedia.org')) {
        throw new Error('Wikipedia down');
      }
      return makeWdResponse();
    });
    const combined = await queryWikiKnowledge('Mercury', mixedFetch);
    expect(combined).toHaveLength(1);
    expect(combined[0]?.sourceType).toBe('wikidata');
  });
});
