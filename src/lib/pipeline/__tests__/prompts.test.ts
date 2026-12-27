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

  it('applies safety cap in Stage A parser, clamps timestamps, drops malformed items, and keeps prompt uncapped', () => {
    const noisyClaims = Array.from({ length: 30 }, (_, idx) => ({
      startSec: idx === 0 ? -50 : 20 + idx,
      endSec: idx === 0 ? 500 : 30 + idx,
      claimText: idx === 2 ? '   ' : `Claim #${idx + 1}`,
      category: idx % 2 === 0 ? 'evergreen' : 'unknown_cat',
      searchQueries: ['query one', 'query two', 'query three'],
    }));

    const parsed = parseStageAResponse(JSON.stringify({ claims: noisyClaims }), SAMPLE_BLOCK);
    expect(parsed).toHaveLength(MAX_CLAIMS_PER_BLOCK);
    expect(MAX_CLAIMS_PER_BLOCK).toBe(25);
    expect(parsed[0]?.startSec).toBe(10);
    expect(parsed[0]?.endSec).toBe(310);
    expect(parsed[0]?.searchQueries).toEqual(['query one', 'query two']);
    expect(parsed[1]?.category).toBe('current_event');
    expect(parsed.every((c) => c.claimText.trim().length > 0)).toBe(true);

    const prompt = buildStageAPrompt(SAMPLE_BLOCK, 'Paris Architecture');
    expect(prompt.userPrompt).toContain('Paris Architecture');
    expect(prompt.systemPrompt).not.toContain('AT MOST 12');
    expect(prompt.systemPrompt).toContain('EVERY distinct');
    expect(prompt.systemPrompt).toContain('hedged or opinionated');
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

  it('uses raw integer seconds in Stage A, accepts snake_case timestamps, and includes publishedAt in Stage B', () => {
    const block: TranscriptBlock = {
      blockIndex: 0,
      startSec: 360,
      endSec: 420,
      segments: [{ startSec: 366, durationSec: 4, text: 'US and China extended the truce.' }],
      formattedText: '[06:06] US and China extended the truce.',
    };

    const stageA = buildStageAPrompt(block, 'Trade News');
    expect(stageA.userPrompt).toContain('[366s] US and China extended the truce.');
    expect(stageA.userPrompt).not.toContain('[06:06]');
    expect(stageA.systemPrompt).toContain('NOT MM:SS or MMSS');

    const parsed = parseStageAResponse(
      JSON.stringify({
        claims: [
          {
            start_sec: 366,
            end_sec: 372,
            claimText: 'US and China extended the truce.',
            category: 'current_event',
            searchQueries: ['US China trade truce'],
          },
        ],
      }),
      block,
    );
    expect(parsed[0]?.startSec).toBe(366);
    expect(parsed[0]?.endSec).toBe(372);

    const snippetWithDate: EvidenceSnippet = {
      sourceType: 'google_news',
      title: 'US and China extend trade truce',
      publisher: 'Reuters',
      publishedAt: 'Sun, 27 Dec 2026 12:00:00 GMT',
      snippet: 'US and China extend trade truce for six months.',
      url: 'https://news.google.com/articles/truce',
    };
    const stageB = buildStageBPrompt(
      parsed,
      new Map([[parsed[0]!.id, [snippetWithDate]]]),
      'Trade News',
    );
    expect(stageB.userPrompt).toContain('Sun, 27 Dec 2026 12:00:00 GMT');
    expect(stageB.systemPrompt).toContain('reliable established factual knowledge');
  });

  it('attaches matching live groundingSources when model relies on search grounding', () => {
    const claim: ExtractedClaim = {
      id: 'b0-c1',
      startSec: 20,
      endSec: 28,
      claimText: 'Auto industry took a $103 billion hit from tariffs.',
      category: 'current_event',
      searchQueries: ['auto industry 103 billion tariffs'],
    };

    const verdicts = parseStageBResponse(
      JSON.stringify({
        verdicts: [
          {
            id: 'b0-c1',
            verdict: 'true',
            explanation: 'Multiple reports cite the $103 billion tariff impact.',
            sourceUrls: [],
          },
        ],
      }),
      {
        videoId: 'vid-auto',
        claims: [claim],
        evidenceByClaimId: new Map(),
        groundingSources: [
          {
            title: 'Auto industry tariff impact hits $103 billion',
            publisher: 'Reuters',
            url: 'https://www.reuters.com/auto-tariffs',
          },
        ],
        providerUsed: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        checkedAt: 9000,
      },
    );

    expect(verdicts[0]?.verdict).toBe('true');
    expect(verdicts[0]?.sources).toEqual([
      {
        title: 'Auto industry tariff impact hits $103 billion',
        publisher: 'Reuters',
        url: 'https://www.reuters.com/auto-tariffs',
      },
    ]);
  });

  it('extracts JSON embedded after prose and inline [1] citation brackets', () => {
    const fencedAfterProse = [
      'Here are the results based on Reuters [1] and AP [2]:',
      '```json',
      '{"verdicts":[{"id":"b0-c1","verdict":"true","explanation":"Confirmed.","sourceUrls":[]}]}',
      '```',
      'Hope that helps!',
    ].join('\n');
    expect(extractJsonFromLlmText(fencedAfterProse)).toEqual({
      verdicts: [{ id: 'b0-c1', verdict: 'true', explanation: 'Confirmed.', sourceUrls: [] }],
    });

    const rawAfterCitations =
      'Summary [source] {not json} -> {"verdicts":[{"id":"b0-c2","verdict":"false","explanation":"Refuted.","sourceUrls":[]}]}';
    expect(extractJsonFromLlmText(rawAfterCitations)).toEqual({
      verdicts: [{ id: 'b0-c2', verdict: 'false', explanation: 'Refuted.', sourceUrls: [] }],
    });

    const stageB = buildStageBPrompt([], new Map(), 'Demo');
    expect(stageB.systemPrompt).toContain('Output ONLY raw valid JSON');
  });
});
