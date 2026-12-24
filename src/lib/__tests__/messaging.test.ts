import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  isRuntimeMessage,
  isTabMessage,
  sendRuntimeMessage,
  sendTabMessage,
} from '@/lib/messaging';
import { createIdleSnapshot } from '@/lib/types';

describe('messaging', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  it('validates runtime message payloads', () => {
    expect(isRuntimeMessage({ type: 'GET_VIDEO_STATE' })).toBe(true);
    expect(isRuntimeMessage({ type: 'THEME_CHANGED', theme: 'light' })).toBe(true);
    expect(isRuntimeMessage({ type: 'SETTINGS_UPDATED' })).toBe(true);
    expect(isRuntimeMessage({ type: 'START_VERIFICATION', tabId: 1 })).toBe(true);
    expect(isRuntimeMessage({ type: 'VIDEO_CLEARED' })).toBe(true);
    expect(
      isRuntimeMessage({
        type: 'VIDEO_CHANGED',
        videoId: 'vid-1',
        title: 'Test',
        durationSec: 120,
        hasEnglishCaptions: true,
        segments: [],
      }),
    ).toBe(true);
    expect(
      isRuntimeMessage({
        type: 'PLAYHEAD_UPDATE',
        videoId: 'vid-1',
        currentTimeSec: 15,
        isSeek: true,
      }),
    ).toBe(true);
    expect(isRuntimeMessage({ type: 'SEEK_VIDEO', videoId: 'vid-1', timeSec: 45 })).toBe(true);
    expect(
      isRuntimeMessage({
        type: 'PUTER_CHAT_REQUEST',
        requestId: 'req-1',
        model: 'gemini-3.5-flash-lite',
        systemPrompt: 'sys',
        userPrompt: 'usr',
      }),
    ).toBe(true);

    expect(isRuntimeMessage(null)).toBe(false);
    expect(isRuntimeMessage(undefined)).toBe(false);
    expect(isRuntimeMessage({})).toBe(false);
    expect(isRuntimeMessage({ type: 'UNKNOWN' })).toBe(false);
    expect(isRuntimeMessage({ type: 123 })).toBe(false);
  });

  it('validates tab message payloads', () => {
    expect(isTabMessage({ type: 'VERDICTS_UPDATE', videoId: 'abc', verdicts: [] })).toBe(true);
    expect(isTabMessage({ type: 'STATUS_UPDATE', videoId: 'abc', status: { state: 'IDLE' } })).toBe(
      true,
    );
    expect(isTabMessage({ type: 'SEEK_COMMAND', videoId: 'abc', timeSec: 42 })).toBe(true);
    expect(isTabMessage({ type: 'REQUEST_VIDEO_SYNC' })).toBe(true);

    expect(isTabMessage(null)).toBe(false);
    expect(isTabMessage({})).toBe(false);
    expect(isTabMessage({ type: 'GET_VIDEO_STATE' })).toBe(false);
  });

  it('delivers typed runtime messages and resolves with the response', async () => {
    const expected = createIdleSnapshot('light');
    fakeBrowser.runtime.onMessage.addListener((msg: unknown) => {
      if (isRuntimeMessage(msg) && msg.type === 'GET_VIDEO_STATE') {
        return Promise.resolve(expected);
      }
      return undefined;
    });

    const response = await sendRuntimeMessage({ type: 'GET_VIDEO_STATE', tabId: 7 });
    expect(response).toEqual(expected);
  });

  it('returns false when sending a tab message with no receiver', async () => {
    const delivered = await sendTabMessage(999, {
      type: 'SEEK_COMMAND',
      videoId: 'vid-1',
      timeSec: 12,
    });
    expect(delivered).toBe(false);
  });
});
