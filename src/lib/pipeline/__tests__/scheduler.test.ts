import 'fake-indexeddb/auto';
import { clear, createStore, type UseStore } from 'idb-keyval';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { clearStoredLogs, getStoredLogs } from '@/lib/debug/logger';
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

  it('batches Stage B into chunks of 10 when Stage A extracts more than 10 claims', async () => {
    const updates: VerificationJobUpdate[] = [];
    const stageBBatchSizes: number[] = [];
    const stageBWebSearchFlags: Array<boolean | undefined> = [];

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
          if (userPrompt.includes('Transcript:')) {
            const claims = Array.from({ length: 14 }, (_, idx) => ({
              startSec: 10 + idx * 5,
              endSec: 14 + idx * 5,
              claimText: `Fact number ${idx + 1}.`,
              category: 'current_event',
              searchQueries: [`fact ${idx + 1}`],
            }));
            return {
              text: JSON.stringify({ claims }),
              providerUsed: 'gemini' as const,
              modelUsed: 'gemini-3.5-flash-lite',
            };
          }

          const marker = 'Claims and retrieved evidence:\n';
          const jsonPart = userPrompt.slice(userPrompt.indexOf(marker) + marker.length);
          const batch = JSON.parse(jsonPart) as Array<{ id: string }>;
          stageBBatchSizes.push(batch.length);
          stageBWebSearchFlags.push(enableWebSearch);
          return {
            text: JSON.stringify({
              verdicts: batch.map((c) => ({
                id: c.id,
                verdict: 'true',
                explanation: `Verified ${c.id}.`,
                sourceUrls: [],
              })),
            }),
            providerUsed: 'gemini' as const,
            modelUsed: 'gemini-3.5-flash-lite',
          };
        },
      );

    const scheduler = createVerificationScheduler({
      callLlm,
      retrieveEvidence: async () => new Map(),
      getCachedVideo: (id) => getCachedVideo(id, store),
      saveBlockVerdicts: (id, idx, v) => saveVideoBlockVerdicts(id, idx, v, 2000, store),
      onUpdate: (u) => updates.push(u),
    });

    await scheduler.startVideo({
      videoId: 'vid-dense',
      title: 'Dense News Block',
      durationSec: 300,
      segments: [{ startSec: 10, durationSec: 5, text: 'Dense block with 14 claims.' }],
    });

    expect(stageBBatchSizes).toEqual([10, 4]);
    expect(stageBWebSearchFlags).toEqual([true, true]);

    const finalUpdate = updates[updates.length - 1];
    expect(finalUpdate?.status).toMatchObject({
      state: 'READY',
      extractedClaims: 14,
      checkedClaims: 14,
      completedBlocks: 1,
      totalBlocks: 1,
    });
    expect(finalUpdate?.verdicts).toHaveLength(14);

    // Extracted claim count emitted immediately after Stage A before Stage B runs.
    const afterStageA = updates.find(
      (u) =>
        u.status.state === 'PROCESSING' &&
        u.status.extractedClaims === 14 &&
        u.status.checkedClaims === 0,
    );
    expect(afterStageA).toBeDefined();

    // Partial progress emitted after the first batch before the second batch completes.
    const midUpdate = updates.find(
      (u) =>
        u.status.state === 'PROCESSING' &&
        u.status.extractedClaims === 14 &&
        u.status.checkedClaims === 10,
    );
    expect(midUpdate).toBeDefined();

    // Cached rewatch makes 0 LLM calls.
    callLlm.mockClear();
    await scheduler.startVideo({
      videoId: 'vid-dense',
      title: 'Dense News Block',
      durationSec: 300,
      segments: [{ startSec: 10, durationSec: 5, text: 'Dense block with 14 claims.' }],
    });
    expect(callLlm).not.toHaveBeenCalled();
  });

  it('stops emitting updates and skips persistence when cancelVideo is called mid-flight', async () => {
    const updates: VerificationJobUpdate[] = [];
    let resolveStageA!: (value: {
      text: string;
      providerUsed: 'gemini';
      modelUsed: string;
    }) => void;

    const scheduler = createVerificationScheduler({
      callLlm: async () =>
        new Promise((resolve) => {
          resolveStageA = resolve;
        }),
      retrieveEvidence: async () => new Map(),
      getCachedVideo: (id) => getCachedVideo(id, store),
      saveBlockVerdicts: (id, idx, v) => saveVideoBlockVerdicts(id, idx, v, 1000, store),
      onUpdate: (u) => updates.push(u),
    });

    const runPromise = scheduler.startVideo({
      videoId: 'vid-cancel',
      title: 'Cancelled Video',
      durationSec: 300,
      segments: [{ startSec: 10, durationSec: 5, text: 'Claim cancelled mid-flight.' }],
    });

    await new Promise((r) => setTimeout(r, 0));
    const updatesBeforeCancel = updates.length;
    scheduler.cancelVideo('vid-cancel');

    resolveStageA({
      text: JSON.stringify({
        claims: [
          {
            startSec: 10,
            endSec: 15,
            claimText: 'Should never persist.',
            category: 'evergreen',
            searchQueries: ['cancel'],
          },
        ],
      }),
      providerUsed: 'gemini',
      modelUsed: 'gemini-3.5-flash-lite',
    });

    await runPromise;
    expect(updates).toHaveLength(updatesBeforeCancel);
    expect(await getCachedVideo('vid-cancel', store)).toBeNull();
  });

  it('preserves batch 1 verdicts when Stage B batch 2 hits RATE_LIMITED and leaves block uncached for retry', async () => {
    const updates: VerificationJobUpdate[] = [];
    let stageBCalls = 0;

    const scheduler = createVerificationScheduler({
      callLlm: async ({ userPrompt }) => {
        if (userPrompt.includes('Transcript:')) {
          const claims = Array.from({ length: 14 }, (_, idx) => ({
            startSec: 10 + idx * 5,
            endSec: 14 + idx * 5,
            claimText: `Fact ${idx + 1}`,
            category: 'current_event',
            searchQueries: [`fact ${idx + 1}`],
          }));
          return {
            text: JSON.stringify({ claims }),
            providerUsed: 'openrouter',
            modelUsed: 'openrouter/free',
          };
        }
        stageBCalls += 1;
        if (stageBCalls === 1) {
          const marker = 'Claims and retrieved evidence:\n';
          const batch = JSON.parse(
            userPrompt.slice(userPrompt.indexOf(marker) + marker.length),
          ) as Array<{ id: string }>;
          return {
            text: JSON.stringify({
              verdicts: batch.map((c) => ({
                id: c.id,
                verdict: 'true',
                explanation: 'Verified in batch 1.',
                sourceUrls: [],
              })),
            }),
            providerUsed: 'openrouter',
            modelUsed: 'openrouter/free',
          };
        }
        throw new ProviderError('openrouter', 'RATE_LIMITED', 'Quota hit on batch 2.', 429);
      },
      retrieveEvidence: async () => new Map(),
      getCachedVideo: (id) => getCachedVideo(id, store),
      saveBlockVerdicts: (id, idx, v) => saveVideoBlockVerdicts(id, idx, v, 1000, store),
      onUpdate: (u) => updates.push(u),
    });

    await scheduler.startVideo({
      videoId: 'vid-mid-limit',
      title: 'Mid-Batch Limit',
      durationSec: 300,
      segments: [{ startSec: 10, durationSec: 5, text: 'Dense block hitting limit.' }],
    });

    const last = updates[updates.length - 1];
    expect(last?.status.state).toBe('RATE_LIMITED');
    expect(last?.verdicts).toHaveLength(10);
    // Block 0 is not marked complete in cache so retrying re-checks it cleanly.
    expect(await getCachedVideo('vid-mid-limit', store)).toBeNull();
  });

  it('logs block range metadata and extracted Stage A claim texts in dev logs', async () => {
    fakeBrowser.reset();
    await clearStoredLogs();

    const scheduler = createVerificationScheduler({
      callLlm: async ({ userPrompt }) => {
        if (userPrompt.includes('Transcript:')) {
          return {
            text: JSON.stringify({
              claims: [
                {
                  startSec: 12,
                  endSec: 18,
                  claimText: 'Tariffs hit 130 percent.',
                  category: 'current_event',
                  searchQueries: ['tariffs 130 percent'],
                },
              ],
            }),
            providerUsed: 'gemini',
            modelUsed: 'gemini-3.5-flash-lite',
          };
        }
        return {
          text: JSON.stringify({
            verdicts: [
              { id: 'b0-c1', verdict: 'false', explanation: 'Refuted.', sourceUrls: [] },
            ],
          }),
          providerUsed: 'gemini',
          modelUsed: 'gemini-3.5-flash-lite',
        };
      },
      retrieveEvidence: async () => new Map(),
      getCachedVideo: (id) => getCachedVideo(id, store),
      saveBlockVerdicts: (id, idx, v) => saveVideoBlockVerdicts(id, idx, v, 1000, store),
      onUpdate: () => {},
    });

    await scheduler.startVideo({
      videoId: 'vid-logs',
      title: 'Log Check Video',
      durationSec: 120,
      segments: [{ startSec: 10, durationSec: 5, text: 'Tariffs hit 130 percent.' }],
    });

    // Wait for async storage write queue to flush.
    await new Promise((r) => setTimeout(r, 10));
    const logs = await getStoredLogs();
    const blockStart = logs.find((entry) => entry.event === 'block_start');
    const stageADone = logs.find((entry) => entry.event === 'stage_a_done');

    expect(blockStart?.data).toMatchObject({
      blockIndex: 0,
      startSec: 10,
      endSec: 15,
      charCount: expect.any(Number),
    });
    expect(stageADone?.data).toMatchObject({
      claimCount: 1,
      claims: ['[12s] Tariffs hit 130 percent.'],
    });
  });

  it('retries Stage B once in strict JSON mode (enableWebSearch: false) when grounded output is non-JSON', async () => {
    const updates: VerificationJobUpdate[] = [];
    const stageBFlags: Array<boolean | undefined> = [];

    const scheduler = createVerificationScheduler({
      callLlm: async ({ userPrompt, enableWebSearch }) => {
        if (userPrompt.includes('Transcript:')) {
          return {
            text: JSON.stringify({
              claims: [
                {
                  startSec: 10,
                  endSec: 16,
                  claimText: 'Water boils at 100C.',
                  category: 'evergreen',
                  searchQueries: ['water boiling point'],
                },
              ],
            }),
            providerUsed: 'gemini',
            modelUsed: 'gemini-3.5-flash-lite',
          };
        }
        stageBFlags.push(enableWebSearch);
        if (enableWebSearch) {
          return {
            text: 'Based on web search, water indeed boils at 100C at sea level.',
            providerUsed: 'gemini',
            modelUsed: 'gemini-3.5-flash-lite',
          };
        }
        return {
          text: JSON.stringify({
            verdicts: [
              {
                id: 'b0-c1',
                verdict: 'true',
                explanation: 'Standard boiling point at 1 atm.',
                sourceUrls: [],
              },
            ],
          }),
          providerUsed: 'gemini',
          modelUsed: 'gemini-3.5-flash-lite',
        };
      },
      retrieveEvidence: async () => new Map(),
      getCachedVideo: (id) => getCachedVideo(id, store),
      saveBlockVerdicts: (id, idx, v) => saveVideoBlockVerdicts(id, idx, v, 1000, store),
      onUpdate: (u) => updates.push(u),
    });

    await scheduler.startVideo({
      videoId: 'vid-nonjson',
      title: 'Grounded Non-JSON Test',
      durationSec: 120,
      segments: [{ startSec: 10, durationSec: 5, text: 'Water boils at 100C.' }],
    });

    expect(stageBFlags).toEqual([true, false]);
    const finalUpdate = updates[updates.length - 1];
    expect(finalUpdate?.status.state).toBe('READY');
    expect(finalUpdate?.verdicts).toHaveLength(1);
    expect(finalUpdate?.verdicts[0]?.verdict).toBe('true');
  });
});
