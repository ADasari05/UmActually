// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import App from '@/entrypoints/sidepanel/App';
import { isRuntimeMessage } from '@/lib/messaging';
import { createIdleSnapshot, type VideoStateSnapshot } from '@/lib/types';
import { NO_CAPTIONS_MESSAGE } from '@/lib/youtube/captions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('Side Panel App', () => {
  let container: HTMLDivElement;
  let root: Root;
  let tabStates: Map<number, VideoStateSnapshot>;
  let activeTabId: number;

  beforeEach(() => {
    fakeBrowser.reset();
    document.documentElement.className = '';
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    tabStates = new Map();
    activeTabId = 1;

    vi.spyOn(browser.tabs, 'query').mockImplementation(
      async () => [{ id: activeTabId }] as never,
    );

    fakeBrowser.runtime.onMessage.addListener((msg: unknown) => {
      if (isRuntimeMessage(msg) && msg.type === 'GET_VIDEO_STATE') {
        const targetTab = msg.tabId ?? activeTabId;
        return Promise.resolve(tabStates.get(targetTab) ?? createIdleSnapshot());
      }
      return undefined;
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('hydrates active tab state, renders title/timestamp, and toggles .dark class', async () => {
    tabStates.set(1, {
      videoId: 'vid-1',
      title: 'Science Explained',
      durationSec: 185,
      currentTimeSec: 65,
      theme: 'dark',
      status: { state: 'IDLE' },
      verdicts: [],
    });

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    expect(container.textContent).toContain('Science Explained');
    expect(container.textContent).toContain('01:05 / 03:05');
    expect(container.textContent).toContain('Captions loaded and ready for verification pipeline.');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('renders the exact NO_CAPTIONS fallback message', async () => {
    tabStates.set(1, {
      videoId: 'vid-nocap',
      title: 'Uncaptioned Clip',
      durationSec: 60,
      currentTimeSec: 0,
      theme: 'light',
      status: { state: 'NO_CAPTIONS', message: NO_CAPTIONS_MESSAGE },
      verdicts: [],
    });

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    expect(container.textContent).toContain('live transcriptless fact checking coming soon!');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('renders AUTH_REQUIRED and READY cached verdict summary states', async () => {
    tabStates.set(1, {
      videoId: 'vid-auth',
      title: 'Needs Provider',
      durationSec: 120,
      currentTimeSec: 0,
      theme: 'dark',
      status: { state: 'AUTH_REQUIRED' },
      verdicts: [],
    });

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    expect(container.textContent).toContain('English captions detected.');

    await act(async () => {
      await fakeBrowser.runtime.onMessage.trigger(
        {
          type: 'STATE_BROADCAST',
          tabId: 1,
          snapshot: {
            videoId: 'vid-ready',
            title: 'Cached Clip',
            durationSec: 120,
            currentTimeSec: 12,
            theme: 'dark',
            status: { state: 'READY', checkedUpToSec: 120, totalDurationSec: 120 },
            verdicts: [
              {
                id: 'v-1',
                videoId: 'vid-ready',
                startSec: 10,
                endSec: 15,
                claimText: 'Claim 1',
                verdict: 'true',
                explanation: 'Confirmed.',
                sources: [],
                providerUsed: 'gemini',
                modelUsed: 'gemini-3.5-flash-lite',
                checkedAt: 1000,
              },
            ],
          },
        },
        {},
      );
      await flushAsync();
    });

    expect(container.textContent).toContain('1 cached verdict loaded.');
  });

  it('updates on STATE_BROADCAST for active tab only and ignores other tabs', async () => {
    tabStates.set(1, createIdleSnapshot('dark'));

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(container.textContent).toContain('Open a YouTube video with English captions to begin.');

    // Broadcast for another tab must be ignored.
    await act(async () => {
      await fakeBrowser.runtime.onMessage.trigger(
        {
          type: 'STATE_BROADCAST',
          tabId: 99,
          snapshot: {
            videoId: 'vid-other',
            title: 'Other Tab Video',
            durationSec: 90,
            currentTimeSec: 10,
            theme: 'light',
            status: { state: 'IDLE' },
            verdicts: [],
          },
        },
        {},
      );
      await flushAsync();
    });

    expect(container.textContent).not.toContain('Other Tab Video');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    // Broadcast for active tab applies immediately.
    await act(async () => {
      await fakeBrowser.runtime.onMessage.trigger(
        {
          type: 'STATE_BROADCAST',
          tabId: 1,
          snapshot: {
            videoId: 'vid-active',
            title: 'Active Tab Video',
            durationSec: 200,
            currentTimeSec: 30,
            theme: 'light',
            status: { state: 'IDLE' },
            verdicts: [],
          },
        },
        {},
      );
      await flushAsync();
    });

    expect(container.textContent).toContain('Active Tab Video');
    expect(container.textContent).toContain('00:30 / 03:20');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('re-fetches state when browser.tabs.onActivated switches tabs', async () => {
    tabStates.set(1, {
      videoId: 'vid-tab-1',
      title: 'First Tab',
      durationSec: 100,
      currentTimeSec: 5,
      theme: 'dark',
      status: { state: 'IDLE' },
      verdicts: [],
    });
    tabStates.set(2, {
      videoId: 'vid-tab-2',
      title: 'Second Tab',
      durationSec: 240,
      currentTimeSec: 90,
      theme: 'light',
      status: { state: 'AUTH_REQUIRED' },
      verdicts: [],
    });

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    expect(container.textContent).toContain('First Tab');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    activeTabId = 2;
    await act(async () => {
      await fakeBrowser.tabs.onActivated.trigger({ tabId: 2, windowId: 1 });
      await flushAsync();
    });

    expect(container.textContent).toContain('Second Tab');
    expect(container.textContent).toContain('01:30 / 04:00');
    expect(container.textContent).toContain('English captions detected.');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
});
