import {
  YT_BRIDGE_REQUEST_EVENT,
  YT_BRIDGE_RESPONSE_EVENT,
  type YouTubePlayerResponse,
} from '@/lib/youtube/captions';

interface BridgeRequestDetail {
  requestId?: string;
  videoId?: string;
}

interface MoviePlayerElement extends HTMLElement {
  getPlayerResponse?: () => unknown;
}

function readCandidateResponse(candidate: unknown, videoId: string): YouTubePlayerResponse | null {
  if (typeof candidate !== 'object' || candidate === null) return null;
  const response = candidate as YouTubePlayerResponse;
  if (response.videoDetails?.videoId !== videoId) return null;

  return {
    videoDetails: response.videoDetails,
    captions: response.captions,
  };
}

function findPlayerResponse(videoId: string): YouTubePlayerResponse | null {
  const moviePlayer = document.getElementById('movie_player') as MoviePlayerElement | null;
  if (moviePlayer && typeof moviePlayer.getPlayerResponse === 'function') {
    const fromPlayer = readCandidateResponse(moviePlayer.getPlayerResponse(), videoId);
    if (fromPlayer) return fromPlayer;
  }

  const fromWindow = readCandidateResponse(
    (window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse,
    videoId,
  );
  return fromWindow;
}

export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  world: 'MAIN',
  main() {
    window.addEventListener(YT_BRIDGE_REQUEST_EVENT, (event: Event) => {
      const detail = (event as CustomEvent<BridgeRequestDetail>).detail;
      if (!detail || typeof detail.requestId !== 'string' || typeof detail.videoId !== 'string') {
        return;
      }

      const playerResponse = findPlayerResponse(detail.videoId);
      window.dispatchEvent(
        new CustomEvent(YT_BRIDGE_RESPONSE_EVENT, {
          detail: { requestId: detail.requestId, playerResponse },
        }),
      );
    });
  },
});
