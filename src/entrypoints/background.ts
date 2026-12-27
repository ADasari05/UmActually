import type { UseStore } from 'idb-keyval';
import {
  appendLogEntry,
  clearStoredLogs,
  createLogger,
  getStoredLogs,
} from '@/lib/debug/logger';
import { isRuntimeMessage, sendTabMessage } from '@/lib/messaging';
import { createVerificationScheduler } from '@/lib/pipeline/scheduler';
import { connectOpenRouterPkce } from '@/lib/providers/openrouter';
import { callActiveProvider } from '@/lib/providers/router';
import type { LlmJsonRequest, LlmJsonResponse } from '@/lib/providers/types';
import { retrieveEvidenceForClaims } from '@/lib/retrieval/waterfall';
import { getCachedVideo, saveVideoBlockVerdicts } from '@/lib/storage/cache';
import { getProviderSettings, hasConnectedProvider } from '@/lib/storage/settings';
import {
  createIdleSnapshot,
  type CaptionSegment,
  type EvidenceSnippet,
  type ExtractedClaim,
  type VideoStateSnapshot,
} from '@/lib/types';
import { NO_CAPTIONS_MESSAGE } from '@/lib/youtube/captions';
import { extractVideoIdFromUrl } from '@/lib/youtube/player';

function isYouTubeWatchUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'youtube.com' && host !== 'www.youtube.com' && host !== 'm.youtube.com') {
      return false;
    }
    return extractVideoIdFromUrl(url) !== null;
  } catch {
    return false;
  }
}

export interface BackgroundOptions {
  cacheStore?: UseStore;
  callLlm?: (request: LlmJsonRequest) => Promise<LlmJsonResponse>;
  retrieveEvidence?: (claims: ExtractedClaim[]) => Promise<Map<string, EvidenceSnippet[]>>;
  keepAliveIntervalMs?: number;
}

export function setupBackground(options: BackgroundOptions = {}): void {
  const log = createLogger('background');

  browser.sidePanel
    ?.setPanelBehavior?.({ openPanelOnActionClick: true })
    .catch((err: unknown) => {
      log.error('sidepanel_behavior_error', 'Failed to set side panel behavior', {
        error: err instanceof Error ? err.message : String(err),
      });
    });

  const tabStates = new Map<number, VideoStateSnapshot>();
  const tabCaptions = new Map<number, CaptionSegment[]>();
  const pendingStartTabs = new Set<number>();
  const keepAliveIntervalMs = options.keepAliveIntervalMs ?? 20_000;
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;

  const stopKeepAlive = (): void => {
    if (keepAliveTimer !== null) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  };

  const getOrCreateState = (tabId: number): VideoStateSnapshot => {
    const existing = tabStates.get(tabId);
    if (existing) return existing;
    const initial = createIdleSnapshot();
    tabStates.set(tabId, initial);
    return initial;
  };

  const broadcastState = (tabId: number, snapshot: VideoStateSnapshot): void => {
    void browser.runtime
      .sendMessage({
        type: 'STATE_BROADCAST',
        tabId,
        snapshot,
      })
      .catch(() => {});
  };

  const cancelIfUnused = (videoId: string | null): void => {
    if (!videoId) return;
    for (const state of tabStates.values()) {
      if (state.videoId === videoId) return;
    }
    scheduler.cancelVideo(videoId);
  };

  const scheduler = createVerificationScheduler({
    callLlm: options.callLlm ?? ((req) => callActiveProvider(req)),
    retrieveEvidence:
      options.retrieveEvidence ??
      ((claims) => retrieveEvidenceForClaims(claims, { cacheStore: options.cacheStore })),
    getCachedVideo: (videoId) => getCachedVideo(videoId, options.cacheStore),
    saveBlockVerdicts: (videoId, blockIndex, verdicts) =>
      saveVideoBlockVerdicts(videoId, blockIndex, verdicts, Date.now(), options.cacheStore),
    onActiveJobsChange(activeCount) {
      if (activeCount > 0 && keepAliveTimer === null) {
        // Keep the MV3 service worker alive while waiting on slow free-tier LLM fetches.
        keepAliveTimer = setInterval(() => {
          if (!scheduler.hasActiveJobs()) {
            stopKeepAlive();
            return;
          }
          void browser.runtime.getPlatformInfo?.().catch?.(() => {});
        }, keepAliveIntervalMs);
      } else if (activeCount === 0) {
        stopKeepAlive();
      }
    },
    onUpdate(update) {
      log.info('scheduler_update', `Video ${update.videoId} -> ${update.status.state}`, {
        videoId: update.videoId,
        state: update.status.state,
        verdictCount: update.verdicts.length,
        ...(update.status.state === 'RATE_LIMITED'
          ? { provider: update.status.provider, detail: update.status.detail }
          : update.status.state === 'ERROR'
            ? { detail: update.status.detail }
            : {}),
      });
      for (const [tabId, current] of tabStates.entries()) {
        if (current.videoId !== update.videoId) continue;
        const next: VideoStateSnapshot = {
          ...current,
          status: update.status,
          verdicts: update.verdicts,
        };
        tabStates.set(tabId, next);
        broadcastState(tabId, next);
        void sendTabMessage(tabId, {
          type: 'VERDICTS_UPDATE',
          videoId: update.videoId,
          verdicts: update.verdicts,
        });
        void sendTabMessage(tabId, {
          type: 'STATUS_UPDATE',
          videoId: update.videoId,
          status: update.status,
        });
      }
    },
  });

  const resolveActiveTabId = async (explicitTabId?: number): Promise<number | undefined> => {
    if (explicitTabId !== undefined) return explicitTabId;
    const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
    return activeTab?.id;
  };

  const resyncMissingYouTubeTabs = async (): Promise<void> => {
    try {
      const watchTabs = await browser.tabs.query({ url: '*://www.youtube.com/watch*' });
      for (const tab of watchTabs) {
        if (tab.id !== undefined && !tabCaptions.has(tab.id)) {
          void sendTabMessage(tab.id, { type: 'REQUEST_VIDEO_SYNC' });
        }
      }
    } catch {
      // Ignore query failures in restricted test environments.
    }
  };

  const injectYouTubeScripts = async (tabId: number): Promise<boolean> => {
    const scriptingApi = browser.scripting;
    if (!scriptingApi?.executeScript) return false;
    try {
      log.info('inject_scripts', `Injecting content scripts into tab ${tabId}`, { tabId });
      await scriptingApi.executeScript({
        target: { tabId },
        files: ['/content-scripts/yt-bridge.js'],
        world: 'MAIN',
      });
      await scriptingApi.executeScript({
        target: { tabId },
        files: ['/content-scripts/content.js'],
      });
      return true;
    } catch (err) {
      log.warn('inject_scripts_error', `Failed to inject scripts into tab ${tabId}`, {
        tabId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  };

  const startTabVerification = (tabId: number): void => {
    const state = tabStates.get(tabId);
    const segments = tabCaptions.get(tabId);
    if (!state?.videoId || !segments?.length) return;
    void scheduler.startVideo({
      videoId: state.videoId,
      title: state.title,
      durationSec: state.durationSec,
      segments,
      currentTimeSec: state.currentTimeSec,
    });
  };

  browser.tabs.onRemoved.addListener((tabId) => {
    const prevVideoId = tabStates.get(tabId)?.videoId ?? null;
    tabStates.delete(tabId);
    tabCaptions.delete(tabId);
    pendingStartTabs.delete(tabId);
    cancelIfUnused(prevVideoId);
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isRuntimeMessage(message)) return false;

    if (message.type === 'GET_VIDEO_STATE') {
      void (async () => {
        const tabId = await resolveActiveTabId(message.tabId ?? sender.tab?.id);
        const snapshot = tabId !== undefined ? tabStates.get(tabId) : undefined;
        if (!snapshot && tabId !== undefined) {
          void sendTabMessage(tabId, { type: 'REQUEST_VIDEO_SYNC' });
        }
        sendResponse(snapshot ?? createIdleSnapshot());
      })();
      return true;
    }

    if (message.type === 'THEME_CHANGED') {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        const next: VideoStateSnapshot = { ...getOrCreateState(tabId), theme: message.theme };
        tabStates.set(tabId, next);
        broadcastState(tabId, next);
      }
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === 'VIDEO_CLEARED') {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        const current = getOrCreateState(tabId);
        const prevVideoId = current.videoId;
        tabCaptions.delete(tabId);
        pendingStartTabs.delete(tabId);
        const next = createIdleSnapshot(current.theme);
        tabStates.set(tabId, next);
        broadcastState(tabId, next);
        cancelIfUnused(prevVideoId);
      }
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === 'VIDEO_CHANGED') {
      const tabId = sender.tab?.id;
      if (tabId === undefined) {
        sendResponse({ ok: false });
        return true;
      }

      void (async () => {
        const current = getOrCreateState(tabId);
        const prevVideoId = current.videoId;
        const hasSegments = message.hasEnglishCaptions && Boolean(message.segments?.length);

        if (!hasSegments) {
          log.info('video_no_captions', `No English captions for ${message.videoId}`, {
            tabId,
            videoId: message.videoId,
          });
          tabCaptions.delete(tabId);
          pendingStartTabs.delete(tabId);
          const next: VideoStateSnapshot = {
            videoId: message.videoId,
            title: message.title,
            durationSec: message.durationSec,
            currentTimeSec: 0,
            theme: current.theme,
            status: { state: 'NO_CAPTIONS', message: NO_CAPTIONS_MESSAGE },
            verdicts: [],
          };
          tabStates.set(tabId, next);
          broadcastState(tabId, next);
          if (prevVideoId !== message.videoId) cancelIfUnused(prevVideoId);
          sendResponse({ ok: true });
          return;
        }

        const segments = message.segments ?? [];
        log.info('video_changed', `Loaded video ${message.videoId}`, {
          tabId,
          videoId: message.videoId,
          hasEnglishCaptions: true,
          segmentCount: segments.length,
        });
        tabCaptions.set(tabId, segments);
        const settings = await getProviderSettings();

        if (!hasConnectedProvider(settings)) {
          log.warn('auth_required', `No provider connected for ${message.videoId}`, {
            videoId: message.videoId,
          });
          pendingStartTabs.delete(tabId);
          const next: VideoStateSnapshot = {
            videoId: message.videoId,
            title: message.title,
            durationSec: message.durationSec,
            currentTimeSec: 0,
            theme: current.theme,
            status: { state: 'AUTH_REQUIRED' },
            verdicts: [],
          };
          tabStates.set(tabId, next);
          broadcastState(tabId, next);
          if (prevVideoId !== message.videoId) cancelIfUnused(prevVideoId);
          sendResponse({ ok: true });
          return;
        }

        const cached = await getCachedVideo(message.videoId, options.cacheStore).catch(() => null);
        const next: VideoStateSnapshot = {
          videoId: message.videoId,
          title: message.title,
          durationSec: message.durationSec,
          currentTimeSec: 0,
          theme: current.theme,
          status: cached
            ? {
                state: 'READY',
                checkedUpToSec: message.durationSec,
                totalDurationSec: message.durationSec,
              }
            : { state: 'IDLE' },
          verdicts: cached?.verdicts ?? [],
        };
        tabStates.set(tabId, next);
        broadcastState(tabId, next);
        if (prevVideoId !== message.videoId) cancelIfUnused(prevVideoId);

        if (cached) {
          pendingStartTabs.delete(tabId);
          if (next.verdicts.length > 0) {
            log.info('cache_hit', `Loaded cached verdicts for ${message.videoId}`, {
              videoId: message.videoId,
              verdictCount: cached.verdicts.length,
            });
            void sendTabMessage(tabId, {
              type: 'VERDICTS_UPDATE',
              videoId: message.videoId,
              verdicts: cached.verdicts,
            });
          }
        } else if (pendingStartTabs.delete(tabId)) {
          startTabVerification(tabId);
        }

        sendResponse({ ok: true });
      })();
      return true;
    }

    if (message.type === 'PLAYHEAD_UPDATE') {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        const current = getOrCreateState(tabId);
        if (current.videoId === message.videoId) {
          const next: VideoStateSnapshot = {
            ...current,
            currentTimeSec: message.currentTimeSec,
          };
          tabStates.set(tabId, next);
          broadcastState(tabId, next);
          if (message.isSeek) {
            scheduler.prioritizeTime(message.videoId, message.currentTimeSec);
          }
        }
      }
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === 'SEEK_VIDEO') {
      void (async () => {
        const tabId = await resolveActiveTabId(message.tabId);
        if (tabId === undefined) {
          sendResponse({ ok: false });
          return;
        }
        const ok = await sendTabMessage(tabId, {
          type: 'SEEK_COMMAND',
          videoId: message.videoId,
          timeSec: message.timeSec,
        });
        sendResponse({ ok });
      })();
      return true;
    }

    if (message.type === 'CONNECT_OPENROUTER') {
      log.info('openrouter_pkce_start', 'Starting OpenRouter OAuth PKCE flow');
      void (async () => {
        try {
          await connectOpenRouterPkce();
          log.info('openrouter_pkce_ok', 'Connected OpenRouter via OAuth PKCE');
          sendResponse({ ok: true });
        } catch (err) {
          const detail = err instanceof Error ? err.message : 'OpenRouter sign-in failed.';
          log.error('openrouter_pkce_error', detail);
          sendResponse({
            ok: false,
            error: detail,
          });
        }
      })();
      return true;
    }

    if (message.type === 'SETTINGS_UPDATED') {
      void (async () => {
        const settings = await getProviderSettings();
        const connected = hasConnectedProvider(settings);
        log.info('settings_updated', 'Provider settings updated', {
          connected,
          activeProvider: settings.activeProvider,
        });
        if (!connected) {
          pendingStartTabs.clear();
        }
        for (const [tabId, current] of tabStates.entries()) {
          if (current.videoId && tabCaptions.has(tabId)) {
            if (!connected && current.status.state !== 'NO_CAPTIONS') {
              scheduler.cancelVideo(current.videoId);
              const next: VideoStateSnapshot = {
                ...current,
                status: { state: 'AUTH_REQUIRED' },
              };
              tabStates.set(tabId, next);
              broadcastState(tabId, next);
            } else if (connected && current.status.state === 'AUTH_REQUIRED') {
              const cached = await getCachedVideo(current.videoId, options.cacheStore).catch(
                () => null,
              );
              const next: VideoStateSnapshot = {
                ...current,
                status: cached
                  ? {
                      state: 'READY',
                      checkedUpToSec: current.durationSec,
                      totalDurationSec: current.durationSec,
                    }
                  : { state: 'IDLE' },
                verdicts: cached?.verdicts ?? [],
              };
              tabStates.set(tabId, next);
              broadcastState(tabId, next);
              if (cached && cached.verdicts.length > 0) {
                void sendTabMessage(tabId, {
                  type: 'VERDICTS_UPDATE',
                  videoId: current.videoId,
                  verdicts: cached.verdicts,
                });
              }
            }
          }
        }
        if (connected && tabCaptions.size === 0) {
          await resyncMissingYouTubeTabs();
        }
        sendResponse({ ok: true });
      })();
      return true;
    }

    if (message.type === 'START_VERIFICATION') {
      void (async () => {
        const settings = await getProviderSettings();
        if (!hasConnectedProvider(settings)) {
          sendResponse({ ok: false, error: 'Connect an AI provider first.' });
          return;
        }

        let tabId = await resolveActiveTabId(message.tabId ?? sender.tab?.id);
        if (tabId === undefined) {
          sendResponse({ ok: false, error: 'No active tab found.' });
          return;
        }

        let tab = await browser.tabs.get(tabId).catch(() => undefined);
        if (!tab && (!tabStates.get(tabId)?.videoId || !tabCaptions.has(tabId))) {
          const [activeTab] = await browser.tabs
            .query({ active: true, currentWindow: true })
            .catch(() => []);
          if (activeTab?.id !== undefined) {
            tab = activeTab;
            tabId = activeTab.id;
          }
        }

        log.info('start_verification', `User requested verification for tab ${tabId}`, { tabId });
        const state = tabStates.get(tabId);
        const segments = tabCaptions.get(tabId);
        if (state?.status.state === 'NO_CAPTIONS') {
          sendResponse({ ok: false, error: NO_CAPTIONS_MESSAGE });
          return;
        }
        if (state?.videoId && segments?.length) {
          startTabVerification(tabId);
          sendResponse({ ok: true });
          return;
        }

        if (!isYouTubeWatchUrl(tab?.url)) {
          log.warn('start_verification_no_video', `No YouTube watch video in tab ${tabId}`, {
            tabId,
          });
          sendResponse({
            ok: false,
            error: 'No YouTube video detected in this tab. Open a YouTube video and try again.',
          });
          return;
        }

        pendingStartTabs.add(tabId);
        const synced = await sendTabMessage(tabId, { type: 'REQUEST_VIDEO_SYNC' });
        if (!synced) {
          const injected = await injectYouTubeScripts(tabId);
          if (!injected) {
            pendingStartTabs.delete(tabId);
            sendResponse({
              ok: false,
              error: 'Could not connect to this YouTube tab. Refresh the page and try again.',
            });
            return;
          }
        }

        sendResponse({ ok: true });
      })();
      return true;
    }

    if (message.type === 'OPEN_SIDEPANEL') {
      const tabId = sender.tab?.id;
      log.info('open_sidepanel', 'Requested Side Panel open', {
        tabId,
        claimId: message.claimId,
      });
      if (tabId !== undefined) {
        const videoId = tabStates.get(tabId)?.videoId;
        if (message.claimId && videoId) {
          void browser.runtime
            .sendMessage({
              type: 'HIGHLIGHT_CLAIM',
              videoId,
              claimId: message.claimId,
            })
            .catch(() => {});
        }
        try {
          const sidePanelApi = browser.sidePanel as unknown as {
            open?: (opts: { tabId: number }) => Promise<void>;
          };
          void sidePanelApi?.open?.({ tabId })?.catch?.(() => {});
        } catch {
          // Opening the Side Panel requires a browser user gesture in some contexts.
        }
      }
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === 'RETRY_VIDEO') {
      log.info('retry_video', `Retrying verification for ${message.videoId}`, {
        videoId: message.videoId,
      });
      for (const [tabId, current] of tabStates.entries()) {
        if (current.videoId === message.videoId && tabCaptions.has(tabId)) {
          startTabVerification(tabId);
        }
      }
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === 'LOG_EVENT') {
      void appendLogEntry(message.entry).then(() => sendResponse({ ok: true }));
      return true;
    }

    if (message.type === 'GET_LOGS') {
      void getStoredLogs().then((entries) => sendResponse(entries));
      return true;
    }

    if (message.type === 'CLEAR_LOGS') {
      void clearStoredLogs().then(() => sendResponse({ ok: true }));
      return true;
    }

    return false;
  });
}

export default defineBackground(() => {
  setupBackground();
});
