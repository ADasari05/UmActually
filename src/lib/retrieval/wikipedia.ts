import type { EvidenceSnippet } from '@/lib/types';

const WIKI_USER_AGENT = 'UmActually/0.1.0 (https://github.com/ADasari05/UmActually)';
const WIKI_TIMEOUT_MS = 6_000;

function stripHtml(text: string): string {
  return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function truncateSnippet(text: string, maxLen: number = 550): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

async function fetchWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number = WIKI_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'Api-User-Agent': WIKI_USER_AGENT },
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchWikipediaEvidence(
  query: string,
  fetchImpl: typeof fetch = fetch,
  limit: number = 2,
): Promise<EvidenceSnippet[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const searchUrl = new URL('https://en.wikipedia.org/w/api.php');
  searchUrl.searchParams.set('action', 'query');
  searchUrl.searchParams.set('list', 'search');
  searchUrl.searchParams.set('format', 'json');
  searchUrl.searchParams.set('srlimit', '3');
  searchUrl.searchParams.set('srsearch', trimmed);

  const searchRes = await fetchWithTimeout(searchUrl.toString(), fetchImpl);
  if (!searchRes.ok) return [];

  const searchJson = (await searchRes.json()) as {
    query?: {
      search?: Array<{ title?: string; snippet?: string }>;
    };
  };

  const hits = (searchJson.query?.search ?? []).filter(
    (hit): hit is { title: string; snippet?: string } =>
      typeof hit.title === 'string' && hit.title.trim().length > 0,
  );

  const summaries = await Promise.allSettled(
    hits.slice(0, limit).map(async (hit): Promise<EvidenceSnippet | null> => {
      const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
        hit.title.replace(/ /g, '_'),
      )}`;
      const summaryRes = await fetchWithTimeout(summaryUrl, fetchImpl);
      if (summaryRes.ok) {
        const data = (await summaryRes.json()) as {
          title?: string;
          type?: string;
          extract?: string;
          content_urls?: { desktop?: { page?: string } };
        };
        if (data.type === 'disambiguation') return null;
        const extract = typeof data.extract === 'string' ? data.extract.trim() : '';
        if (!extract) return null;
        const hitSnippet = stripHtml(hit.snippet ?? '');
        const normalizedExtract = extract.toLowerCase();
        const combined =
          hitSnippet &&
          hitSnippet.length >= 20 &&
          !normalizedExtract.includes(hitSnippet.slice(0, 32).toLowerCase())
            ? `${extract} … ${hitSnippet}`
            : extract;
        return {
          sourceType: 'wikipedia',
          title: data.title?.trim() || hit.title,
          publisher: 'Wikipedia',
          snippet: truncateSnippet(combined),
          url:
            data.content_urls?.desktop?.page ||
            `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`,
        };
      }

      const fallback = stripHtml(hit.snippet ?? '');
      if (!fallback) return null;
      return {
        sourceType: 'wikipedia',
        title: hit.title,
        publisher: 'Wikipedia',
        snippet: truncateSnippet(fallback),
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`,
      };
    }),
  );

  return summaries
    .filter((res): res is PromiseFulfilledResult<EvidenceSnippet | null> => res.status === 'fulfilled')
    .map((res) => res.value)
    .filter((item): item is EvidenceSnippet => item !== null);
}

export async function fetchWikidataEvidence(
  query: string,
  fetchImpl: typeof fetch = fetch,
  limit: number = 2,
): Promise<EvidenceSnippet[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const url = new URL('https://www.wikidata.org/w/api.php');
  url.searchParams.set('action', 'wbsearchentities');
  url.searchParams.set('format', 'json');
  url.searchParams.set('language', 'en');
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('search', trimmed);

  const response = await fetchWithTimeout(url.toString(), fetchImpl);
  if (!response.ok) return [];

  const data = (await response.json()) as {
    search?: Array<{
      id?: string;
      label?: string;
      description?: string;
      concepturi?: string;
    }>;
  };

  return (data.search ?? [])
    .filter(
      (item): item is { id: string; label: string; description: string; concepturi?: string } =>
        typeof item.id === 'string' &&
        typeof item.label === 'string' &&
        typeof item.description === 'string' &&
        item.description.trim().length > 0,
    )
    .map((item) => ({
      sourceType: 'wikidata',
      title: item.label,
      publisher: 'Wikidata',
      snippet: truncateSnippet(`${item.label}: ${item.description}`),
      url: item.concepturi || `https://www.wikidata.org/wiki/${encodeURIComponent(item.id)}`,
    }));
}

export async function queryWikiKnowledge(
  query: string,
  fetchImpl: typeof fetch = fetch,
): Promise<EvidenceSnippet[]> {
  const results = await Promise.allSettled([
    fetchWikipediaEvidence(query, fetchImpl),
    fetchWikidataEvidence(query, fetchImpl),
  ]);

  const combined: EvidenceSnippet[] = [];
  for (const res of results) {
    if (res.status === 'fulfilled') {
      combined.push(...res.value);
    }
  }
  return combined;
}
