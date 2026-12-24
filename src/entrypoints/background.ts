import type { UseStore } from 'idb-keyval';
import { isRuntimeMessage, sendTabMessage } from '@/lib/messaging';
import { connectOpenRouterPkce } from '@/lib/providers/openrouter';
import { getCachedVideo } from '@/lib/storage/cache';
import { getProviderSettings, hasConnectedProvider } from '@/lib/storage/settings';
import {
  createIdleSnapshot,
  type CaptionSegment,
  type VideoStateSnapshot,
  type VideoStatus,
} from '@/lib/types';
import { NO_CAPTIONS_MESSAGE } from '@/lib/youtube/captions';

export function setupBackground(options?: { cacheStore?: UseStore }): void {
  browser.sidePanel
    ?.setPanelBehavior?.({ openPanelOnActionClick: true })
    .catch((err: unknown) => {
      console.error('Failed to set side panel behavior:', err);
    });

  const tabStates = new Map<number, VideoStateSnapshot>();
  const tabCaptions = new Map<number, CaptionSegment[]>();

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

  const resolveActiveTabId = async (explicitTabId?: number): Promise<number | undefined> => {
    if (explicitTabId !== undefined) return explicitTabId;
    const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
    return activeTab?.id;
  };

  browser.tabs.onRemoved.addListener((tabId) => {
    tabStates.delete(tabId);
    tabCaptions.delete(tabId);
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isRuntimeMessage(message)) return false;

    if (message.type === 'GET_VIDEO_STATE') {
      void (async () => {
        const tabId = await resolveActiveTabId(message.tabId ?? sender.tab?.id);
        const snapshot = tabId !== undefined ? tabStates.get(tabId) : undefined;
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
        tabCaptions.delete(tabId);
        const next = createIdleSnapshot(current.theme);
        tabStates.set(tabId, next);
        broadcastState(tabId, next);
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
        const hasSegments = message.hasEnglishCaptions && Boolean(message.segments?.length);

        if (!hasSegments) {
          tabCaptions.delete(tabId);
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
          sendResponse({ ok: true });
          return;
        }

        tabCaptions.set(tabId, message.segments ?? []);
        const settings = await getProviderSettings();
        let status: VideoStatus = { state: 'IDLE' };
        let verdicts = [] as VideoStateSnapshot['verdicts'];

        if (!hasConnectedProvider(settings)) {
          status = { state: 'AUTH_REQUIRED' };
        } else {
          const cached = await getCachedVideo(message.videoId, options?.cacheStore).catch(() => null);
          if (cached) {
            verdicts = cached.verdicts;
            status = {
              state: 'READY',
              checkedUpToSec: message.durationSec,
              totalDurationSec: message.durationSec,
            };
          }
        }

        const next: VideoStateSnapshot = {
          videoId: message.videoId,
          title: message.title,
          durationSec: message.durationSec,
          currentTimeSec: 0,
          theme: current.theme,
          status,
          verdicts,
        };
        tabStates.set(tabId, next);
        broadcastState(tabId, next);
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
      void (async () => {
        try {
          await connectOpenRouterPkce();
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : 'OpenRouter sign-in failed.',
          });
        }
      })();
      return true;
    }

    if (message.type === 'SETTINGS_UPDATED') {
      void (async () => {
        const settings = await getProviderSettings();
        const connected = hasConnectedProvider(settings);
        for (const [tabId, current] of tabStates.entries()) {
          if (current.videoId && tabCaptions.has(tabId)) {
            if (!connected && current.status.state !== 'NO_CAPTIONS') {
              const next: VideoStateSnapshot = {
                ...current,
                status: { state: 'AUTH_REQUIRED' },
              };
              tabStates.set(tabId, next);
              broadcastState(tabId, next);
            } else if (connected && current.status.state === 'AUTH_REQUIRED') {
              const cached = await getCachedVideo(current.videoId, options?.cacheStore).catch(
                () => null,
              );
              const next: VideoStateSnapshot = {
                ...current,
                verdicts: cached?.verdicts ?? [],
                status: cached
                  ? {
                      state: 'READY',
                      checkedUpToSec: current.durationSec,
                      totalDurationSec: current.durationSec,
                    }
                  : { state: 'IDLE' },
              };
              tabStates.set(tabId, next);
              broadcastState(tabId, next);
            }
          }
        }
        sendResponse({ ok: true });
      })();
      return true;
    }

    return false;
  });
}

export default defineBackground(() => {
  setupBackground();
});
