import type { ThemeMode } from '@/lib/types';

export interface PlayheadUpdate {
  videoId: string;
  currentTimeSec: number;
  isSeek: boolean;
}

export interface PlayerControllerCallbacks {
  onVideoChange: (videoId: string) => void;
  onLeaveWatchPage: () => void;
  onPlayheadUpdate: (update: PlayheadUpdate) => void;
}

export interface PlayerControllerOptions {
  throttleMs?: number;
  doc?: Document;
  win?: Window;
}

export interface YouTubePlayerController {
  start: () => void;
  destroy: () => void;
  seekTo: (timeSec: number) => boolean;
  getCurrentVideoId: () => string | null;
  getDurationSec: () => number;
  getCurrentTimeSec: () => number;
}

export function extractVideoIdFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.pathname !== '/watch') return null;
    const videoId = parsed.searchParams.get('v')?.trim();
    return videoId ? videoId : null;
  } catch {
    return null;
  }
}

export function isAdPlaying(doc: Document = document): boolean {
  const player = doc.querySelector('.html5-video-player');
  if (!player) return false;
  return player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
}

export function detectYouTubeTheme(doc: Document = document): ThemeMode {
  return doc.documentElement.hasAttribute('dark') ? 'dark' : 'light';
}

export function observeYouTubeTheme(
  onChange: (theme: ThemeMode) => void,
  doc: Document = document,
): () => void {
  let currentTheme = detectYouTubeTheme(doc);
  onChange(currentTheme);

  const observer = new MutationObserver(() => {
    const nextTheme = detectYouTubeTheme(doc);
    if (nextTheme !== currentTheme) {
      currentTheme = nextTheme;
      onChange(nextTheme);
    }
  });

  observer.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ['dark'],
  });

  return () => {
    observer.disconnect();
  };
}

export function createYouTubePlayerController(
  callbacks: PlayerControllerCallbacks,
  options: PlayerControllerOptions = {},
): YouTubePlayerController {
  const throttleMs = options.throttleMs ?? 300;
  const doc = options.doc ?? document;
  const win = options.win ?? window;

  let currentVideoId: string | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let videoObserver: MutationObserver | null = null;
  let lastEmitMs = -Infinity;
  let started = false;

  const stopVideoObserver = (): void => {
    if (videoObserver) {
      videoObserver.disconnect();
      videoObserver = null;
    }
  };

  const handleTimeUpdate = (): void => {
    if (!currentVideoId || !videoEl || isAdPlaying(doc)) return;
    const now = Date.now();
    if (now - lastEmitMs < throttleMs) return;
    lastEmitMs = now;
    const time = Number.isFinite(videoEl.currentTime) ? Math.max(0, videoEl.currentTime) : 0;
    callbacks.onPlayheadUpdate({ videoId: currentVideoId, currentTimeSec: time, isSeek: false });
  };

  const handleSeeked = (): void => {
    if (!currentVideoId || !videoEl || isAdPlaying(doc)) return;
    lastEmitMs = Date.now();
    const time = Number.isFinite(videoEl.currentTime) ? Math.max(0, videoEl.currentTime) : 0;
    callbacks.onPlayheadUpdate({ videoId: currentVideoId, currentTimeSec: time, isSeek: true });
  };

  const detachVideo = (): void => {
    stopVideoObserver();
    if (videoEl) {
      videoEl.removeEventListener('timeupdate', handleTimeUpdate);
      videoEl.removeEventListener('seeked', handleSeeked);
      videoEl = null;
    }
  };

  const attachVideo = (): boolean => {
    const found = doc.querySelector('video');
    if (!found) return false;
    if (found === videoEl) {
      stopVideoObserver();
      return true;
    }
    detachVideo();
    videoEl = found;
    videoEl.addEventListener('timeupdate', handleTimeUpdate);
    videoEl.addEventListener('seeked', handleSeeked);
    return true;
  };

  const ensureVideoAttached = (): void => {
    if (attachVideo() || videoObserver) return;
    const target = doc.body ?? doc.documentElement;
    videoObserver = new MutationObserver(() => {
      if (attachVideo()) {
        stopVideoObserver();
      }
    });
    videoObserver.observe(target, { childList: true, subtree: true });
  };

  const handleNav = (): void => {
    const nextVideoId = extractVideoIdFromUrl(win.location.href);

    if (!nextVideoId) {
      if (currentVideoId !== null) {
        detachVideo();
        currentVideoId = null;
        lastEmitMs = -Infinity;
        callbacks.onLeaveWatchPage();
      }
      return;
    }

    if (nextVideoId === currentVideoId) {
      ensureVideoAttached();
      return;
    }

    currentVideoId = nextVideoId;
    lastEmitMs = -Infinity;
    ensureVideoAttached();
    callbacks.onVideoChange(nextVideoId);
  };

  return {
    start() {
      if (started) return;
      started = true;
      win.addEventListener('yt-navigate-finish', handleNav);
      win.addEventListener('popstate', handleNav);
      handleNav();
    },

    destroy() {
      if (!started) return;
      started = false;
      win.removeEventListener('yt-navigate-finish', handleNav);
      win.removeEventListener('popstate', handleNav);
      detachVideo();
      currentVideoId = null;
      lastEmitMs = -Infinity;
    },

    seekTo(timeSec: number): boolean {
      const target = videoEl ?? doc.querySelector('video');
      if (!target || isAdPlaying(doc)) return false;
      target.currentTime = Math.max(0, timeSec);
      return true;
    },

    getCurrentVideoId(): string | null {
      return currentVideoId;
    },

    getDurationSec(): number {
      const target = videoEl ?? doc.querySelector('video');
      if (!target || !Number.isFinite(target.duration) || target.duration <= 0) return 0;
      return target.duration;
    },

    getCurrentTimeSec(): number {
      const target = videoEl ?? doc.querySelector('video');
      if (!target || !Number.isFinite(target.currentTime) || target.currentTime < 0) return 0;
      return target.currentTime;
    },
  };
}
