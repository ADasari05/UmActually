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

export function findPlayerResponse(
  videoId: string,
  doc: Document = document,
  win: Window = window,
): YouTubePlayerResponse | null {
  const moviePlayer = doc.getElementById('movie_player') as MoviePlayerElement | null;
  if (moviePlayer && typeof moviePlayer.getPlayerResponse === 'function') {
    const fromPlayer = readCandidateResponse(moviePlayer.getPlayerResponse(), videoId);
    if (fromPlayer) return fromPlayer;
  }

  return readCandidateResponse(
    (win as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse,
    videoId,
  );
}

export function attachYouTubeBridge(doc: Document = document, win: Window = window): () => void {
  const handleRequest = (event: Event): void => {
    const detail = (event as CustomEvent<BridgeRequestDetail>).detail;
    if (!detail || typeof detail.requestId !== 'string' || typeof detail.videoId !== 'string') {
      return;
    }

    const playerResponse = findPlayerResponse(detail.videoId, doc, win);
    win.dispatchEvent(
      new CustomEvent(YT_BRIDGE_RESPONSE_EVENT, {
        detail: { requestId: detail.requestId, playerResponse },
      }),
    );
  };

  win.addEventListener(YT_BRIDGE_REQUEST_EVENT, handleRequest);
  return () => {
    win.removeEventListener(YT_BRIDGE_REQUEST_EVENT, handleRequest);
  };
}

export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  world: 'MAIN',
  main() {
    attachYouTubeBridge();
  },
});
