import type {
  ClaimCategory,
  EvidenceSnippet,
  ExtractedClaim,
  FactCheckVerdict,
  ProviderId,
  VerdictType,
} from '@/lib/types';
import type { TranscriptBlock } from '@/lib/youtube/captions';

export const MAX_CLAIMS_PER_BLOCK = 12;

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

function extractBalancedJson(text: string): string | null {
  const firstObj = text.indexOf('{');
  const firstArr = text.indexOf('[');
  let start = -1;
  let openChar = '';
  let closeChar = '';

  if (firstObj !== -1 && (firstArr === -1 || firstObj < firstArr)) {
    start = firstObj;
    openChar = '{';
    closeChar = '}';
  } else if (firstArr !== -1) {
    start = firstArr;
    openChar = '[';
    closeChar = ']';
  } else {
    return null;
  }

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

export function extractJsonFromLlmText(rawText: string): unknown {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const unfenced = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(unfenced) as unknown;
  } catch {
    const sliced = extractBalancedJson(withoutThink);
    if (!sliced) {
      throw new Error('Could not extract valid JSON from LLM response.');
    }
    return JSON.parse(sliced) as unknown;
  }
}

export function buildStageAPrompt(
  block: TranscriptBlock,
  videoTitle: string,
): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    'You are an objective fact-checking claim extractor.',
    `Extract AT MOST ${MAX_CLAIMS_PER_BLOCK} highest-signal, verifiable factual claims from the timestamped YouTube transcript.`,
    'Include statistics, dates, historical facts, scientific claims, direct quotes, current events, and viral rumors.',
    'Ignore opinions, predictions, jokes, sponsorships, greetings, and subjective commentary.',
    'Return strict JSON with shape: {"claims":[{"startSec":number,"endSec":number,"claimText":string,"category":"evergreen"|"current_event"|"viral_rumor","searchQueries":string[]}]}',
    'Provide 1-2 concise searchQueries per claim. If no verifiable factual claims exist, return {"claims":[]}.',
  ].join('\n');

  const userPrompt = [
    `Video title: ${videoTitle || 'Untitled video'}`,
    `Block range: ${Math.floor(block.startSec)}s to ${Math.ceil(block.endSec)}s`,
    'Transcript:',
    block.formattedText,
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

    const rawStart = typeof rec.startSec === 'number' && Number.isFinite(rec.startSec) ? rec.startSec : minSec;
    const startSec = Math.min(Math.max(rawStart, minSec), maxSec);
    const rawEnd = typeof rec.endSec === 'number' && Number.isFinite(rec.endSec) ? rec.endSec : startSec + 10;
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
    'Judge EACH claim STRICTLY using ONLY the provided evidence snippets for that claim.',
    'If evidence is insufficient, missing, or contradictory, mark verdict as "unverified" instead of guessing.',
    'Keep each explanation concise (1-2 neutral sentences).',
    'Cite ONLY URLs that appear verbatim in that claim\'s evidence snippets.',
    'Return strict JSON with shape: {"verdicts":[{"id":string,"verdict":"true"|"false"|"misleading"|"unverified","explanation":string,"sourceUrls":string[]}]}',
  ].join('\n');

  const payload = claims.map((claim) => ({
    id: claim.id,
    claimText: claim.claimText,
    evidence: (evidenceByClaimId.get(claim.id) ?? []).map((snippet) => ({
      title: snippet.title,
      publisher: snippet.publisher,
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

export function parseStageBResponse(
  rawText: string,
  context: {
    videoId: string;
    claims: ExtractedClaim[];
    evidenceByClaimId: Map<string, EvidenceSnippet[]>;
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

    // Strictly whitelist source URLs against the retrieved evidence snippets.
    const allowedSnippets = context.evidenceByClaimId.get(id) ?? [];
    const snippetByUrl = new Map(allowedSnippets.map((s) => [s.url, s]));

    const requestedUrls = Array.isArray(rec.sourceUrls)
      ? rec.sourceUrls.filter((u): u is string => typeof u === 'string')
      : [];

    const sources: FactCheckVerdict['sources'] = [];
    const seen = new Set<string>();
    for (const url of requestedUrls) {
      const matched = snippetByUrl.get(url);
      if (!matched || seen.has(matched.url)) continue;
      seen.add(matched.url);
      sources.push({
        title: matched.title,
        publisher: matched.publisher,
        url: matched.url,
      });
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
