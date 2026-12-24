import { describe, expect, it, vi } from 'vitest';
import {
  FACT_CHECK_SITES_QUERY,
  fetchFactCheckNewsEvidence,
  fetchGoogleNewsEvidence,
  parseGoogleNewsRss,
} from '@/lib/retrieval/googleNews';

describe('Google News RSS adapter', () => {
  it('parses single and multiple RSS items, strips HTML, and extracts publisher', () => {
    const singleXml = `
      <rss version="2.0"><channel>
        <item>
          <title>NASA confirms water ice on Moon - Reuters</title>
          <link>https://news.google.com/articles/1</link>
          <pubDate>Tue, 22 Dec 2026 10:00:00 GMT</pubDate>
          <source url="https://reuters.com">Reuters</source>
          <description><![CDATA[<a href="https://reuters.com">Detailed lunar ice findings &amp; data.</a>]]></description>
        </item>
      </channel></rss>
    `;
    const single = parseGoogleNewsRss(singleXml);
    expect(single).toEqual([
      {
        sourceType: 'google_news',
        title: 'NASA confirms water ice on Moon',
        publisher: 'Reuters',
        publishedAt: 'Tue, 22 Dec 2026 10:00:00 GMT',
        snippet: 'Detailed lunar ice findings & data.',
        url: 'https://news.google.com/articles/1',
      },
    ]);

    expect(parseGoogleNewsRss('<broken')).toEqual([]);
  });

  it('builds general and fact-check-scoped RSS queries cleanly', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          `<rss><channel><item><title>Fact Check: Claim is false - Snopes</title><link>https://snopes.com/fact-check/x</link><source>Snopes</source></item></channel></rss>`,
        ),
    );

    const general = await fetchGoogleNewsEvidence('moon landing', fetchImpl);
    expect(general).toHaveLength(1);
    expect(general[0]?.sourceType).toBe('google_news');

    const scoped = await fetchFactCheckNewsEvidence('moon landing', fetchImpl);
    expect(scoped).toHaveLength(1);
    expect(scoped[0]?.sourceType).toBe('fact_check_rss');
    const scopedUrl = new URL(String(fetchImpl.mock.calls[1]?.[0]));
    expect(scopedUrl.searchParams.get('q')).toContain(FACT_CHECK_SITES_QUERY);
  });
});
