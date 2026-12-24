import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  MAX_LOG_ENTRIES,
  appendLogEntry,
  clearStoredLogs,
  formatLogsForExport,
  getStoredLogs,
  onLogsChanged,
  sanitizeLogData,
} from '@/lib/debug/logger';

describe('dev logger', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  it('redacts sensitive keys recursively and truncates overly long strings', () => {
    const clean = sanitizeLogData({
      apiKey: 'AIza-secret',
      nested: {
        Authorization: 'Bearer sk-or-123',
        code_verifier: 'pkce-secret',
        secretToken: 'tok-999',
        provider: 'openrouter',
      },
      longText: 'x'.repeat(800),
      err: new Error('Network down'),
    });

    expect(clean?.apiKey).toBe('[REDACTED]');
    expect(clean?.nested).toEqual({
      Authorization: '[REDACTED]',
      code_verifier: '[REDACTED]',
      secretToken: '[REDACTED]',
      provider: 'openrouter',
    });
    expect(String(clean?.longText).length).toBeLessThanOrEqual(500);
    expect((clean?.err as { message: string }).message).toBe('Network down');
  });

  it('caps stored logs as a FIFO ring buffer at MAX_LOG_ENTRIES', async () => {
    for (let i = 0; i < MAX_LOG_ENTRIES + 5; i += 1) {
      await appendLogEntry({
        level: 'info',
        source: 'background',
        event: 'tick',
        message: `Entry ${i}`,
        ts: 1000 + i,
      });
    }

    const stored = await getStoredLogs();
    expect(stored).toHaveLength(MAX_LOG_ENTRIES);
    expect(stored[0]?.message).toBe('Entry 5');
    expect(stored[stored.length - 1]?.message).toBe(`Entry ${MAX_LOG_ENTRIES + 4}`);
  });

  it('formats redacted export output with metadata and notifies live subscribers', async () => {
    const listener = vi.fn();
    const unsubscribe = onLogsChanged(listener);

    const entry = await appendLogEntry({
      level: 'error',
      source: 'provider',
      event: 'openrouter_error',
      message: 'Rate limit reached',
      ts: Date.UTC(2026, 11, 24, 15, 0, 0),
      data: { status: 429, apiKey: 'sk-should-hide' },
    });

    expect(listener).toHaveBeenCalledTimes(1);
    const exported = formatLogsForExport([entry], {
      version: '0.1.0',
      videoId: 'jNQXAC9IVRw',
      activeProvider: 'openrouter',
    });

    expect(exported).toContain('# UmActually Dev Logs');
    expect(exported).toContain('Video ID: jNQXAC9IVRw');
    expect(exported).toContain('[ERROR] [provider] openrouter_error: Rate limit reached');
    expect(exported).toContain('"apiKey":"[REDACTED]"');
    expect(exported).not.toContain('sk-should-hide');

    unsubscribe();
    await clearStoredLogs();
    expect(await getStoredLogs()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
