import type { EvidenceSnippet } from '@/lib/types';

export const LOW_SIGNAL_DOMAINS: ReadonlySet<string> = new Set([
  'msn.com',
  'yahoo.com',
  'prnewswire.com',
  'globenewswire.com',
  'einnews.com',
  'biztoc.com',
]);

export interface GdeltArticle {
  url?: string;
  title?: string;
  seendate?: string;
  domain?: string;
  language?: string;
  sourcelang?: string;
}

function normalizeHeadline(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLowSignalDomain(domain: string): boolean {
  const lower = domain.toLowerCase();
  for (const blocked of LOW_SIGNAL_DOMAINS) {
    if (lower === blocked || lower.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

export function filterGdeltArticles(
  articles: GdeltArticle[],
  maxItems: number = 4,
): EvidenceSnippet[] {
  const seenHeadlines = new Set<string>();
  const primary: EvidenceSnippet[] = [];
  const secondary: EvidenceSnippet[] = [];

  for (const article of articles) {
    const lang = (article.sourcelang || article.language || '').toLowerCase();
    if (lang && lang !== 'english' && lang !== 'en') continue;

    const url = article.url?.trim() ?? '';
    const title = article.title?.trim() ?? '';
    if (!url || !title) continue;

    const normalized = normalizeHeadline(title);
    if (!normalized || seenHeadlines.has(normalized)) continue;
    seenHeadlines.add(normalized);

    const publisher = article.domain?.trim() || new URL(url).hostname.replace(/^www\./, '');
    const snippet: EvidenceSnippet = {
      sourceType: 'gdelt',
      title,
      publisher,
      publishedAt: article.seendate?.trim() || undefined,
      snippet: title.slice(0, 280),
      url,
    };

    if (isLowSignalDomain(publisher)) {
      secondary.push(snippet);
    } else {
      primary.push(snippet);
    }
  }

  return [...primary, ...secondary].slice(0, maxItems);
}

export async function fetchGdeltEvidence(
  query: string,
  fetchImpl: typeof fetch = fetch,
  maxItems: number = 4,
): Promise<EvidenceSnippet[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const url = new URL('https://api.gdeltproject.org/api/v2/doc/doc');
  url.searchParams.set('query', trimmed);
  url.searchParams.set('mode', 'ArtList');
  url.searchParams.set('maxrecords', '10');
  url.searchParams.set('format', 'json');
  url.searchParams.set('sort', 'HybridRel');

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2_500);
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) return [];
    const text = (await response.text()).trim();
    if (!text.startsWith('{')) return [];
    const data = JSON.parse(text) as { articles?: GdeltArticle[] };
    return filterGdeltArticles(Array.isArray(data.articles) ? data.articles : [], maxItems);
  } catch {
    return [];
  }
}
