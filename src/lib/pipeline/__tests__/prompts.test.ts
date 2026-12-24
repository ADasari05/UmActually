import { describe, expect, it } from 'vitest';
import {
  MAX_CLAIMS_PER_BLOCK,
  buildStageAPrompt,
  buildStageBPrompt,
  extractJsonFromLlmText,
  parseStageAResponse,
  parseStageBResponse,
} from '@/lib/pipeline/prompts';
import type { EvidenceSnippet, ExtractedClaim } from '@/lib/types';
import type { TranscriptBlock } from '@/lib/youtube/captions';

const SAMPLE_BLOCK: TranscriptBlock = {
  blockIndex: 0,
  startSec: 10,
  endSec: 300,
  segments: [{ startSec: 10, durationSec: 5, text: 'The Eiffel Tower is 330 meters tall.' }],
  formattedText: '[00:10] The Eiffel Tower is 330 meters tall.',
};

describe('Stage A/B prompts and defensive JSON parsing', () => {
  it('strips <think> reasoning tags and markdown code fences before parsing JSON', () => {
    const raw = `<think>Let me analyze the transcript carefully.</think>\n\`\`\`json\n{"claims":[{"startSec":12,"endSec":20,"claimText":"Test"}]}\n\`\`\``;
    expect(extractJsonFromLlmText(raw)).toEqual({
      claims: [{ startSec: 12, endSec: 20, claimText: 'Test' }],
    });
  });

  it('caps Stage A claims at 12, clamps timestamps, and drops malformed items', () => {
    const noisyClaims = Array.from({ length: 16 }, (_, idx) => ({
      startSec: idx === 0 ? -50 : 20 + idx,
      endSec: idx === 0 ? 500 : 30 + idx,
      claimText: idx === 2 ? '   ' : `Claim #${idx + 1}`,
      category: idx % 2 === 0 ? 'evergreen' : 'unknown_cat',
      searchQueries: ['query one', 'query two', 'query three'],
    }));

    const parsed = parseStageAResponse(JSON.stringify({ claims: noisyClaims }), SAMPLE_BLOCK);
    expect(parsed).toHaveLength(MAX_CLAIMS_PER_BLOCK);
    expect(parsed[0]?.startSec).toBe(10);
    expect(parsed[0]?.endSec).toBe(310);
    expect(parsed[0]?.searchQueries).toEqual(['query one', 'query two']);
    expect(parsed[1]?.category).toBe('current_event');
    expect(parsed.every((c) => c.claimText.trim().length > 0)).toBe(true);

    const prompt = buildStageAPrompt(SAMPLE_BLOCK, 'Paris Architecture');
    expect(prompt.userPrompt).toContain('Paris Architecture');
    expect(prompt.systemPrompt).toContain('AT MOST 12');
  });

  it('strips hallucinated URLs in Stage B and keeps only verified evidence citations', () => {
    const claim: ExtractedClaim = {
      id: 'b0-c1',
      startSec: 10,
      endSec: 18,
      claimText: 'The Eiffel Tower is 330 meters tall.',
      category: 'evergreen',
      searchQueries: ['Eiffel Tower height'],
    };
    const snippet: EvidenceSnippet = {
      sourceType: 'wikipedia',
      title: 'Eiffel Tower',
      publisher: 'Wikipedia',
      snippet: 'The Eiffel Tower is 330 metres tall including antennas.',
      url: 'https://en.wikipedia.org/wiki/Eiffel_Tower',
    };
    const evidenceMap = new Map([[claim.id, [snippet]]]);

    const prompt = buildStageBPrompt([claim], evidenceMap, 'Paris Architecture');
    expect(prompt.userPrompt).toContain(snippet.url);

    const verdicts = parseStageBResponse(
      JSON.stringify({
        verdicts: [
          {
            id: 'b0-c1',
            verdict: 'true',
            explanation: 'Confirmed including its broadcast antenna.',
            sourceUrls: [snippet.url, 'https://hallucinated-example.com/fake'],
          },
          {
            id: 'nonexistent',
            verdict: 'false',
            explanation: 'Should be ignored.',
            sourceUrls: [],
          },
        ],
      }),
      {
        videoId: 'vid-paris',
        claims: [claim],
        evidenceByClaimId: evidenceMap,
        providerUsed: 'openrouter',
        modelUsed: 'openrouter/free',
        checkedAt: 5000,
      },
    );

    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatchObject({
      id: 'vid-paris:b0-c1',
      videoId: 'vid-paris',
      verdict: 'true',
      sources: [
        {
          title: 'Eiffel Tower',
          publisher: 'Wikipedia',
          url: snippet.url,
        },
      ],
    });
  });
});
