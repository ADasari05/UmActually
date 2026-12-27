import 'fake-indexeddb/auto';
import { clear, createStore, type UseStore } from 'idb-keyval';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createVerificationScheduler, type VerificationJobUpdate } from '@/lib/pipeline/scheduler';
import { ProviderError } from '@/lib/providers/types';
import { getCachedVideo, saveVideoBlockVerdicts } from '@/lib/storage/cache';
import type { CaptionSegment, EvidenceSnippet } from '@/lib/types';

const LONG_VIDEO_SEGMENTS: CaptionSegment[] = [
  { startSec: 10, durationSec: 5, text: 'Block zero claim about Mars.' },
  { startSec: 920, durationSec: 5, text: 'Block one claim about Venus.' },
  { startSec: 1920, durationSec: 5, text: 'Block two claim about Jupiter.' },
];

describe('Verification scheduler user journeys', () => {
  let store: UseStore;

  beforeEach(async () => {
    store = createStore('um-actually-sched-test-db', 'cache');
    await clear(store);
  });

  it('runs Stage A -> Evidence -> Stage B, skips Stage B on empty claims, and persists to IndexedDB', async () => {
    const updates: VerificationJobUpdate[] = [];
    const retrieveEvidence = vi.fn().mockResolvedValue(
      new Map<string, EvidenceSnippet[]>([
        [
          'b0-c1',
          [
            {
              sourceType: 'wikipedia',
              title: 'Mars',
              publisher: 'Wikipedia',
              snippet: 'Mars is the fourth planet from the Sun.',
              url: 'https://en.wikipedia.org/wiki/Mars',
            },
          ],
        ],
      ]),
    );

    const callLlm = vi
      .fn()
      .mockImplementation(
        async ({
          userPrompt,
          enableWebSearch,
        }: {
          userPrompt: string;
          enableWebSearch?: boolean;
        }) => {
          if (userPrompt.includes('Transcript:') && userPrompt.includes('Mars')) {
            expect(enableWebSearch).toBeUndefined();
            return {
              text: JSON.stringify({
                claims: [
                  {
                    startSec: 10,
                    endSec: 16,
                    claimText: 'Mars is the fourth planet.',
                    category: 'evergreen',
                    searchQueries: ['Mars planet'],
                  },
                ],
              }),
              providerUsed: 'openrouter' as const,
              modelUsed: 'openrouter/free',
            };
          }
          if (userPrompt.includes('Transcript:')) {
            expect(enableWebSearch).toBeUndefined();
            return {
              text: JSON.stringify({ claims: [] }),
              providerUsed: 'openrouter' as const,
              modelUsed: 'openrouter/free',
            };
          }
          expect(enableWebSearch).toBe(true);
          return {
            text: JSON.stringify({
              verdicts: [
                {
                  id: 'b0-c1',
                  verdict: 'true',
                  explanation: 'Confirmed by Wikipedia.',
                  sourceUrls: ['https://en.wikipedia.org/wiki/Mars'],
                },
              ],
            }),
            providerUsed: 'openrouter' as const,
            modelUsed: 'openrouter/free',
          };
        },
      );

    const scheduler = createVerificationScheduler({
      callLlm,
      retrieveEvidence,
      getCachedVideo: (id) => getCachedVideo(id, store),
      saveBlockVerdicts: (id, idx, v) => saveVideoBlockVerdicts(id, idx, v, 1000, store),
      onUpdate: (u) => updates.push(u),
    });

    await scheduler.startVideo({
      videoId: 'vid-space',
      title: 'Solar System',
      durationSec: 2100,
      segments: LONG_VIDEO_SEGMENTS,
    });

    const finalUpdate = updates[updates.length - 1];
    expect(finalUpdate?.status.state).toBe('READY');
    expect(finalUpdate?.verdicts).toHaveLength(1);
    expect(finalUpdate?.verdicts[0]?.verdict).toBe('true');

    // Rewatching the same cached video makes 0 LLM calls.
    callLlm.mockClear();
    await scheduler.startVideo({
      videoId: 'vid-space',
      title: 'Solar System',
      durationSec: 2100,
      segments: LONG_VIDEO_SEGMENTS,
    });
    expect(callLlm).not.toHaveBeenCalled();
  });

  it('prioritizes the block the user seeks to ahead of earlier unchecked blocks', async () => {
    const visitedBlocks: string[] = [];
    const scheduler = createVerificationScheduler({
      callLlm: async ({ userPrompt }) => {
        if (userPrompt.includes('Jupiter')) visitedBlocks.push('block-2');
        if (userPrompt.includes('Mars')) visitedBlocks.push('block-0');
        if (userPrompt.includes('Venus')) visitedBlocks.push('block-1');
        return {
          text: JSON.stringify({ claims: [] }),
          providerUsed: 'gemini',
          modelUsed: 'gemini-3.5-flash-lite',
        };
      },
      retrieveEvidence: async () => new Map(),
      getCachedVideo: (id) => getCachedVideo(id, store),
      saveBlockVerdicts: (id, idx, v) => saveVideoBlockVerdicts(id, idx, v, 1000, store),
      onUpdate: () => {},
    });

    // User opens/jumps directly to minute 32 (1920s -> block 2).
    await scheduler.startVideo({
      videoId: 'vid-seek',
      title: 'Long Talk',
      durationSec: 2200,
      segments: LONG_VIDEO_SEGMENTS,
      currentTimeSec: 1920,
    });

    expect(visitedBlocks).toEqual(['block-2', 'block-0', 'block-1']);
  });

  it('pauses on 429/402 RATE_LIMITED while preserving already-verified verdicts', async () => {
    const updates: VerificationJobUpdate[] = [];
    let callCount = 0;

    const scheduler = createVerificationScheduler({
      callLlm: async ({ userPrompt }) => {
        callCount += 1;
        if (callCount === 1) {
          return {
            text: JSON.stringify({
              claims: [
                {
                  startSec: 10,
                  endSec: 15,
                  claimText: 'Claim one',
                  category: 'evergreen',
                  searchQueries: ['claim one'],
                },
              ],
            }),
            providerUsed: 'openrouter',
            modelUsed: 'openrouter/free',
          };
        }
        if (callCount === 2) {
          return {
            text: JSON.stringify({
              verdicts: [
                { id: 'b0-c1', verdict: 'false', explanation: 'Debunked.', sourceUrls: [] },
              ],
            }),
            providerUsed: 'openrouter',
            modelUsed: 'openrouter/free',
          };
        }
        throw new ProviderError('openrouter', 'RATE_LIMITED', `Hit 50 RPD (${userPrompt.slice(0, 5)})`, 429);
      },
      retrieveEvidence: async () => new Map(),
      getCachedVideo: (id) => getCachedVideo(id, store),
      saveBlockVerdicts: (id, idx, v) => saveVideoBlockVerdicts(id, idx, v, 1000, store),
      onUpdate: (u) => updates.push(u),
    });

    await scheduler.startVideo({
      videoId: 'vid-limit',
      title: 'Quota Video',
      durationSec: 2200,
      segments: LONG_VIDEO_SEGMENTS,
    });

    const last = updates[updates.length - 1];
    expect(last?.status.state).toBe('RATE_LIMITED');
    if (last?.status.state === 'RATE_LIMITED') {
      expect(last.status.provider).toBe('openrouter');
    }
    expect(last?.verdicts).toHaveLength(1);
    expect(last?.verdicts[0]?.verdict).toBe('false');
  });
});
