import { XMLParser } from 'fast-xml-parser';
import type { EvidenceSnippet } from '@/lib/types';

export const FACT_CHECK_SITES_QUERY =
  '(site:snopes.com OR site:politifact.com OR site:factcheck.org OR site:apnews.com/hub/ap-fact-check OR site:reuters.com/fact-check)';

export const RSS_FETCH_TIMEOUT_MS = 6_000;

export async function fetchWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number = RSS_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function sanitizeSearchQuery(query: string, maxWords?: number): string {
  const cleaned = query
    .replace(/\b(?:site|inurl|intitle|filetype):[^\s)]+/gi, ' ')
    .replace(/\b(?:OR|AND)\b/g, ' ')
    .replace(/["'()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!maxWords) return cleaned;
  return cleaned.split(' ').filter(Boolean).slice(0, maxWords).join(' ');
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
});

function stripHtml(input: string): string {
  return input
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function readText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object' && value !== null && '#text' in value) {
    return String((value as { '#text': unknown })['#text'] ?? '').trim();
  }
  return '';
}

function toArray<T>(value: T | T[] | undefined): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

export function parseGoogleNewsRss(
  xml: string,
  sourceType: EvidenceSnippet['sourceType'] = 'google_news',
  maxItems: number = 5,
): EvidenceSnippet[] {
  if (!xml || typeof xml !== 'string') return [];

  let parsed: unknown;
  try {
    parsed = xmlParser.parse(xml);
  } catch {
    return [];
  }

  const rss = (parsed as { rss?: { channel?: { item?: unknown } } }).rss;
  const items = toArray(rss?.channel?.item as Array<Record<string, unknown>> | Record<string, unknown> | undefined);

  const snippets: EvidenceSnippet[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rawTitle = stripHtml(readText(item.title));
    const link = readText(item.link);
    if (!rawTitle || !link) continue;

    const source = readText(item.source);
    const title =
      source && rawTitle.endsWith(` - ${source}`)
        ? rawTitle.slice(0, rawTitle.length - source.length - 3).trim()
        : rawTitle;
    const description = stripHtml(readText(item.description));
    const pubDate = readText(item.pubDate);

    snippets.push({
      sourceType,
      title,
      publisher: source || 'Google News',
      publishedAt: pubDate || undefined,
      snippet: (description && description !== rawTitle ? description : title).slice(0, 500),
      url: link,
    });

    if (snippets.length >= maxItems) break;
  }

  return snippets;
}

export function buildGoogleNewsRssUrl(query: string): string {
  const url = new URL('https://news.google.com/rss/search');
  url.searchParams.set('q', query.trim());
  url.searchParams.set('hl', 'en-US');
  url.searchParams.set('gl', 'US');
  url.searchParams.set('ceid', 'US:en');
  return url.toString();
}

export async function fetchGoogleNewsEvidence(
  query: string,
  fetchImpl: typeof fetch = fetch,
  maxItems: number = 5,
): Promise<EvidenceSnippet[]> {
  const cleaned = sanitizeSearchQuery(query, 8);
  if (!cleaned) return [];

  const response = await fetchWithTimeout(buildGoogleNewsRssUrl(cleaned), fetchImpl);
  if (!response.ok) return [];
  const xml = await response.text();
  return parseGoogleNewsRss(xml, 'google_news', maxItems);
}

export async function fetchFactCheckNewsEvidence(
  query: string,
  fetchImpl: typeof fetch = fetch,
  maxItems: number = 4,
): Promise<EvidenceSnippet[]> {
  const cleaned = sanitizeSearchQuery(query, 6);
  if (!cleaned) return [];

  const scopedQuery = `${cleaned} ${FACT_CHECK_SITES_QUERY}`;
  const response = await fetchWithTimeout(buildGoogleNewsRssUrl(scopedQuery), fetchImpl);
  if (!response.ok) return [];
  const xml = await response.text();
  return parseGoogleNewsRss(xml, 'fact_check_rss', maxItems);
}
