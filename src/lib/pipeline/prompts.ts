import type { GroundingSource } from '@/lib/providers/types';
import type {
  ClaimCategory,
  EvidenceSnippet,
  ExtractedClaim,
  FactCheckVerdict,
  ProviderId,
  VerdictType,
} from '@/lib/types';
import type { TranscriptBlock } from '@/lib/youtube/captions';

// Parser-side safety ceiling against runaway LLM JSON output; prompt itself is uncapped.
export const MAX_CLAIMS_PER_BLOCK = 25;

const VALID_CATEGORIES: ReadonlySet<string> = new Set<ClaimCategory>([
  'evergreen',
  'current_event',
  'viral_rumor',
]);

const VALID_VERDICTS: ReadonlySet<string> = new Set<VerdictType>([
  'true',
  'false',
  'misleading',
  'unverified',
]);

function extractBalancedFrom(text: string, start: number, openChar: string, closeChar: string): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

function tryParseJson(candidate: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(candidate) as unknown };
  } catch {
    return { ok: false };
  }
}

export function extractJsonFromLlmText(rawText: string): unknown {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const unfenced = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const direct = tryParseJson(unfenced);
  if (direct.ok) return direct.value;

  // Try every embedded fenced code block (handles prose/citations before or after the block).
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(withoutThink)) !== null) {
    const inner = match[1]?.trim();
    if (!inner) continue;
    const parsedFence = tryParseJson(inner);
    if (parsedFence.ok) return parsedFence.value;
  }

  // Scan all balanced {...} candidates first so inline [1] citations cannot hijack parsing.
  for (const [openChar, closeChar] of [
    ['{', '}'],
    ['[', ']'],
  ] as const) {
    let idx = withoutThink.indexOf(openChar);
    while (idx !== -1) {
      const sliced = extractBalancedFrom(withoutThink, idx, openChar, closeChar);
      if (sliced) {
        const parsed = tryParseJson(sliced);
        if (parsed.ok) return parsed.value;
      }
      idx = withoutThink.indexOf(openChar, idx + 1);
    }
  }

  throw new Error('Could not extract valid JSON from LLM response.');
}

export function buildStageAPrompt(
  block: TranscriptBlock,
  videoTitle: string,
): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    'You are an objective fact-checking claim extractor.',
    'Scan the ENTIRE timestamped YouTube transcript from start to finish and extract EVERY distinct, verifiable factual claim.',
    'Include statistics, dates, named policy or legal actions, historical facts, scientific claims, specific reported events, and disputed or partisan factual assertions.',
    'Keep factual assertions, numbers, and causal claims even when wrapped in hedged or opinionated phrasing (e.g. "I think unemployment ticked down 0.1%"). Prioritize specific figures and controversial assertions over safe headline summaries.',
    'Exclude ONLY pure value judgments (e.g. "a permanent deal would be better"), open-ended predictions, jokes, sponsorships, greetings, and vague commentary with no underlying checkable fact.',
    'Merge repeated mentions of the exact same claim within a block into one entry at its first appearance.',
    'Use raw integer seconds from the [123s] markers for startSec and endSec (NOT MM:SS or MMSS format).',
    'Return strict JSON with shape: {"claims":[{"startSec":number,"endSec":number,"claimText":string,"category":"evergreen"|"current_event"|"viral_rumor","searchQueries":string[]}]}',
    'Provide 1-2 short 3-6 word keyword searchQueries per claim (no full sentences, no search operators). If no verifiable factual claims exist, return {"claims":[]}.',
  ].join('\n');

  const transcriptText =
    block.segments.length > 0
      ? block.segments.map((seg) => `[${Math.floor(seg.startSec)}s] ${seg.text}`).join('\n')
      : block.formattedText;

  const userPrompt = [
    `Video title: ${videoTitle || 'Untitled video'}`,
    `Block range: ${Math.floor(block.startSec)}s to ${Math.ceil(block.endSec)}s`,
    'Transcript:',
    transcriptText,
  ].join('\n');

  return { systemPrompt, userPrompt };
}

export function parseStageAResponse(
  rawText: string,
  block: TranscriptBlock,
): ExtractedClaim[] {
  const parsed = extractJsonFromLlmText(rawText);
  const rawList = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { claims?: unknown }).claims)
      ? (parsed as { claims: unknown[] }).claims
      : [];

  const minSec = Math.max(0, block.startSec);
  const maxSec = Math.max(minSec + 1, block.endSec);
  const claims: ExtractedClaim[] = [];

  for (let i = 0; i < rawList.length && claims.length < MAX_CLAIMS_PER_BLOCK; i += 1) {
    const item = rawList[i];
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;

    const claimText = typeof rec.claimText === 'string' ? rec.claimText.trim() : '';
    if (!claimText) continue;

    const rawStartCandidate = rec.startSec ?? rec.start_sec;
    const rawStart =
      typeof rawStartCandidate === 'number' && Number.isFinite(rawStartCandidate)
        ? rawStartCandidate
        : minSec;
    const startSec = Math.min(Math.max(rawStart, minSec), maxSec);
    const rawEndCandidate = rec.endSec ?? rec.end_sec;
    const rawEnd =
      typeof rawEndCandidate === 'number' && Number.isFinite(rawEndCandidate)
        ? rawEndCandidate
        : startSec + 10;
    const endSec = Math.min(Math.max(rawEnd, startSec + 1), maxSec + 10);

    const category: ClaimCategory =
      typeof rec.category === 'string' && VALID_CATEGORIES.has(rec.category)
        ? (rec.category as ClaimCategory)
        : 'current_event';

    const rawQueries = Array.isArray(rec.searchQueries)
      ? rec.searchQueries
          .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
          .map((q) => q.trim())
          .slice(0, 2)
      : [];

    claims.push({
      id: `b${block.blockIndex}-c${claims.length + 1}`,
      startSec,
      endSec,
      claimText,
      category,
      searchQueries: rawQueries.length > 0 ? rawQueries : [claimText.slice(0, 80)],
    });
  }

  return claims;
}

export function buildStageBPrompt(
  claims: ExtractedClaim[],
  evidenceByClaimId: Map<string, EvidenceSnippet[]>,
  videoTitle: string,
): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    'You are a careful, impartial fact-checker.',
    'Evaluate EACH claim using the provided live evidence snippets (and live web search if available), PLUS reliable established factual knowledge:',
    '- Prioritize retrieved live snippets and live web search for recent events, current officeholders, and specific numbers.',
    '- For well-established historical, scientific, legal, or pre-cutoff facts, you may use your reliable general knowledge even if snippets are incomplete.',
    '- "true": live evidence or reliable established knowledge directly supports the core factual claim.',
    '- "false": live evidence or reliable established knowledge directly contradicts the claim.',
    '- "misleading": provided evidence or established facts show the claim mixes a real fact with an exaggerated number, missing crucial context, or distorted framing.',
    '- "unverified": ONLY for recent/post-cutoff statistics or obscure claims where neither live evidence nor reliable knowledge can confirm or refute it.',
    'Keep each explanation concise (1-2 neutral sentences).',
    'Cite verbatim URLs from that claim\'s evidence array in sourceUrls whenever retrieved snippets support the verdict (use [] if relying solely on established knowledge with no matching snippet).',
    'Return strict JSON with shape: {"verdicts":[{"id":string,"verdict":"true"|"false"|"misleading"|"unverified","explanation":string,"sourceUrls":string[]}]}',
    'Output ONLY raw valid JSON matching that schema — no markdown fences, prose, or preamble.',
  ].join('\n');

  const payload = claims.map((claim) => ({
    id: claim.id,
    claimText: claim.claimText,
    evidence: (evidenceByClaimId.get(claim.id) ?? []).map((snippet) => ({
      title: snippet.title,
      publisher: snippet.publisher,
      ...(snippet.publishedAt ? { publishedAt: snippet.publishedAt } : {}),
      url: snippet.url,
      snippet: snippet.snippet,
    })),
  }));

  const userPrompt = [
    `Video title: ${videoTitle || 'Untitled video'}`,
    'Claims and retrieved evidence:',
    JSON.stringify(payload),
  ].join('\n');

  return { systemPrompt, userPrompt };
}

const GROUNDING_STOP_WORDS: ReadonlySet<string> = new Set([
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
  'about',
  'into',
  'more',
  'than',
  'they',
  'their',
  'said',
  'says',
  'not',
  'but',
  'its',
]);

function matchGroundingSourcesForClaim(
  claimText: string,
  groundingSources: GroundingSource[],
  isSingleClaim: boolean,
): GroundingSource[] {
  if (groundingSources.length === 0) return [];
  if (isSingleClaim) return groundingSources.slice(0, 2);

  const tokens = Array.from(
    new Set(
      claimText
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !GROUNDING_STOP_WORDS.has(t)),
    ),
  );
  if (tokens.length === 0) return [];

  const scored: Array<{ score: number; source: GroundingSource }> = [];
  for (const source of groundingSources) {
    const haystack = `${source.title} ${source.url}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (haystack.includes(token)) score += 1;
    }
    if (score >= 1) {
      scored.push({ score, source });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((entry) => entry.source);
}

export function parseStageBResponse(
  rawText: string,
  context: {
    videoId: string;
    claims: ExtractedClaim[];
    evidenceByClaimId: Map<string, EvidenceSnippet[]>;
    groundingSources?: GroundingSource[];
    providerUsed: ProviderId;
    modelUsed: string;
    checkedAt?: number;
  },
): FactCheckVerdict[] {
  const parsed = extractJsonFromLlmText(rawText);
  const rawList = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { verdicts?: unknown }).verdicts)
      ? (parsed as { verdicts: unknown[] }).verdicts
      : [];

  const claimsById = new Map(context.claims.map((c) => [c.id, c]));
  const verdictsById = new Map<string, FactCheckVerdict>();
  const checkedAt = context.checkedAt ?? Date.now();

  for (const item of rawList) {
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;

    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const claim = claimsById.get(id);
    if (!claim) continue;

    const rawVerdict = typeof rec.verdict === 'string' ? rec.verdict.toLowerCase().trim() : '';
    const verdict: VerdictType = VALID_VERDICTS.has(rawVerdict)
      ? (rawVerdict as VerdictType)
      : 'unverified';

    const explanation =
      typeof rec.explanation === 'string' && rec.explanation.trim()
        ? rec.explanation.trim()
        : 'Insufficient evidence retrieved to verify this claim.';

    // Strictly whitelist source URLs against retrieved evidence snippets or live grounding sources.
    const allowedSnippets = context.evidenceByClaimId.get(id) ?? [];
    const allowedByUrl = new Map<string, GroundingSource>(
      allowedSnippets.map((s) => [s.url, { title: s.title, publisher: s.publisher, url: s.url }]),
    );
    for (const source of context.groundingSources ?? []) {
      if (!allowedByUrl.has(source.url)) {
        allowedByUrl.set(source.url, source);
      }
    }

    const requestedUrls = Array.isArray(rec.sourceUrls)
      ? rec.sourceUrls.filter((u): u is string => typeof u === 'string')
      : [];

    const sources: FactCheckVerdict['sources'] = [];
    const seen = new Set<string>();
    for (const url of requestedUrls) {
      const matched = allowedByUrl.get(url);
      if (!matched || seen.has(matched.url)) continue;
      seen.add(matched.url);
      sources.push({
        title: matched.title,
        publisher: matched.publisher,
        url: matched.url,
      });
    }

    if (
      verdict !== 'unverified' &&
      sources.length === 0 &&
      context.groundingSources &&
      context.groundingSources.length > 0
    ) {
      const matchedGrounding = matchGroundingSourcesForClaim(
        claim.claimText,
        context.groundingSources,
        context.claims.length === 1,
      );
      for (const source of matchedGrounding) {
        if (seen.has(source.url)) continue;
        seen.add(source.url);
        sources.push({
          title: source.title,
          publisher: source.publisher,
          url: source.url,
        });
      }
    }

    verdictsById.set(id, {
      id: `${context.videoId}:${id}`,
      videoId: context.videoId,
      startSec: claim.startSec,
      endSec: claim.endSec,
      claimText: claim.claimText,
      verdict,
      explanation,
      sources,
      providerUsed: context.providerUsed,
      modelUsed: context.modelUsed,
      checkedAt,
    });
  }

  return Array.from(verdictsById.values()).sort((a, b) => a.startSec - b.startSec);
}
