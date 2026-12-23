import { isRuntimeMessage } from '@/lib/messaging';
import { createIdleSnapshot, type VideoStateSnapshot } from '@/lib/types';

export default defineBackground(() => {
  browser.sidePanel
    ?.setPanelBehavior?.({ openPanelOnActionClick: true })
    .catch((err: unknown) => {
      console.error('Failed to set side panel behavior:', err);
    });

  const tabStates = new Map<number, VideoStateSnapshot>();

  const getOrCreateState = (tabId: number): VideoStateSnapshot => {
    const existing = tabStates.get(tabId);
    if (existing) return existing;
    const initial = createIdleSnapshot();
    tabStates.set(tabId, initial);
    return initial;
  };

  browser.tabs.onRemoved.addListener((tabId) => {
    tabStates.delete(tabId);
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isRuntimeMessage(message)) return false;

    if (message.type === 'GET_VIDEO_STATE') {
      const tabId = message.tabId ?? sender.tab?.id;
      const snapshot = tabId !== undefined ? tabStates.get(tabId) : undefined;
      sendResponse(snapshot ?? createIdleSnapshot());
      return true;
    }

    if (message.type === 'THEME_CHANGED') {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        const current = getOrCreateState(tabId);
        tabStates.set(tabId, { ...current, theme: message.theme });
      }
      sendResponse({ ok: true });
      return true;
    }

    return false;
  });
});
