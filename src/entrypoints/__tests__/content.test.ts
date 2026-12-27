// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import contentScript from '@/entrypoints/content';
import { isRuntimeMessage, type RuntimeMessage } from '@/lib/messaging';
import type { FactCheckVerdict } from '@/lib/types';
import {
  YT_BRIDGE_REQUEST_EVENT,
  YT_BRIDGE_RESPONSE_EVENT,
} from '@/lib/youtube/captions';

async function flushAsync(ticks: number = 10): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const SAMPLE_VERDICT: FactCheckVerdict = {
  id: 'testVid12345:b0-c1',
  videoId: 'testVid12345',
  startSec: 12,
  endSec: 20,
  claimText: 'Water boils at 100C.',
  verdict: 'true',
  explanation: 'Verified at sea level.',
  sources: [],
  providerUsed: 'gemini',
  modelUsed: 'gemini-3.5-flash-lite',
  checkedAt: 1000,
};

describe('content script lifecycle and invalidation safety', () => {
  let sentMessages: RuntimeMessage[];
  let onInvalidatedCb: (() => void) | null;
  let bridgeHandler: ((event: Event) => void) | null;

  beforeEach(() => {
    fakeBrowser.reset();
    document.body.innerHTML = '';
    document.title = 'Sample Fact Video - YouTube';
    window.history.replaceState({}, '', '/watch?v=testVid12345');

    sentMessages = [];
    onInvalidatedCb = null;
    bridgeHandler = null;

    const player = document.createElement('div');
    player.className = 'html5-video-player';
    const progressBar = document.createElement('div');
    progressBar.className = 'ytp-progress-bar';
    const video = document.createElement('video');
    Object.defineProperty(video, 'duration', { value: 200, configurable: true });
    video.currentTime = 0;
    player.appendChild(progressBar);
    player.appendChild(video);
    document.body.appendChild(player);

    bridgeHandler = (event: Event) => {
      const detail = (event as CustomEvent<{ requestId?: string; videoId?: string }>).detail;
      window.dispatchEvent(
        new CustomEvent(YT_BRIDGE_RESPONSE_EVENT, {
          detail: {
            requestId: detail?.requestId,
            playerResponse: {
              videoDetails: {
                videoId: 'testVid12345',
                title: 'Sample Fact Video',
                lengthSeconds: '200',
              },
              captions: {
                playerCaptionsTracklistRenderer: {
                  captionTracks: [
                    {
                      baseUrl: 'https://www.youtube.com/api/timedtext?v=testVid12345&lang=en',
                      languageCode: 'en',
                    },
                  ],
                },
              },
            },
          },
        }),
      );
    };
    window.addEventListener(YT_BRIDGE_REQUEST_EVENT, bridgeHandler);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            events: [
              { tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: 'Water boils at 100C.' }] },
            ],
          }),
          { status: 200 },
        ),
      ),
    );

    fakeBrowser.runtime.onMessage.addListener((msg: unknown) => {
      if (isRuntimeMessage(msg)) {
        sentMessages.push(msg);
        return Promise.resolve({ ok: true });
      }
      return undefined;
    });
  });

  afterEach(() => {
    if (bridgeHandler) {
      window.removeEventListener(YT_BRIDGE_REQUEST_EVENT, bridgeHandler);
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('syncs captions, responds to REQUEST_VIDEO_SYNC / SEEK_COMMAND, mounts Shadow DOM markers, and survives reload invalidation', async () => {
    const fakeCtx = {
      onInvalidated(cb: () => void) {
        onInvalidatedCb = cb;
      },
    };

    contentScript.main(fakeCtx as never);
    await flushAsync();

    const videoChanged = sentMessages.find((m) => m.type === 'VIDEO_CHANGED');
    expect(videoChanged).toMatchObject({
      type: 'VIDEO_CHANGED',
      videoId: 'testVid12345',
      title: 'Sample Fact Video',
      hasEnglishCaptions: true,
    });

    // REQUEST_VIDEO_SYNC resends THEME_CHANGED and cached VIDEO_CHANGED.
    sentMessages.length = 0;
    await fakeBrowser.runtime.onMessage.trigger({ type: 'REQUEST_VIDEO_SYNC' }, {});
    await flushAsync(4);
    expect(sentMessages.some((m) => m.type === 'THEME_CHANGED')).toBe(true);
    expect(sentMessages.some((m) => m.type === 'VIDEO_CHANGED' && m.videoId === 'testVid12345')).toBe(
      true,
    );

    // SEEK_COMMAND updates <video>.currentTime.
    const video = document.querySelector('video') as HTMLVideoElement;
    await fakeBrowser.runtime.onMessage.trigger(
      { type: 'SEEK_COMMAND', videoId: 'testVid12345', timeSec: 42 },
      {},
    );
    expect(video.currentTime).toBe(42);

    // VERDICTS_UPDATE mounts #umactually-markers-host Shadow DOM markers.
    await fakeBrowser.runtime.onMessage.trigger(
      { type: 'VERDICTS_UPDATE', videoId: 'testVid12345', verdicts: [SAMPLE_VERDICT] },
      {},
    );
    await flushAsync(4);
    const markersHost = document.querySelector('#umactually-markers-host');
    expect(markersHost).not.toBeNull();
    expect(markersHost?.shadowRoot?.querySelector('.ua-marker-anchor')).not.toBeNull();

    // Simulate Chrome tearing down browser.runtime during extension reload.
    expect(onInvalidatedCb).not.toBeNull();
    const originalRuntime = browser.runtime;
    Object.defineProperty(browser, 'runtime', {
      value: undefined,
      configurable: true,
    });
    expect(() => onInvalidatedCb?.()).not.toThrow();
    expect(document.querySelector('#umactually-markers-host')).toBeNull();

    // Restore runtime for clean teardown.
    Object.defineProperty(browser, 'runtime', {
      value: originalRuntime,
      configurable: true,
    });
  });

  it('swallows removeListener errors when extension context is invalidated', async () => {
    const fakeCtx = {
      onInvalidated(cb: () => void) {
        onInvalidatedCb = cb;
      },
    };

    contentScript.main(fakeCtx as never);
    await flushAsync(4);

    vi.spyOn(browser.runtime.onMessage, 'removeListener').mockImplementation(() => {
      throw new Error('Extension context invalidated.');
    });
    expect(() => onInvalidatedCb?.()).not.toThrow();
  });
});
