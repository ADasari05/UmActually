import 'fake-indexeddb/auto';
import { clear, createStore, type UseStore } from 'idb-keyval';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { setupBackground } from '@/entrypoints/background';
import type { RuntimeMessage } from '@/lib/messaging';
import { saveVideoBlockVerdicts } from '@/lib/storage/cache';
import { DEFAULT_MODELS, saveProviderSettings } from '@/lib/storage/settings';
import type { FactCheckVerdict, VideoStateSnapshot } from '@/lib/types';
import { NO_CAPTIONS_MESSAGE } from '@/lib/youtube/captions';

const SAMPLE_SEGMENTS = [{ startSec: 0, durationSec: 5, text: 'Water boils at 100C.' }];

const SAMPLE_VERDICT: FactCheckVerdict = {
  id: 'v-1',
  videoId: 'vid-cached',
  startSec: 12,
  endSec: 18,
  claimText: 'Water boils at 100C at sea level.',
  verdict: 'true',
  explanation: 'Standard boiling point of water at 1 atm.',
  sources: [{ title: 'Boiling point', publisher: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Boiling_point' }],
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

describe('background router', () => {
  let cacheStore: UseStore;
  let sendMessageSpy: { mock: { calls: unknown[][] } };

  beforeEach(async () => {
    fakeBrowser.reset();
    cacheStore = createStore('um-actually-bg-test-db', 'cache');
    await clear(cacheStore);
    sendMessageSpy = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue(undefined);
    setupBackground({ cacheStore });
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

  it('sets AUTH_REQUIRED when English captions exist but no provider is connected', async () => {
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

    const state = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 11,
    });
    expect(state.status).toEqual({ state: 'AUTH_REQUIRED' });
    expect(state.verdicts).toEqual([]);
  });

  it('loads cached verdicts and sets READY on cache hit with connected provider', async () => {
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
  });

  it('sets IDLE with empty verdicts on cache miss with connected provider', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-test', model: DEFAULT_MODELS.openrouter },
    });

    await sendToBackground(
      {
        type: 'VIDEO_CHANGED',
        videoId: 'vid-miss',
        title: 'Fresh Video',
        durationSec: 400,
        hasEnglishCaptions: true,
        segments: SAMPLE_SEGMENTS,
      },
      13,
    );

    const state = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 13,
    });
    expect(state.status).toEqual({ state: 'IDLE' });
    expect(state.verdicts).toEqual([]);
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

  it('resolves GET_VIDEO_STATE from active tab fallback and returns idle when unknown', async () => {
    const querySpy = vi
      .spyOn(browser.tabs, 'query')
      .mockImplementation(async () => [{ id: 20 } as Parameters<typeof browser.tabs.update>[1] & { id: number }] as never);

    await sendToBackground({ type: 'THEME_CHANGED', theme: 'light' }, 20);
    const activeState = await sendToBackground<VideoStateSnapshot>({ type: 'GET_VIDEO_STATE' });
    expect(querySpy).toHaveBeenCalledWith({ active: true, currentWindow: true });
    expect(activeState.theme).toBe('light');

    const unknownState = await sendToBackground<VideoStateSnapshot>({
      type: 'GET_VIDEO_STATE',
      tabId: 999,
    });
    expect(unknownState.videoId).toBeNull();
    expect(unknownState.status).toEqual({ state: 'IDLE' });
  });

  it('forwards SEEK_VIDEO as SEEK_COMMAND to the target tab', async () => {
    const tabsSendSpy = vi.spyOn(browser.tabs, 'sendMessage').mockResolvedValue(undefined);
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
});
