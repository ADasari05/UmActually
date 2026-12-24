import type { UseStore } from 'idb-keyval';
import type { EvidenceSnippet, ExtractedClaim } from '@/lib/types';
import { fetchFactCheckRssEvidence, type FactCheckFeedConfig } from './factCheckRss';
import { fetchGdeltEvidence } from './gdelt';
import { fetchGoogleNewsEvidence } from './googleNews';
import { queryWikiKnowledge } from './wikipedia';

export const MAX_SNIPPETS_PER_CLAIM = 5;
export const MAX_SNIPPET_CHARS = 280;

export interface RetrievalOptions {
  fetchImpl?: typeof fetch;
  cacheStore?: UseStore;
  now?: number;
  maxSnippets?: number;
  feeds?: readonly FactCheckFeedConfig[];
}

const SOURCE_PRIORITY: Record<EvidenceSnippet['sourceType'], number> = {
  fact_check_rss: 0,
  wikipedia: 1,
  wikidata: 2,
  google_news: 3,
  gdelt: 4,
};

function normalizeKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trimSnippet(text: string, maxChars: number = MAX_SNIPPET_CHARS): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

export function dedupeAndBudgetSnippets(
  snippets: EvidenceSnippet[],
  maxSnippets: number = MAX_SNIPPETS_PER_CLAIM,
): EvidenceSnippet[] {
  const sorted = [...snippets].sort(
    (a, b) => SOURCE_PRIORITY[a.sourceType] - SOURCE_PRIORITY[b.sourceType],
  );

  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const budgeted: EvidenceSnippet[] = [];

  for (const snippet of sorted) {
    const urlKey = snippet.url.trim().toLowerCase();
    const titleKey = normalizeKey(snippet.title);
    if (!urlKey || !titleKey) continue;
    if (seenUrls.has(urlKey) || seenTitles.has(titleKey)) continue;

    seenUrls.add(urlKey);
    seenTitles.add(titleKey);
    budgeted.push({
      ...snippet,
      snippet: trimSnippet(snippet.snippet),
    });

    if (budgeted.length >= maxSnippets) break;
  }

  return budgeted;
}

export async function retrieveEvidenceForClaim(
  claim: ExtractedClaim,
  options: RetrievalOptions = {},
): Promise<EvidenceSnippet[]> {
  const query = (claim.searchQueries[0] || claim.claimText).trim();
  if (!query) return [];

  const fetchImpl = options.fetchImpl ?? fetch;
  const maxSnippets = options.maxSnippets ?? MAX_SNIPPETS_PER_CLAIM;
  const collected: EvidenceSnippet[] = [];

  if (claim.category === 'evergreen') {
    const wiki = await queryWikiKnowledge(query, fetchImpl).catch(() => []);
    collected.push(...wiki);
    if (collected.length < 2) {
      const news = await fetchGoogleNewsEvidence(query, fetchImpl, 3).catch(() => []);
      collected.push(...news);
    }
  } else if (claim.category === 'viral_rumor') {
    const settled = await Promise.allSettled([
      fetchFactCheckRssEvidence(query, options),
      fetchGoogleNewsEvidence(query, fetchImpl, 3),
      queryWikiKnowledge(query, fetchImpl),
    ]);
    for (const res of settled) {
      if (res.status === 'fulfilled') collected.push(...res.value);
    }
  } else {
    const settled = await Promise.allSettled([
      queryWikiKnowledge(query, fetchImpl),
      fetchGoogleNewsEvidence(query, fetchImpl, 3),
      fetchGdeltEvidence(query, fetchImpl, 3),
      fetchFactCheckRssEvidence(query, options),
    ]);
    for (const res of settled) {
      if (res.status === 'fulfilled') collected.push(...res.value);
    }
  }

  return dedupeAndBudgetSnippets(collected, maxSnippets);
}

export async function retrieveEvidenceForClaims(
  claims: ExtractedClaim[],
  options: RetrievalOptions = {},
  concurrency: number = 4,
): Promise<Map<string, EvidenceSnippet[]>> {
  const results = new Map<string, EvidenceSnippet[]>();
  const queue = [...claims];

  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const claim = queue.shift();
      if (!claim) break;
      const snippets = await retrieveEvidenceForClaim(claim, options);
      results.set(claim.id, snippets);
    }
  });

  await Promise.all(workers);
  return results;
}
