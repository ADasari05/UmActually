import type { UseStore } from 'idb-keyval';
import type { EvidenceSnippet, ExtractedClaim } from '@/lib/types';
import { fetchFactCheckRssEvidence, type FactCheckFeedConfig } from './factCheckRss';
import { fetchGdeltEvidence } from './gdelt';
import { fetchGoogleNewsEvidence } from './googleNews';
import { queryWikiKnowledge } from './wikipedia';

export const MAX_SNIPPETS_PER_CLAIM = 5;
export const MAX_SNIPPET_CHARS = 500;

export interface RetrievalOptions {
  fetchImpl?: typeof fetch;
  cacheStore?: UseStore;
  now?: number;
  maxSnippets?: number;
  feeds?: readonly FactCheckFeedConfig[];
}

const SOURCE_PRIORITY: Record<EvidenceSnippet['sourceType'], number> = {
  fact_check_rss: 0,
  google_news: 1,
  wikipedia: 2,
  wikidata: 3,
  gdelt: 4,
};

const STOP_WORDS: ReadonlySet<string> = new Set([
  'the',
  'and',
  'for',
  'that',
  'with',
  'this',
  'from',
  'have',
  'has',
  'had',
  'were',
  'was',
  'are',
  'been',
  'will',
  'would',
  'could',
  'should',
  'about',
  'into',
  'more',
  'than',
  'they',
  'their',
  'them',
  'said',
  'says',
  'just',
  'also',
  'very',
  'been',
  'not',
  'but',
  'you',
  'your',
  'our',
  'its',
]);

function normalizeKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeForRelevance(text: string): string[] {
  return Array.from(
    new Set(
      normalizeKey(text)
        .split(' ')
        .filter((token) => token.length >= 3 && !STOP_WORDS.has(token)),
    ),
  );
}

function computeOverlapScore(queryTokens: string[], snippet: EvidenceSnippet): number {
  if (queryTokens.length === 0) return 0;
  const titleTokens = new Set(tokenizeForRelevance(snippet.title));
  const bodyTokens = new Set(tokenizeForRelevance(snippet.snippet));
  let matched = 0;
  let titleBonus = 0;
  for (const token of queryTokens) {
    if (titleTokens.has(token)) {
      matched += 1;
      titleBonus += 0.35;
    } else if (bodyTokens.has(token)) {
      matched += 1;
    }
  }
  return matched + titleBonus;
}

function computeTokenMatches(queryTokens: string[], snippet: EvidenceSnippet): number {
  if (queryTokens.length === 0) return 0;
  const haystack = new Set(tokenizeForRelevance(`${snippet.title} ${snippet.snippet}`));
  let matches = 0;
  for (const token of queryTokens) {
    if (haystack.has(token)) matches += 1;
  }
  return matches;
}

function trimSnippet(text: string, maxChars: number = MAX_SNIPPET_CHARS): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

export function dedupeAndBudgetSnippets(
  snippets: EvidenceSnippet[],
  maxSnippets: number = MAX_SNIPPETS_PER_CLAIM,
  relevanceQuery?: string,
): EvidenceSnippet[] {
  const queryTokens = relevanceQuery ? tokenizeForRelevance(relevanceQuery) : [];
  const hasRelevance = queryTokens.length > 0;

  const filtered = hasRelevance
    ? snippets.filter((snippet) => {
        const matches = computeTokenMatches(queryTokens, snippet);
        if (queryTokens.length >= 2 && matches === 0) return false;
        if (
          snippet.sourceType === 'fact_check_rss' ||
          snippet.sourceType === 'wikipedia' ||
          snippet.sourceType === 'wikidata'
        ) {
          const minRequired = queryTokens.length >= 3 ? 2 : 1;
          return matches >= minRequired;
        }
        return matches >= 1;
      })
    : snippets;

  const sorted = [...filtered].sort((a, b) => {
    if (hasRelevance) {
      const scoreDiff =
        computeOverlapScore(queryTokens, b) - computeOverlapScore(queryTokens, a);
      if (Math.abs(scoreDiff) > 0.01) return scoreDiff;
    }
    return SOURCE_PRIORITY[a.sourceType] - SOURCE_PRIORITY[b.sourceType];
  });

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
  const primaryQuery = (claim.searchQueries[0] || claim.claimText).trim();
  if (!primaryQuery) return [];

  const fetchImpl = options.fetchImpl ?? fetch;
  const maxSnippets = options.maxSnippets ?? MAX_SNIPPETS_PER_CLAIM;
  const collected: EvidenceSnippet[] = [];

  const tasks: Array<Promise<EvidenceSnippet[]>> = [
    queryWikiKnowledge(primaryQuery, fetchImpl),
    fetchGoogleNewsEvidence(primaryQuery, fetchImpl, 5),
    fetchFactCheckRssEvidence(primaryQuery, options),
  ];

  const settled = await Promise.allSettled(tasks);
  for (const res of settled) {
    if (res.status === 'fulfilled') collected.push(...res.value);
  }

  const primaryRelevanceQuery = `${claim.claimText} ${primaryQuery}`;
  let budgeted = dedupeAndBudgetSnippets(collected, maxSnippets, primaryRelevanceQuery);

  const secondaryQuery = claim.searchQueries[1]?.trim();
  const hasDistinctSecondary =
    Boolean(secondaryQuery) && secondaryQuery!.toLowerCase() !== primaryQuery.toLowerCase();
  if (budgeted.length < 2 && (hasDistinctSecondary || claim.category === 'current_event')) {
    const fallbackTasks: Array<Promise<EvidenceSnippet[]>> = [];
    if (hasDistinctSecondary) {
      fallbackTasks.push(
        fetchGoogleNewsEvidence(secondaryQuery!, fetchImpl, 4),
        queryWikiKnowledge(secondaryQuery!, fetchImpl),
      );
    }
    // GDELT enforces 1 req/5s and frequently times out; keep it off the hot path.
    if (claim.category === 'current_event') {
      fallbackTasks.push(fetchGdeltEvidence(primaryQuery, fetchImpl, 4));
    }
    const fallbackSettled = await Promise.allSettled(fallbackTasks);
    for (const res of fallbackSettled) {
      if (res.status === 'fulfilled') collected.push(...res.value);
    }
    budgeted = dedupeAndBudgetSnippets(
      collected,
      maxSnippets,
      hasDistinctSecondary
        ? `${claim.claimText} ${primaryQuery} ${secondaryQuery}`
        : primaryRelevanceQuery,
    );
  }

  return budgeted;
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
