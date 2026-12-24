// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DevLogsView from '@/components/DevLogsView';
import { appendLogEntry } from '@/lib/debug/logger';
import { fakeBrowser } from 'wxt/testing/fake-browser';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

describe('DevLogsView', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    fakeBrowser.reset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('shows newest logs first, filters by level, updates live, copies redacted output, and clears', async () => {
    await appendLogEntry({
      level: 'info',
      source: 'content',
      event: 'video_detected',
      message: 'Detected demo video',
      ts: 1000,
    });
    await appendLogEntry({
      level: 'error',
      source: 'provider',
      event: 'gemini_error',
      message: 'Quota exceeded',
      ts: 2000,
      data: { apiKey: 'AIza-secret', status: 429 },
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    await act(async () => {
      root.render(<DevLogsView videoId="vid-1" activeProvider="gemini" onClose={vi.fn()} />);
      await flushAsync();
    });

    const items = container.querySelectorAll('li');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('gemini_error');
    expect(items[1]?.textContent).toContain('video_detected');
    expect(container.textContent).not.toContain('AIza-secret');
    expect(container.textContent).toContain('[REDACTED]');

    // Live update when a new log arrives.
    await act(async () => {
      await appendLogEntry({
        level: 'warn',
        source: 'pipeline',
        event: 'block_rate_limited',
        message: 'Paused at block 1',
        ts: 3000,
      });
      await flushAsync();
    });
    expect(container.querySelectorAll('li')).toHaveLength(3);

    // Filter to Errors.
    const errorsBtn = Array.from(container.querySelectorAll('nav button')).find((b) =>
      b.textContent?.includes('Errors (1)'),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      errorsBtn?.click();
      await flushAsync();
    });
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.textContent).toContain('Quota exceeded');

    // Copy filtered export.
    const copyBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Copy',
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      copyBtn?.click();
      await flushAsync();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    const copiedText = String(writeText.mock.calls[0]?.[0]);
    expect(copiedText).toContain('Video ID: vid-1');
    expect(copiedText).toContain('gemini_error');
    expect(copiedText).not.toContain('AIza-secret');
    expect(container.textContent).toContain('Copied!');

    // Clear all logs.
    const clearBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Clear',
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      clearBtn?.click();
      await flushAsync();
    });
    expect(container.textContent).toContain('No logs recorded');
  });
});
