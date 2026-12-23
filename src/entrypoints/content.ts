import { isTabMessage, sendRuntimeMessage } from '@/lib/messaging';
import {
  YT_BRIDGE_REQUEST_EVENT,
  YT_BRIDGE_RESPONSE_EVENT,
  fetchCaptionSegments,
  fetchWatchPagePlayerResponse,
  selectEnglishCaptionTrack,
  type YouTubePlayerResponse,
} from '@/lib/youtube/captions';
import { createYouTubePlayerController, observeYouTubeTheme } from '@/lib/youtube/player';

interface BridgeResponseDetail {
  requestId?: string;
  playerResponse?: YouTubePlayerResponse | null;
}

function requestMainWorldPlayerResponse(
  videoId: string,
  timeoutMs: number = 800,
): Promise<YouTubePlayerResponse | null> {
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  return new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener(YT_BRIDGE_RESPONSE_EVENT, handleResponse);
    };

    const handleResponse = (event: Event) => {
      const detail = (event as CustomEvent<BridgeResponseDetail>).detail;
      if (!detail || detail.requestId !== requestId) return;
      settled = true;
      cleanup();
      resolve(detail.playerResponse ?? null);
    };

    const timer = window.setTimeout(() => {
      if (settled) return;
      cleanup();
      resolve(null);
    }, timeoutMs);

    window.addEventListener(YT_BRIDGE_RESPONSE_EVENT, handleResponse);
    window.dispatchEvent(
      new CustomEvent(YT_BRIDGE_REQUEST_EVENT, {
        detail: { requestId, videoId },
      }),
    );
  });
}

function cleanDocumentTitle(): string {
  return document.title.replace(/\s*-\s*YouTube$/i, '').trim();
}

export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  main(ctx) {
    let loadSeq = 0;

    const stopTheme = observeYouTubeTheme((theme) => {
      void sendRuntimeMessage({ type: 'THEME_CHANGED', theme }).catch(() => {});
    });

    const controller = createYouTubePlayerController({
      onVideoChange(videoId) {
        const seq = ++loadSeq;

        void (async () => {
          let playerResponse = await requestMainWorldPlayerResponse(videoId);
          if (seq !== loadSeq) return;

          if (!playerResponse) {
            playerResponse = await fetchWatchPagePlayerResponse(videoId).catch(() => null);
            if (seq !== loadSeq) return;
          }

          const title = playerResponse?.videoDetails?.title?.trim() || cleanDocumentTitle();
          const parsedLength = Number(playerResponse?.videoDetails?.lengthSeconds);
          const durationSec =
            Number.isFinite(parsedLength) && parsedLength > 0
              ? parsedLength
              : controller.getDurationSec();

          const track = selectEnglishCaptionTrack(playerResponse);
          if (!track) {
            await sendRuntimeMessage({
              type: 'VIDEO_CHANGED',
              videoId,
              title,
              durationSec,
              hasEnglishCaptions: false,
            }).catch(() => {});
            return;
          }

          try {
            const segments = await fetchCaptionSegments(track);
            if (seq !== loadSeq) return;

            await sendRuntimeMessage({
              type: 'VIDEO_CHANGED',
              videoId,
              title,
              durationSec,
              hasEnglishCaptions: segments.length > 0,
              segments,
            }).catch(() => {});
          } catch (err) {
            if (seq !== loadSeq) return;
            console.warn('UmActually failed to fetch captions:', err);
            await sendRuntimeMessage({
              type: 'VIDEO_CHANGED',
              videoId,
              title,
              durationSec,
              hasEnglishCaptions: false,
            }).catch(() => {});
          }
        })();
      },

      onLeaveWatchPage() {
        loadSeq += 1;
        void sendRuntimeMessage({ type: 'VIDEO_CLEARED' }).catch(() => {});
      },

      onPlayheadUpdate(update) {
        void sendRuntimeMessage({
          type: 'PLAYHEAD_UPDATE',
          videoId: update.videoId,
          currentTimeSec: update.currentTimeSec,
          isSeek: update.isSeek,
        }).catch(() => {});
      },
    });

    const onTabMessage = (message: unknown): boolean => {
      if (!isTabMessage(message)) return false;
      if (message.type === 'SEEK_COMMAND' && message.videoId === controller.getCurrentVideoId()) {
        controller.seekTo(message.timeSec);
      }
      return false;
    };

    browser.runtime.onMessage.addListener(onTabMessage);
    controller.start();

    ctx.onInvalidated(() => {
      loadSeq += 1;
      stopTheme();
      controller.destroy();
      browser.runtime.onMessage.removeListener(onTabMessage);
    });
  },
});
