// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { attachYouTubeBridge, findPlayerResponse } from '@/entrypoints/yt-bridge.content';
import {
  YT_BRIDGE_REQUEST_EVENT,
  YT_BRIDGE_RESPONSE_EVENT,
  type YouTubePlayerResponse,
} from '@/lib/youtube/captions';

describe('yt-bridge MAIN-world script', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    delete (window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse;
  });

  it('prefers #movie_player.getPlayerResponse over stale window.ytInitialPlayerResponse', () => {
    const player = document.createElement('div');
    player.id = 'movie_player';
    Object.assign(player, {
      getPlayerResponse: () => ({
        videoDetails: { videoId: 'vid-new', title: 'Live Player Title' },
        captions: { playerCaptionsTracklistRenderer: { captionTracks: [] } },
        extraNoise: 'should-be-stripped',
      }),
    });
    document.body.appendChild(player);

    (window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse = {
      videoDetails: { videoId: 'vid-new', title: 'Stale Window Title' },
    };

    const result = findPlayerResponse('vid-new', document, window);
    expect(result).toEqual({
      videoDetails: { videoId: 'vid-new', title: 'Live Player Title' },
      captions: { playerCaptionsTracklistRenderer: { captionTracks: [] } },
    });
    expect('extraNoise' in (result as Record<string, unknown>)).toBe(false);
  });

  it('falls back to window.ytInitialPlayerResponse when #movie_player is absent or stale', () => {
    (window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse = {
      videoDetails: { videoId: 'vid-target', title: 'Initial Title' },
      unrelatedField: 123,
    };

    expect(findPlayerResponse('vid-target', document, window)).toEqual({
      videoDetails: { videoId: 'vid-target', title: 'Initial Title' },
      captions: undefined,
    });

    const player = document.createElement('div');
    player.id = 'movie_player';
    Object.assign(player, {
      getPlayerResponse: () => ({
        videoDetails: { videoId: 'vid-stale', title: 'Wrong Video' },
      }),
    });
    document.body.appendChild(player);

    expect(findPlayerResponse('vid-target', document, window)?.videoDetails?.title).toBe(
      'Initial Title',
    );
  });

  it('returns null when no candidate matches the requested videoId', () => {
    (window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse = {
      videoDetails: { videoId: 'vid-other', title: 'Other' },
    };
    expect(findPlayerResponse('vid-missing', document, window)).toBeNull();
  });

  it('responds to bridge CustomEvent requests and stops after cleanup', () => {
    (window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse = {
      videoDetails: { videoId: 'vid-ev', title: 'Event Video' },
    };

    const cleanup = attachYouTubeBridge(document, window);
    const onResponse = vi.fn();
    window.addEventListener(YT_BRIDGE_RESPONSE_EVENT, onResponse);

    window.dispatchEvent(
      new CustomEvent(YT_BRIDGE_REQUEST_EVENT, {
        detail: { requestId: 'req-42', videoId: 'vid-ev' },
      }),
    );

    expect(onResponse).toHaveBeenCalledTimes(1);
    const detail = (
      onResponse.mock.calls[0]?.[0] as CustomEvent<{
        requestId: string;
        playerResponse: YouTubePlayerResponse | null;
      }>
    ).detail;
    expect(detail.requestId).toBe('req-42');
    expect(detail.playerResponse?.videoDetails?.title).toBe('Event Video');

    cleanup();

    window.dispatchEvent(
      new CustomEvent(YT_BRIDGE_REQUEST_EVENT, {
        detail: { requestId: 'req-43', videoId: 'vid-ev' },
      }),
    );
    expect(onResponse).toHaveBeenCalledTimes(1);
    window.removeEventListener(YT_BRIDGE_RESPONSE_EVENT, onResponse);
  });
});
