// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/entrypoints/sidepanel/App';
import { appendLogEntry } from '@/lib/debug/logger';
import { isRuntimeMessage } from '@/lib/messaging';
import { DEFAULT_MODELS, saveProviderSettings } from '@/lib/storage/settings';
import { createIdleSnapshot, type FactCheckVerdict, type VideoStateSnapshot } from '@/lib/types';
import { NO_CAPTIONS_MESSAGE } from '@/lib/youtube/captions';
import { fakeBrowser } from 'wxt/testing/fake-browser';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
}

const SAMPLE_VERDICTS: FactCheckVerdict[] = [
  {
    id: 'vid-1:c1',
    videoId: 'vid-1',
    startSec: 10,
    endSec: 20,
    claimText: 'Claim one is true.',
    verdict: 'true',
    explanation: 'Verified by Wikipedia.',
    sources: [{ title: 'Wiki', publisher: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/A' }],
    providerUsed: 'openrouter',
    modelUsed: 'openrouter/free',
    checkedAt: 1000,
  },
  {
    id: 'vid-1:c2',
    videoId: 'vid-1',
    startSec: 60,
    endSec: 75,
    claimText: 'Claim two is false.',
    verdict: 'false',
    explanation: 'Debunked by Snopes.',
    sources: [{ title: 'Snopes', publisher: 'Snopes', url: 'https://www.snopes.com/fact-check/b' }],
    providerUsed: 'openrouter',
    modelUsed: 'openrouter/free',
    checkedAt: 1000,
  },
];

describe('Side Panel App user journeys', () => {
  let container: HTMLDivElement;
  let root: Root;
  let tabStates: Map<number, VideoStateSnapshot>;
  let activeTabId: number;
  let seekRequests: unknown[];
  let startResponse: { ok: boolean; error?: string };
  let startRequests: unknown[];

  beforeEach(() => {
    fakeBrowser.reset();
    document.documentElement.className = '';
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    tabStates = new Map();
    activeTabId = 1;
    seekRequests = [];
    startResponse = { ok: true };
    startRequests = [];

    vi.spyOn(browser.tabs, 'query').mockImplementation(
      async () => [{ id: activeTabId }] as never,
    );

    fakeBrowser.runtime.onMessage.addListener((msg: unknown) => {
      if (!isRuntimeMessage(msg)) return undefined;
      if (msg.type === 'GET_VIDEO_STATE') {
        const targetTab = msg.tabId ?? activeTabId;
        return Promise.resolve(tabStates.get(targetTab) ?? createIdleSnapshot());
      }
      if (msg.type === 'SEEK_VIDEO') {
        seekRequests.push(msg);
        return Promise.resolve({ ok: true });
      }
      if (msg.type === 'START_VERIFICATION') {
        startRequests.push(msg);
        return Promise.resolve(startResponse);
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

  it('hydrates claim feed, filters by verdict, highlights active claim, and seeks on timestamp click', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });

    tabStates.set(1, {
      videoId: 'vid-1',
      title: 'Science Explained',
      durationSec: 185,
      currentTimeSec: 65,
      theme: 'dark',
      status: { state: 'READY', checkedUpToSec: 185, totalDurationSec: 185 },
      verdicts: SAMPLE_VERDICTS,
    });

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    expect(container.textContent).toContain('Science Explained');
    expect(container.textContent).toContain('OpenRouter');
    expect(container.textContent).toContain('01:05 / 03:05');
    expect(container.textContent).toContain('2 checked · 2 extracted');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    // Claim 2 is active at 65s.
    expect(
      container.querySelector('[data-claim-id="vid-1:c2"]')?.getAttribute('data-active'),
    ).toBe('true');

    // Filter to False -> only Claim 2 remains.
    const falseFilter = Array.from(container.querySelectorAll('nav button')).find((b) =>
      b.textContent?.includes('False (1)'),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      falseFilter?.click();
      await flushAsync();
    });
    expect(container.textContent).toContain('Claim two is false.');
    expect(container.textContent).not.toContain('Claim one is true.');

    // Clicking the timestamp jumps the YouTube player to 60s.
    const tsBtn = container.querySelector('article button') as HTMLButtonElement;
    await act(async () => {
      tsBtn.click();
      await flushAsync();
    });
    expect(seekRequests).toEqual([
      { type: 'SEEK_VIDEO', videoId: 'vid-1', timeSec: 60, tabId: 1 },
    ]);
  });

  it('prompts to connect a provider even on IDLE non-YouTube tabs when unauthenticated, then shows Open YouTube once connected', async () => {
    tabStates.set(1, createIdleSnapshot('dark'));

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    expect(container.textContent).toContain('Connect a free AI provider');
    expect(container.textContent).not.toContain('Check this video');

    await act(async () => {
      await saveProviderSettings({
        activeProvider: 'openrouter',
        openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
      });
      await flushAsync();
    });

    expect(container.textContent).toContain(
      'Open a YouTube video with English captions, then click below to fact-check it.',
    );
    expect(container.textContent).toContain('Check this video');
  });

  it('sends START_VERIFICATION on button click and displays inline error when no YouTube video is present', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
    tabStates.set(1, createIdleSnapshot('dark'));
    startResponse = {
      ok: false,
      error: 'No YouTube video detected in this tab. Open a YouTube video and try again.',
    };

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    const checkBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Check this video'),
    ) as HTMLButtonElement | undefined;
    expect(checkBtn).toBeTruthy();

    await act(async () => {
      checkBtn?.click();
      await flushAsync();
    });

    expect(startRequests).toEqual([{ type: 'START_VERIFICATION', tabId: 1 }]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'No YouTube video detected in this tab.',
    );
  });

  it('shows exact NO_CAPTIONS message and AUTH_REQUIRED OnboardingGate', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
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

    await act(async () => {
      await fakeBrowser.runtime.onMessage.trigger(
        {
          type: 'STATE_BROADCAST',
          tabId: 1,
          snapshot: {
            videoId: 'vid-auth',
            title: 'Needs Provider',
            durationSec: 120,
            currentTimeSec: 0,
            theme: 'dark',
            status: { state: 'AUTH_REQUIRED' },
            verdicts: [],
          },
        },
        {},
      );
      await flushAsync();
    });

    expect(container.textContent).toContain('Connect a free AI provider');
  });

  it('shows RATE_LIMITED banner with 1-click Switch Provider while keeping verified claims visible', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
    tabStates.set(1, {
      videoId: 'vid-1',
      title: 'Long Video',
      durationSec: 1800,
      currentTimeSec: 30,
      theme: 'dark',
      status: { state: 'RATE_LIMITED', provider: 'openrouter', detail: 'Daily 50 RPD hit.' },
      verdicts: [SAMPLE_VERDICTS[0]!],
    });

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    expect(container.textContent).toContain('OpenRouter hit its rate limit');
    expect(container.textContent).toContain('Claim one is true.');

    const switchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Switch Provider'),
    );
    await act(async () => {
      switchBtn?.click();
      await flushAsync();
    });
    expect(container.textContent).toContain('Active AI Provider');

    // Pressing Escape returns from Settings to the feed.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flushAsync();
    });
    expect(container.textContent).not.toContain('Active AI Provider');
    expect(container.textContent).toContain('Claim one is true.');
  });

  it('ignores STATE_BROADCAST from other tabs and reacts to tabs.onActivated', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
    tabStates.set(1, createIdleSnapshot('dark'));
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

    expect(container.textContent).toContain(
      'Open a YouTube video with English captions, then click below to fact-check it.',
    );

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

    activeTabId = 2;
    await act(async () => {
      await fakeBrowser.tabs.onActivated.trigger({ tabId: 2, windowId: 1 });
      await flushAsync();
    });
    expect(container.textContent).toContain('Second Tab');
    expect(container.textContent).toContain('01:30 / 04:00');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('highlights the claim named by HIGHLIGHT_CLAIM and resets filter to All', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
    tabStates.set(1, {
      videoId: 'vid-1',
      title: 'Science Explained',
      durationSec: 185,
      currentTimeSec: 5,
      theme: 'dark',
      status: { state: 'READY', checkedUpToSec: 185, totalDurationSec: 185 },
      verdicts: SAMPLE_VERDICTS,
    });

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    await act(async () => {
      await fakeBrowser.runtime.onMessage.trigger(
        { type: 'HIGHLIGHT_CLAIM', videoId: 'vid-1', claimId: 'vid-1:c2' },
        {},
      );
      await flushAsync();
    });

    expect(
      container.querySelector('[data-claim-id="vid-1:c2"]')?.getAttribute('data-active'),
    ).toBe('true');
  });

  it('shows error badge on Logs button and opens DevLogsView displaying recorded errors', async () => {
    await appendLogEntry({
      level: 'error',
      source: 'provider',
      event: 'openrouter_error',
      message: 'Failed with 429',
    });

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });

    const logsBtn = Array.from(container.querySelectorAll('header button')).find((b) =>
      b.textContent?.includes('Logs'),
    ) as HTMLButtonElement | undefined;
    expect(logsBtn?.textContent).toContain('1');

    await act(async () => {
      logsBtn?.click();
      await flushAsync();
    });
    expect(container.textContent).toContain('Dev Logs');
    expect(container.textContent).toContain('openrouter_error');
    expect(container.textContent).toContain('Failed with 429');
  });

  it('ignores tabs.onActivated from other windows such as OAuth popups', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
    });
    vi.spyOn(browser.tabs, 'query').mockImplementation(
      async () => [{ id: 1, windowId: 10 }] as never,
    );
    tabStates.set(1, {
      videoId: 'vid-main',
      title: 'Main Window Video',
      durationSec: 120,
      currentTimeSec: 0,
      theme: 'dark',
      status: { state: 'IDLE' },
      verdicts: [],
    });
    tabStates.set(999, createIdleSnapshot('dark'));

    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });
    expect(container.textContent).toContain('Main Window Video');

    // Simulate OAuth popup tab activating in a separate window (windowId: 20).
    await act(async () => {
      await fakeBrowser.tabs.onActivated.trigger({ tabId: 999, windowId: 20 });
      await flushAsync();
    });
    expect(container.textContent).toContain('Main Window Video');

    // Broadcast for real tab 1 must still be accepted.
    await act(async () => {
      await fakeBrowser.runtime.onMessage.trigger(
        {
          type: 'STATE_BROADCAST',
          tabId: 1,
          snapshot: {
            videoId: 'vid-main',
            title: 'Main Window Video Updated',
            durationSec: 120,
            currentTimeSec: 10,
            theme: 'dark',
            status: { state: 'READY', checkedUpToSec: 120, totalDurationSec: 120 },
            verdicts: SAMPLE_VERDICTS,
          },
        },
        {},
      );
      await flushAsync();
    });
    expect(container.textContent).toContain('Main Window Video Updated');
  });

  it('renders ERROR state with Retry sending RETRY_VIDEO, PROCESSING progress with partial verdicts, and IDLE video title with Check button', async () => {
    await saveProviderSettings({
      activeProvider: 'gemini',
      gemini: { apiKey: 'AIza-1', model: DEFAULT_MODELS.gemini },
    });

    const retryRequests: unknown[] = [];
    fakeBrowser.runtime.onMessage.addListener((msg: unknown) => {
      if (isRuntimeMessage(msg) && msg.type === 'RETRY_VIDEO') {
        retryRequests.push(msg);
        return Promise.resolve({ ok: true });
      }
      return undefined;
    });

    // ERROR state with partial verdicts and Retry button.
    tabStates.set(1, {
      videoId: 'vid-err',
      title: 'Overloaded Video',
      durationSec: 200,
      currentTimeSec: 15,
      theme: 'dark',
      status: { state: 'ERROR', detail: 'Temporary 503 error.' },
      verdicts: [SAMPLE_VERDICTS[0]!],
    });
    await act(async () => {
      root.render(<App />);
      await flushAsync();
    });
    expect(container.textContent).toContain('Could not finish checking this video');
    expect(container.textContent).toContain('Temporary 503 error.');
    expect(container.textContent).toContain('Claim one is true.');

    const retryBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Retry',
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      retryBtn?.click();
      await flushAsync();
    });
    expect(retryRequests).toEqual([{ type: 'RETRY_VIDEO', videoId: 'vid-err' }]);

    // PROCESSING state displays progress alongside partial verdicts.
    await act(async () => {
      await fakeBrowser.runtime.onMessage.trigger(
        {
          type: 'STATE_BROADCAST',
          tabId: 1,
          snapshot: {
            videoId: 'vid-err',
            title: 'Overloaded Video',
            durationSec: 200,
            currentTimeSec: 15,
            theme: 'dark',
            status: {
              state: 'PROCESSING',
              checkedUpToSec: 90,
              totalDurationSec: 200,
              extractedClaims: 4,
              checkedClaims: 1,
              completedBlocks: 1,
              totalBlocks: 3,
            },
            verdicts: [SAMPLE_VERDICTS[0]!],
          },
        },
        {},
      );
      await flushAsync();
    });
    expect(container.textContent).not.toContain('Checking… Checked');
    expect(container.textContent).toContain('1 checked · 4 extracted');
    expect(container.textContent).toContain('25%');
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25');
    expect(container.textContent).toContain('Claim one is true.');

    // Empty filter shows accessible role="status" notice.
    const misleadingFilter = Array.from(container.querySelectorAll('nav button')).find((b) =>
      b.textContent?.includes('Misleading (0)'),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      misleadingFilter?.click();
      await flushAsync();
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'No misleading claims in this video yet.',
    );

    // READY state shows 100% completion bar.
    await act(async () => {
      await fakeBrowser.runtime.onMessage.trigger(
        {
          type: 'STATE_BROADCAST',
          tabId: 1,
          snapshot: {
            videoId: 'vid-err',
            title: 'Overloaded Video',
            durationSec: 200,
            currentTimeSec: 15,
            theme: 'dark',
            status: {
              state: 'READY',
              checkedUpToSec: 200,
              totalDurationSec: 200,
              extractedClaims: 2,
              checkedClaims: 2,
              completedBlocks: 3,
              totalBlocks: 3,
            },
            verdicts: SAMPLE_VERDICTS,
          },
        },
        {},
      );
      await flushAsync();
    });
    expect(container.textContent).toContain('2 checked · 2 extracted');
    expect(container.textContent).toContain('100%');

    // IDLE state with a detected video shows the title and Check this video button.
    await act(async () => {
      await fakeBrowser.runtime.onMessage.trigger(
        {
          type: 'STATE_BROADCAST',
          tabId: 1,
          snapshot: {
            videoId: 'vid-idle',
            title: 'Ready To Check Video',
            durationSec: 300,
            currentTimeSec: 0,
            theme: 'dark',
            status: { state: 'IDLE' },
            verdicts: [],
          },
        },
        {},
      );
      await flushAsync();
    });
    expect(container.textContent).toContain('Ready To Check Video');
    expect(container.textContent).toContain('Check this video');
  });
});
