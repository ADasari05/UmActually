// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createYouTubePlayerController,
  detectYouTubeTheme,
  extractVideoIdFromUrl,
  isAdPlaying,
  observeYouTubeTheme,
} from '@/lib/youtube/player';

describe('YouTube player controller', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('dark');
    window.history.replaceState({}, '', '/');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('extracts video IDs strictly from /watch URLs', () => {
    expect(extractVideoIdFromUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s')).toBe(
      'dQw4w9WgXcQ',
    );
    expect(extractVideoIdFromUrl('https://www.youtube.com/shorts/abc123')).toBeNull();
    expect(extractVideoIdFromUrl('https://www.youtube.com/')).toBeNull();
    expect(extractVideoIdFromUrl('https://www.youtube.com/results?search_query=test')).toBeNull();
    expect(extractVideoIdFromUrl('not-a-url')).toBeNull();
  });

  it('detects and observes YouTube light/dark theme changes', async () => {
    expect(detectYouTubeTheme(document)).toBe('light');

    const onChange = vi.fn();
    const stop = observeYouTubeTheme(onChange, document);
    expect(onChange).toHaveBeenLastCalledWith('light');

    document.documentElement.setAttribute('dark', '');
    await Promise.resolve();
    expect(onChange).toHaveBeenLastCalledWith('dark');
    expect(onChange).toHaveBeenCalledTimes(2);

    // Same attribute value should not emit again.
    document.documentElement.setAttribute('dark', 'true');
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(2);

    document.documentElement.removeAttribute('dark');
    await Promise.resolve();
    expect(onChange).toHaveBeenLastCalledWith('light');
    expect(onChange).toHaveBeenCalledTimes(3);

    stop();
    document.documentElement.setAttribute('dark', '');
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('detects ad playback from player classes', () => {
    const player = document.createElement('div');
    player.className = 'html5-video-player';
    document.body.appendChild(player);

    expect(isAdPlaying(document)).toBe(false);
    player.classList.add('ad-showing');
    expect(isAdPlaying(document)).toBe(true);

    player.classList.remove('ad-showing');
    player.classList.add('ad-interrupting');
    expect(isAdPlaying(document)).toBe(true);
  });

  it('handles SPA navigation, deduplication, and leaving watch pages', () => {
    window.history.replaceState({}, '', '/watch?v=vid-1');
    const onVideoChange = vi.fn();
    const onLeaveWatchPage = vi.fn();
    const onPlayheadUpdate = vi.fn();

    const controller = createYouTubePlayerController({
      onVideoChange,
      onLeaveWatchPage,
      onPlayheadUpdate,
    });

    controller.start();
    expect(onVideoChange).toHaveBeenCalledTimes(1);
    expect(onVideoChange).toHaveBeenLastCalledWith('vid-1');

    // Duplicate event for the same video should be ignored.
    window.dispatchEvent(new Event('yt-navigate-finish'));
    expect(onVideoChange).toHaveBeenCalledTimes(1);

    window.history.replaceState({}, '', '/watch?v=vid-2');
    window.dispatchEvent(new Event('yt-navigate-finish'));
    expect(onVideoChange).toHaveBeenCalledTimes(2);
    expect(onVideoChange).toHaveBeenLastCalledWith('vid-2');
    expect(controller.getCurrentVideoId()).toBe('vid-2');

    window.history.replaceState({}, '', '/');
    window.dispatchEvent(new Event('popstate'));
    expect(onLeaveWatchPage).toHaveBeenCalledTimes(1);
    expect(controller.getCurrentVideoId()).toBeNull();

    controller.destroy();
  });

  it('throttles timeupdate, emits seeked immediately, suppresses ads, and supports seekTo', () => {
    window.history.replaceState({}, '', '/watch?v=vid-1');
    const player = document.createElement('div');
    player.className = 'html5-video-player';
    const video = document.createElement('video');
    Object.defineProperty(video, 'duration', { value: 600, configurable: true });
    player.appendChild(video);
    document.body.appendChild(player);

    const onPlayheadUpdate = vi.fn();
    const controller = createYouTubePlayerController(
      {
        onVideoChange: vi.fn(),
        onLeaveWatchPage: vi.fn(),
        onPlayheadUpdate,
      },
      { throttleMs: 300 },
    );

    controller.start();

    video.currentTime = 10;
    video.dispatchEvent(new Event('timeupdate'));
    expect(onPlayheadUpdate).toHaveBeenCalledTimes(1);
    expect(onPlayheadUpdate).toHaveBeenLastCalledWith({
      videoId: 'vid-1',
      currentTimeSec: 10,
      isSeek: false,
    });

    // Within throttle window -> suppressed.
    vi.advanceTimersByTime(100);
    video.currentTime = 11;
    video.dispatchEvent(new Event('timeupdate'));
    expect(onPlayheadUpdate).toHaveBeenCalledTimes(1);

    // seeked bypasses throttle.
    video.currentTime = 120;
    video.dispatchEvent(new Event('seeked'));
    expect(onPlayheadUpdate).toHaveBeenCalledTimes(2);
    expect(onPlayheadUpdate).toHaveBeenLastCalledWith({
      videoId: 'vid-1',
      currentTimeSec: 120,
      isSeek: true,
    });

    // After throttle window -> emits again.
    vi.advanceTimersByTime(350);
    video.currentTime = 121;
    video.dispatchEvent(new Event('timeupdate'));
    expect(onPlayheadUpdate).toHaveBeenCalledTimes(3);

    // Ad playing suppresses updates and seekTo.
    player.classList.add('ad-showing');
    vi.advanceTimersByTime(500);
    video.currentTime = 125;
    video.dispatchEvent(new Event('timeupdate'));
    video.dispatchEvent(new Event('seeked'));
    expect(onPlayheadUpdate).toHaveBeenCalledTimes(3);
    expect(controller.seekTo(200)).toBe(false);
    expect(video.currentTime).toBe(125);

    // Normal seekTo works when no ad plays.
    player.classList.remove('ad-showing');
    expect(controller.seekTo(200)).toBe(true);
    expect(video.currentTime).toBe(200);
    expect(controller.getDurationSec()).toBe(600);
    expect(controller.getCurrentTimeSec()).toBe(200);

    // destroy detaches listeners.
    controller.destroy();
    vi.advanceTimersByTime(500);
    video.currentTime = 205;
    video.dispatchEvent(new Event('timeupdate'));
    video.dispatchEvent(new Event('seeked'));
    expect(onPlayheadUpdate).toHaveBeenCalledTimes(3);
  });
});
