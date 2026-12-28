import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PlayerToast from '@/components/PlayerToast';
import TimelineMarkers from '@/components/TimelineMarkers';
import { createLogger } from '@/lib/debug/logger';
import { isTabMessage, sendRuntimeMessage, type RuntimeMessage } from '@/lib/messaging';
import type { FactCheckVerdict } from '@/lib/types';
import {
  YT_BRIDGE_REQUEST_EVENT,
  YT_BRIDGE_RESPONSE_EVENT,
  fetchCaptionSegments,
  fetchWatchPagePlayerResponse,
  loadTranscriptSegmentsFromPanel,
  selectEnglishCaptionTrack,
  type YouTubePlayerResponse,
} from '@/lib/youtube/captions';
import { findActiveVerdictAtTime } from '@/lib/youtube/overlay';
import {
  createYouTubePlayerController,
  detectYouTubeTheme,
  isAdPlaying,
  observeYouTubeTheme,
} from '@/lib/youtube/player';

interface BridgeResponseDetail {
  requestId?: string;
  playerResponse?: YouTubePlayerResponse | null;
}

const MARKERS_HOST_ID = 'umactually-markers-host';
const TOAST_HOST_ID = 'umactually-toast-host';

const MARKERS_CSS = `
  :host {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 35;
    font-family: "YouTube Sans", "Roboto", system-ui, sans-serif;
  }
  .ua-markers-track {
    position: relative;
    width: 100%;
    height: 100%;
  }
  .ua-marker-anchor {
    position: absolute;
    top: 50%;
    transform: translate(-50%, -50%);
    pointer-events: auto;
  }
  .ua-marker-tick {
    width: 24px;
    height: 24px;
    background: transparent;
    border: none;
    padding: 0;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
  }
  .ua-marker-bar {
    width: 6px;
    height: 12px;
    border: 1px solid rgba(0, 0, 0, 0.55);
    border-radius: 2px;
    display: block;
    transition: transform 120ms ease;
  }
  .ua-marker-flagged {
    height: 15px;
    width: 7px;
  }
  .ua-marker-subtle {
    opacity: 0.72;
  }
  .ua-marker-tick:hover .ua-marker-bar,
  .ua-marker-tick:focus-visible .ua-marker-bar {
    transform: scale(1.25);
  }
  .ua-marker-tick:focus-visible {
    outline: 2px solid #3b82f6;
    outline-offset: 1px;
  }
  @media (prefers-reduced-motion: reduce) {
    .ua-marker-bar {
      transition: none;
    }
  }
  .ua-marker-tooltip {
    position: absolute;
    bottom: 20px;
    left: 50%;
    transform: translateX(-50%);
    width: 220px;
    background: rgba(15, 15, 15, 0.96);
    color: #f4f4f5;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 12px;
    line-height: 1.35;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
    pointer-events: none;
    z-index: 40;
  }
  .ua-tooltip-badge {
    display: inline-block;
    color: #09090b;
    font-weight: 700;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 999px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    margin-right: 6px;
  }
  .ua-tooltip-time {
    color: #a1a1aa;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .ua-tooltip-claim {
    margin-top: 4px;
    color: #f4f4f5;
  }
`;

const TOAST_CSS = `
  :host {
    position: absolute;
    top: 14px;
    right: 14px;
    z-index: 60;
    pointer-events: none;
    font-family: "YouTube Sans", "Roboto", system-ui, sans-serif;
  }
  .ua-toast {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    max-width: 290px;
    background: rgba(15, 15, 15, 0.92);
    color: #f4f4f5;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 10px;
    padding: 8px 10px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    pointer-events: auto;
  }
  .ua-toast-body {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    background: transparent;
    border: none;
    border-radius: 6px;
    padding: 2px;
    margin: 0;
    color: inherit;
    text-align: left;
    cursor: pointer;
    flex: 1;
    min-width: 0;
  }
  .ua-toast-body:focus-visible,
  .ua-toast-close:focus-visible {
    outline: 2px solid #3b82f6;
    outline-offset: 2px;
  }
  .ua-toast-dot {
    width: 10px;
    height: 10px;
    border-radius: 999px;
    margin-top: 4px;
    flex-shrink: 0;
  }
  .ua-toast-content {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .ua-toast-header {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #e4e4e7;
  }
  .ua-toast-text {
    font-size: 12px;
    line-height: 1.3;
    color: #f4f4f5;
    overflow-wrap: anywhere;
  }
  .ua-toast-close {
    background: transparent;
    border: none;
    border-radius: 6px;
    color: #d4d4d8;
    min-width: 28px;
    min-height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    cursor: pointer;
    flex-shrink: 0;
  }
  .ua-toast-close:hover {
    color: #fff;
    background: rgba(255, 255, 255, 0.12);
  }
`;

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

interface ShadowMount {
  host: HTMLDivElement;
  root: Root;
}

function mountShadowRoot(
  parent: Element,
  hostId: string,
  cssText: string,
): ShadowMount {
  const existing = parent.querySelector(`#${hostId}`);
  if (existing) existing.remove();

  const host = document.createElement('div');
  host.id = hostId;
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = cssText;
  shadow.appendChild(style);

  const appRoot = document.createElement('div');
  shadow.appendChild(appRoot);
  parent.appendChild(host);

  return { host, root: createRoot(appRoot) };
}

export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  main(ctx) {
    const log = createLogger('content', { viaRuntime: true });
    let loadSeq = 0;
    let currentDurationSec = 0;
    let currentVerdicts: FactCheckVerdict[] = [];
    let toastVerdict: FactCheckVerdict | null = null;
    let lastVideoPayload: Extract<RuntimeMessage, { type: 'VIDEO_CHANGED' }> | null = null;
    const shownToastIds = new Set<string>();

    let markersMount: ShadowMount | null = null;
    let toastMount: ShadowMount | null = null;

    const unmountOverlays = (): void => {
      if (markersMount) {
        markersMount.root.unmount();
        markersMount.host.remove();
        markersMount = null;
      }
      if (toastMount) {
        toastMount.root.unmount();
        toastMount.host.remove();
        toastMount = null;
      }
    };

    const ensureOverlayMounts = (): void => {
      const progressBar = document.querySelector('.ytp-progress-bar');
      if (progressBar && (!markersMount || !progressBar.contains(markersMount.host))) {
        if (markersMount) {
          markersMount.root.unmount();
          markersMount.host.remove();
        }
        markersMount = mountShadowRoot(progressBar, MARKERS_HOST_ID, MARKERS_CSS);
      }

      const playerEl = document.querySelector('.html5-video-player');
      if (playerEl && (!toastMount || !playerEl.contains(toastMount.host))) {
        if (toastMount) {
          toastMount.root.unmount();
          toastMount.host.remove();
        }
        toastMount = mountShadowRoot(playerEl, TOAST_HOST_ID, TOAST_CSS);
      }
    };

    const handleSelectClaim = (verdict: FactCheckVerdict): void => {
      log.info('marker_selected', 'User selected claim marker/toast', {
        claimId: verdict.id,
        startSec: verdict.startSec,
        verdict: verdict.verdict,
      });
      controller.seekTo(verdict.startSec);
      toastVerdict = null;
      renderOverlays();
      void sendRuntimeMessage({ type: 'OPEN_SIDEPANEL', claimId: verdict.id }).catch(() => {});
    };

    const renderOverlays = (): void => {
      if (currentVerdicts.length === 0 && !toastVerdict) {
        if (markersMount) {
          markersMount.root.render(null);
        }
        if (toastMount) {
          toastMount.root.render(null);
        }
        return;
      }

      ensureOverlayMounts();

      const duration = currentDurationSec > 0 ? currentDurationSec : controller.getDurationSec();

      if (markersMount) {
        markersMount.root.render(
          createElement(TimelineMarkers, {
            verdicts: currentVerdicts,
            durationSec: duration,
            onSelect: handleSelectClaim,
          }),
        );
      }

      if (toastMount) {
        toastMount.root.render(
          createElement(PlayerToast, {
            verdict: isAdPlaying() ? null : toastVerdict,
            autoHideMs: 6000,
            onDismiss: () => {
              toastVerdict = null;
              renderOverlays();
            },
            onViewDetails: handleSelectClaim,
          }),
        );
      }
    };

    const stopTheme = observeYouTubeTheme((theme) => {
      void sendRuntimeMessage({ type: 'THEME_CHANGED', theme }).catch(() => {});
    });

    const controller = createYouTubePlayerController({
      onVideoChange(videoId) {
        const seq = ++loadSeq;
        log.info('video_detected', `Detected YouTube watch video ${videoId}`, { videoId });
        currentVerdicts = [];
        currentDurationSec = 0;
        toastVerdict = null;
        lastVideoPayload = null;
        shownToastIds.clear();
        renderOverlays();

        void (async () => {
          let source: 'bridge' | 'watch_html' | 'none' = 'bridge';
          let playerResponse = await requestMainWorldPlayerResponse(videoId);
          if (seq !== loadSeq) return;

          if (!playerResponse) {
            source = 'watch_html';
            playerResponse = await fetchWatchPagePlayerResponse(videoId).catch(() => null);
            if (seq !== loadSeq) return;
          }
          if (!playerResponse) source = 'none';

          log.info('player_response_loaded', `Player response resolved via ${source}`, {
            videoId,
            source,
          });

          const title = playerResponse?.videoDetails?.title?.trim() || cleanDocumentTitle();
          const parsedLength = Number(playerResponse?.videoDetails?.lengthSeconds);
          const durationSec =
            Number.isFinite(parsedLength) && parsedLength > 0
              ? parsedLength
              : controller.getDurationSec();
          currentDurationSec = durationSec;

          const track = selectEnglishCaptionTrack(playerResponse);
          if (!track) {
            log.warn('captions_missing', `No English caption track for ${videoId}`, { videoId });
            const payload: Extract<RuntimeMessage, { type: 'VIDEO_CHANGED' }> = {
              type: 'VIDEO_CHANGED',
              videoId,
              title,
              durationSec,
              hasEnglishCaptions: false,
            };
            lastVideoPayload = payload;
            await sendRuntimeMessage(payload).catch(() => {});
            return;
          }

          try {
            let captionSource: 'timedtext' | 'transcript_panel' = 'timedtext';
            let segments = await fetchCaptionSegments(track).catch((err) => {
              log.warn('timedtext_fetch_failed', 'Direct timedtext fetch failed', {
                videoId,
                error: err instanceof Error ? err.message : String(err),
              });
              return [];
            });
            if (seq !== loadSeq) return;

            if (segments.length === 0) {
              captionSource = 'transcript_panel';
              segments = await loadTranscriptSegmentsFromPanel(document);
              if (seq !== loadSeq) return;
            }

            if (segments.length > 0) {
              log.info('captions_loaded', `Extracted ${segments.length} caption segments`, {
                videoId,
                lang: track.languageCode,
                kind: track.kind ?? 'manual',
                segmentCount: segments.length,
                source: captionSource,
              });
            } else {
              log.warn('captions_empty', `Caption extraction returned 0 segments for ${videoId}`, {
                videoId,
                lang: track.languageCode,
              });
            }

            const payload: Extract<RuntimeMessage, { type: 'VIDEO_CHANGED' }> = {
              type: 'VIDEO_CHANGED',
              videoId,
              title,
              durationSec,
              hasEnglishCaptions: segments.length > 0,
              segments,
            };
            lastVideoPayload = payload;
            await sendRuntimeMessage(payload).catch(() => {});
          } catch (err) {
            if (seq !== loadSeq) return;
            log.error('captions_error', 'Unexpected caption extraction error', {
              videoId,
              error: err instanceof Error ? err.message : String(err),
            });
            const payload: Extract<RuntimeMessage, { type: 'VIDEO_CHANGED' }> = {
              type: 'VIDEO_CHANGED',
              videoId,
              title,
              durationSec,
              hasEnglishCaptions: false,
            };
            lastVideoPayload = payload;
            await sendRuntimeMessage(payload).catch(() => {});
          }
        })();
      },

      onLeaveWatchPage() {
        loadSeq += 1;
        log.info('video_cleared', 'Left YouTube watch page');
        currentVerdicts = [];
        currentDurationSec = 0;
        toastVerdict = null;
        lastVideoPayload = null;
        shownToastIds.clear();
        unmountOverlays();
        void sendRuntimeMessage({ type: 'VIDEO_CLEARED' }).catch(() => {});
      },

      onPlayheadUpdate(update) {
        void sendRuntimeMessage({
          type: 'PLAYHEAD_UPDATE',
          videoId: update.videoId,
          currentTimeSec: update.currentTimeSec,
          isSeek: update.isSeek,
        }).catch(() => {});

        if (update.isSeek) {
          log.debug('seek_detected', `User seeked to ${Math.round(update.currentTimeSec)}s`, {
            videoId: update.videoId,
            currentTimeSec: Math.round(update.currentTimeSec),
          });
          toastVerdict = null;
          shownToastIds.clear();
          renderOverlays();
          return;
        }

        if (isAdPlaying()) return;
        const active = findActiveVerdictAtTime(currentVerdicts, update.currentTimeSec);
        if (active && !shownToastIds.has(active.id)) {
          shownToastIds.add(active.id);
          toastVerdict = active;
          log.info('toast_shown', `Showing toast for ${active.id}`, {
            claimId: active.id,
            verdict: active.verdict,
          });
          renderOverlays();
        }
      },
    });

    const onTabMessage = (message: unknown): boolean => {
      if (!isTabMessage(message)) return false;
      const activeVideoId = controller.getCurrentVideoId();
      if (message.type === 'REQUEST_VIDEO_SYNC') {
        void sendRuntimeMessage({ type: 'THEME_CHANGED', theme: detectYouTubeTheme() }).catch(
          () => {},
        );
        if (lastVideoPayload && lastVideoPayload.videoId === activeVideoId) {
          void sendRuntimeMessage(lastVideoPayload).catch(() => {});
        }
      } else if (message.type === 'SEEK_COMMAND' && message.videoId === activeVideoId) {
        controller.seekTo(message.timeSec);
      } else if (message.type === 'VERDICTS_UPDATE' && message.videoId === activeVideoId) {
        log.info('verdicts_received', `Received ${message.verdicts.length} verdicts`, {
          videoId: activeVideoId,
          count: message.verdicts.length,
        });
        currentVerdicts = message.verdicts;
        renderOverlays();
      } else if (message.type === 'STATUS_UPDATE' && message.videoId === activeVideoId) {
        if (
          message.status.state === 'READY' &&
          message.status.totalDurationSec > 0 &&
          currentDurationSec <= 0
        ) {
          currentDurationSec = message.status.totalDurationSec;
          renderOverlays();
        }
      }
      return false;
    };

    browser.runtime.onMessage.addListener(onTabMessage);
    controller.start();

    ctx.onInvalidated(() => {
      loadSeq += 1;
      stopTheme();
      controller.destroy();
      unmountOverlays();
      try {
        browser.runtime?.onMessage?.removeListener(onTabMessage);
      } catch {
        // Extension context already invalidated on reload.
      }
    });
  },
});
