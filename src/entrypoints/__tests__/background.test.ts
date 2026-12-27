import 'fake-indexeddb/auto';
import { clear, createStore, type UseStore } from 'idb-keyval';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupBackground } from '@/entrypoints/background';
import type { RuntimeMessage } from '@/lib/messaging';
import { ProviderError } from '@/lib/providers/types';
import { saveVideoBlockVerdicts } from '@/lib/storage/cache';
import { DEFAULT_MODELS, saveProviderSettings } from '@/lib/storage/settings';
import type { FactCheckVerdict, VideoStateSnapshot } from '@/lib/types';
import { NO_CAPTIONS_MESSAGE } from '@/lib/youtube/captions';
import { fakeBrowser } from 'wxt/testing/fake-browser';

const SAMPLE_SEGMENTS = [{ startSec: 0, durationSec: 5, text: 'Water boils at 100C.' }];

const SAMPLE_VERDICT: FactCheckVerdict = {
  id: 'v-1',
  videoId: 'vid-cached',
  startSec: 12,
  endSec: 18,
  claimText: 'Water boils at 100C at sea level.',
  verdict: 'true',
  explanation: 'Standard boiling point of water at 1 atm.',
  sources: [
    {
      title: 'Boiling point',
      publisher: 'Wikipedia',
      url: 'https://en.wikipedia.org/wiki/Boiling_point',
    },
  ],
  providerUsed: 'gemini',
  modelUsed: 'gemini-3.5-flash-lite',
  checkedAt: 1000,
};

async function sendToBackground<T = unknown>(
  message: RuntimeMessage,
  tabId?: number,
): Promise<T> {
  let resolveResponse!: (value: T) => void;
  const responsePromise = new Promise<T>((resolve) => {
    resolveResponse = resolve;
  });
  const sender = tabId !== undefined ? { tab: { id: tabId } } : {};
  const trigger = fakeBrowser.runtime.onMessage.trigger as (
    ...args: unknown[]
  ) => Promise<unknown[]>;
  await trigger(message, sender, (response: unknown) => resolveResponse(response as T));
  return responsePromise;
}

async function flushMicrotasks(ticks: number = 12): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

describe('background router and pipeline integration', () => {
  let cacheStore: UseStore;
  let sendMessageSpy: { mock: { calls: unknown[][] } };
  let callLlm: ReturnType<typeof vi.fn>;
  let tabsSendSpy: { mock: { calls: unknown[][] } };

  beforeEach(async () => {
    fakeBrowser.reset();
    cacheStore = createStore('um-actually-bg-test-db', 'cache');
    await clear(cacheStore);
    sendMessageSpy = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue(undefined);
    tabsSendSpy = vi.spyOn(browser.tabs, 'sendMessage').mockResolvedValue(undefined);
    callLlm = vi.fn().mockImplementation(async ({ userPrompt }: { userPrompt: string }) => {
      if (userPrompt.includes('Transcript:')) {
        return {
          text: JSON.stringify({
            claims: [
              {
                startSec: 0,
                endSec: 5,
                claimText: 'Water boils at 100C.',
                category: 'evergreen',
                searchQueries: ['water boiling point'],
              },
            ],
          }),
          providerUsed: 'openrouter',
          modelUsed: 'openrouter/free',
        };
      }
      return {
        text: JSON.stringify({
          verdicts: [
            {
              id: 'b0-c1',
              verdict: 'true',
              explanation: 'Confirmed at standard pressure.',
              sourceUrls: [],
            },
          ],
        }),
        providerUsed: 'openrouter',
        modelUsed: 'openrouter/free',
      };
    });

    setupBackground({
      cacheStore,
      callLlm,
      retrieveEvidence: async () => new Map(),
    });
  });

  it('sets NO_CAPTIONS with exact fallback message when English captions are missing or empty', async () => {
    const res = await sendToBackground<{ ok: boolean }>(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-nocap',
        title: 'No Captions Video',
        durationSec: 120,
        hasEnglishCaptions: false,
      },
      10,
    );
    expect(res).toEqual({ ok: true });

    const state = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 10,
    });
    expect(state.status).toEqual({ state: 'NO_CAPTIONS', message: NO_CAPTIONS_MESSAGE });
    expect(state.verdicts).toEqual([]);
    expect(sendMessageSpy).toHaveBeenCalledWith({
      type: 'STATE_BROADCAST',
      tabId: 10,
      snapshot: state,
    });

    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-empty',
        title: 'Empty Captions Video',
        durationSec: 90,
        hasEnglishCaptions: true,
        segments: [],
      },
      10,
    );
    const emptyState = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 10,
    });
    expect(emptyState.status).toEqual({ state: 'NO_CAPTIONS', message: NO_CAPTIONS_MESSAGE });
  });

  it('gates uncached videos behind AUTH_REQUIRED and IDLE until START_VERIFICATION is clicked', async () => {
    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-auth',
        title: 'Needs Auth',
        durationSec: 300,
        hasEnglishCaptions: true,
        segments: SAMPLE_SEGMENTS,
      },
      11,
    );

    const authState = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 11,
    });
    expect(authState.status).toEqual({ state: 'AUTH_REQUIRED' });
    expect(callLlm).not.toHaveBeenCalled();

    // User connects OpenRouter and notifies SETTINGS_UPDATED -> transitions to IDLE (0 LLM calls).
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
    await sendToBackground({ type: 'SETTINGS_UPDATED' });
    await flushMicrotasks();

    const idleState = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 11,
    });
    expect(idleState.status).toEqual({ state: 'IDLE' });
    expect(callLlm).not.toHaveBeenCalled();

    // User clicks "Check this video" -> verification runs and produces verdicts.
    const startRes = await sendToBackground<{ ok: boolean }>({
      type: 'START_VERIFICATION',
      tabId: 11,
    });
    expect(startRes).toEqual({ ok: true });
    await flushMicrotasks();

    const readyState = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 11,
    });
    expect(readyState.status.state).toBe('READY');
    expect(readyState.verdicts).toHaveLength(1);
    expect(tabsSendSpy).toHaveBeenCalledWith(11, {
      type: 'VERDICTS_UPDATE',
      videoId: 'vid-auth',
      verdicts: readyState.verdicts,
    });
  });

  it('auto-loads cached verdicts when SETTINGS_UPDATED transitions AUTH_REQUIRED to READY', async () => {
    await saveVideoBlockVerdicts('vid-cached', 0, [SAMPLE_VERDICT], 2000, cacheStore);
    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-cached',
        title: 'Cached After Auth',
        durationSec: 600,
        hasEnglishCaptions: true,
        segments: SAMPLE_SEGMENTS,
      },
      16,
    );
    expect(
      (await sendToBackground<VideoStateSnapshot>({ type: 'GET_VIDEO_STATE', tabId: 16 })).status,
    ).toEqual({ state: 'AUTH_REQUIRED' });

    await saveProviderSettings({
      activeProvider: 'gemini',
      gemini: { apiKey: 'test-key', model: DEFAULT_MODELS.gemini },
    });
    await sendToBackground({ type: 'SETTINGS_UPDATED' });
    await flushMicrotasks();

    const state = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 16,
    });
    expect(state.status).toEqual({ state: 'READY', checkedUpToSec: 600, totalDurationSec: 600 });
    expect(state.verdicts).toEqual([SAMPLE_VERDICT]);
    expect(callLlm).not.toHaveBeenCalled();
  });

  it('rejects START_VERIFICATION on non-YouTube tabs without calling LLM', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
    vi.spyOn(browser.tabs, 'get').mockResolvedValue({
      id: 50,
      url: 'https://example.com/article',
    } as never);

    const res = await sendToBackground<{ ok: boolean; error?: string }>({
      type: 'START_VERIFICATION',
      tabId: 50,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/No YouTube video/i);
    expect(callLlm).not.toHaveBeenCalled();
  });

  it('injects content scripts on already-open YouTube watch tab and starts verification after sync', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
    vi.spyOn(browser.tabs, 'get').mockResolvedValue({
      id: 55,
      url: 'https://www.youtube.com/watch?v=72WIXp8_4oI',
    } as never);
    tabsSendSpy = vi.spyOn(browser.tabs, 'sendMessage').mockRejectedValueOnce(new Error('No receiver'));
    const executeScript = vi.fn().mockResolvedValue([]);
    Object.assign(browser, { scripting: { executeScript } });

    const res = await sendToBackground<{ ok: boolean }>({
      type: 'START_VERIFICATION',
      tabId: 55,
    });
    expect(res).toEqual({ ok: true });
    expect(executeScript).toHaveBeenNthCalledWith(1, {
      target: { tabId: 55 },
      files: ['/content-scripts/yt-bridge.js'],
      world: 'MAIN',
    });
    expect(executeScript).toHaveBeenNthCalledWith(2, {
      target: { tabId: 55 },
      files: ['/content-scripts/content.js'],
    });

    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: '72WIXp8_4oI',
        title: 'Already Open Video',
        durationSec: 120,
        hasEnglishCaptions: true,
        segments: SAMPLE_SEGMENTS,
      },
      55,
    );
    await flushMicrotasks();

    const state = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 55,
    });
    expect(state.status.state).toBe('READY');
    expect(state.verdicts).toHaveLength(1);
    expect(callLlm).toHaveBeenCalled();
  });

  it('loads cached verdicts immediately without calling LLM', async () => {
    await saveProviderSettings({
      activeProvider: 'gemini',
      gemini: { apiKey: 'test-key', model: DEFAULT_MODELS.gemini },
    });
    await saveVideoBlockVerdicts('vid-cached', 0, [SAMPLE_VERDICT], 2000, cacheStore);

    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-cached',
        title: 'Cached Video',
        durationSec: 600,
        hasEnglishCaptions: true,
        segments: SAMPLE_SEGMENTS,
      },
      12,
    );

    const state = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 12,
    });
    expect(state.status).toEqual({ state: 'READY', checkedUpToSec: 600, totalDurationSec: 600 });
    expect(state.verdicts).toEqual([SAMPLE_VERDICT]);
    expect(callLlm).not.toHaveBeenCalled();
  });

  it('resumes verification on RETRY_VIDEO after hitting RATE_LIMITED', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });

    callLlm.mockRejectedValueOnce(new ProviderError('openrouter', 'RATE_LIMITED', '50 RPD', 429));

    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-retry',
        title: 'Retry Video',
        durationSec: 120,
        hasEnglishCaptions: true,
        segments: SAMPLE_SEGMENTS,
      },
      13,
    );
    await flushMicrotasks();
    expect(callLlm).not.toHaveBeenCalled();

    await sendToBackground({ type: 'START_VERIFICATION', tabId: 13 });
    await flushMicrotasks();

    const limitedState = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 13,
    });
    expect(limitedState.status.state).toBe('RATE_LIMITED');

    await sendToBackground({ type: 'RETRY_VIDEO', videoId: 'vid-retry' });
    await flushMicrotasks();

    const resumedState = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 13,
    });
    expect(resumedState.status.state).toBe('READY');
    expect(resumedState.verdicts).toHaveLength(1);
  });

  it('updates currentTimeSec on PLAYHEAD_UPDATE only for matching videoId', async () => {
    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-play',
        title: 'Playing',
        durationSec: 300,
        hasEnglishCaptions: false,
      },
      14,
    );

    await sendToBackground(
      { type: 'PLAYHEAD_UPDATE', videoId: 'vid-play', currentTimeSec: 42 },
      14,
    );
    expect(
      (await sendToBackground<VideoStateSnapshot>({ type: 'GET_VIDEO_STATE', tabId: 14 }))
        .currentTimeSec,
    ).toBe(42);

    await sendToBackground(
      { type: 'PLAYHEAD_UPDATE', videoId: 'vid-other', currentTimeSec: 99 },
      14,
    );
    expect(
      (await sendToBackground<VideoStateSnapshot>({ type: 'GET_VIDEO_STATE', tabId: 14 }))
        .currentTimeSec,
    ).toBe(42);
  });

  it('updates theme and preserves it across VIDEO_CLEARED', async () => {
    await sendToBackground({ type: 'THEME_CHANGED', theme: 'light' }, 15);
    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-theme',
        title: 'Themed',
        durationSec: 200,
        hasEnglishCaptions: false,
      },
      15,
    );
    await sendToBackground({ type: 'VIDEO_CLEARED' }, 15);

    const state = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 15,
    });
    expect(state.videoId).toBeNull();
    expect(state.status).toEqual({ state: 'IDLE' });
    expect(state.theme).toBe('light');
  });

  it('resolves GET_VIDEO_STATE from active tab fallback and forwards SEEK_VIDEO', async () => {
    const querySpy = vi
      .spyOn(browser.tabs, 'query')
      .mockImplementation(
        async () => [{ id: 20 } as Parameters<typeof browser.tabs.update>[1] & { id: number }] as never,
      );

    await sendToBackground({ type: 'THEME_CHANGED', theme: 'light' }, 20);
    const activeState = await sendToBackground<VideoStateSnapshot>({ type: 'GET_VIDEO_STATE' });
    expect(querySpy).toHaveBeenCalledWith({ active: true, currentWindow: true });
    expect(activeState.theme).toBe('light');

    const res = await sendToBackground<{ ok: boolean }>({
      type: 'SEEK_VIDEO',
      videoId: 'vid-1',
      timeSec: 75,
      tabId: 30,
    });
    expect(res).toEqual({ ok: true });
    expect(tabsSendSpy).toHaveBeenCalledWith(30, {
      type: 'SEEK_COMMAND',
      videoId: 'vid-1',
      timeSec: 75,
    });
  });

  it('clears tab state when tabs.onRemoved fires', async () => {
    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-gone',
        title: 'Closing Tab',
        durationSec: 100,
        hasEnglishCaptions: false,
      },
      40,
    );

    await fakeBrowser.tabs.onRemoved.trigger(40, { windowId: 1, isWindowClosing: false });

    const state = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 40,
    });
    expect(state.videoId).toBeNull();
    expect(state.status).toEqual({ state: 'IDLE' });
  });

  it('stores, returns, and clears dev logs via LOG_EVENT / GET_LOGS / CLEAR_LOGS', async () => {
    await sendToBackground({
      type: 'LOG_EVENT',
      entry: {
        level: 'error',
        source: 'content',
        event: 'captions_error',
        message: 'Timedtext failed',
        data: { apiKey: 'should-redact', status: 500 },
      },
    });

    const logs = await sendToBackground<Array<{ event: string; data?: Record<string, unknown> }>>({
      type: 'GET_LOGS',
    });
    expect(logs.some((e) => e.event === 'captions_error')).toBe(true);
    const match = logs.find((e) => e.event === 'captions_error');
    expect(match?.data?.apiKey).toBe('[REDACTED]');

    await sendToBackground({ type: 'CLEAR_LOGS' });
    expect(await sendToBackground<unknown[]>({ type: 'GET_LOGS' })).toEqual([]);
  });

  it('requests video sync from open YouTube watch tabs when SETTINGS_UPDATED runs after SW restart', async () => {
    vi.spyOn(browser.tabs, 'query').mockImplementation(
      async () => [{ id: 77 }] as never,
    );
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });

    await sendToBackground({ type: 'SETTINGS_UPDATED' });
    expect(tabsSendSpy).toHaveBeenCalledWith(77, { type: 'REQUEST_VIDEO_SYNC' });
  });

  it('runs MV3 keepalive pings while verification is active and stops after completion', async () => {
    fakeBrowser.reset();
    const localStore = createStore('um-actually-keepalive-test-db', 'cache');
    await clear(localStore);
    vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue(undefined);
    vi.spyOn(browser.tabs, 'sendMessage').mockResolvedValue(undefined);

    const getPlatformInfo = vi.fn().mockResolvedValue({ os: 'mac', arch: 'arm64' });
    Object.assign(browser.runtime, { getPlatformInfo });

    let releaseLlm!: () => void;
    const deferredCall = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseLlm = () =>
            resolve({
              text: JSON.stringify({ claims: [] }),
              providerUsed: 'openrouter',
              modelUsed: 'openrouter/free',
            });
        }),
    );

    setupBackground({
      cacheStore: localStore,
      callLlm: deferredCall,
      retrieveEvidence: async () => new Map(),
      keepAliveIntervalMs: 15,
    });

    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-keepalive',
        title: 'Long Check',
        durationSec: 120,
        hasEnglishCaptions: true,
        segments: SAMPLE_SEGMENTS,
      },
      88,
    );
    await sendToBackground({ type: 'START_VERIFICATION', tabId: 88 });

    await new Promise((r) => setTimeout(r, 60));
    expect(getPlatformInfo.mock.calls.length).toBeGreaterThanOrEqual(2);

    releaseLlm();
    await flushMicrotasks();
    const callsAfterFinish = getPlatformInfo.mock.calls.length;

    await new Promise((r) => setTimeout(r, 50));
    expect(getPlatformInfo.mock.calls.length).toBe(callsAfterFinish);
  });

  it('falls back to the active YouTube tab ID when START_VERIFICATION receives a stale closed tab ID', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });

    // Real YouTube watch tab 309 already has captions loaded.
    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'bJmZC6PEsMg',
        title: 'Real Open Tab',
        durationSec: 120,
        hasEnglishCaptions: true,
        segments: SAMPLE_SEGMENTS,
      },
      309,
    );

    vi.spyOn(browser.tabs, 'get').mockRejectedValue(new Error('No tab with id: 362'));
    vi.spyOn(browser.tabs, 'query').mockResolvedValue([
      { id: 309, url: 'https://www.youtube.com/watch?v=bJmZC6PEsMg' },
    ] as never);

    const res = await sendToBackground<{ ok: boolean; error?: string }>({
      type: 'START_VERIFICATION',
      tabId: 362,
    });
    expect(res).toEqual({ ok: true });
    await flushMicrotasks();

    const state = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 309,
    });
    expect(state.status.state).toBe('READY');
    expect(state.verdicts).toHaveLength(1);
    expect(callLlm).toHaveBeenCalled();
  });
});
