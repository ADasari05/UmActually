import { useEffect, useRef, useState } from 'react';
import { isRuntimeMessage, sendRuntimeMessage } from '@/lib/messaging';
import { createIdleSnapshot, type VideoStateSnapshot } from '@/lib/types';
import { formatTimestamp } from '@/lib/youtube/captions';

export default function App() {
  const [snapshot, setSnapshot] = useState<VideoStateSnapshot>(() => createIdleSnapshot());
  const activeTabIdRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', snapshot.theme === 'dark');
  }, [snapshot.theme]);

  useEffect(() => {
    let cancelled = false;

    const loadTabState = async (tabId: number): Promise<void> => {
      activeTabIdRef.current = tabId;
      try {
        const next = await sendRuntimeMessage({ type: 'GET_VIDEO_STATE', tabId });
        if (!cancelled && activeTabIdRef.current === tabId) {
          setSnapshot(next);
        }
      } catch {
        // Ignore transient background wake errors during panel mount.
      }
    };

    const init = async (): Promise<void> => {
      const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!cancelled && activeTab?.id !== undefined) {
        await loadTabState(activeTab.id);
      }
    };

    const onRuntimeMessage = (message: unknown): boolean => {
      if (!isRuntimeMessage(message)) return false;
      if (message.type === 'STATE_BROADCAST' && message.tabId === activeTabIdRef.current) {
        setSnapshot(message.snapshot);
      }
      return false;
    };

    const onTabActivated = (activeInfo: { tabId: number }): void => {
      void loadTabState(activeInfo.tabId);
    };

    void init();
    browser.runtime.onMessage.addListener(onRuntimeMessage);
    browser.tabs.onActivated.addListener(onTabActivated);

    return () => {
      cancelled = true;
      browser.runtime.onMessage.removeListener(onRuntimeMessage);
      browser.tabs.onActivated.removeListener(onTabActivated);
    };
  }, []);

  const renderBody = () => {
    if (snapshot.status.state === 'NO_CAPTIONS') {
      return (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          {snapshot.status.message}
        </div>
      );
    }

    if (snapshot.status.state === 'AUTH_REQUIRED') {
      return (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
          <p className="font-medium text-zinc-900 dark:text-zinc-100">
            English captions detected.
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Connect an AI provider (coming in Phase 3) to start fact-checking.
          </p>
        </div>
      );
    }

    if (snapshot.status.state === 'READY') {
      return (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
          {snapshot.verdicts.length === 0
            ? 'No cached claims found for this video.'
            : `${snapshot.verdicts.length} cached verdict${snapshot.verdicts.length === 1 ? '' : 's'} loaded.`}
        </div>
      );
    }

    if (snapshot.videoId) {
      return (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
          Captions loaded and ready for verification pipeline.
        </div>
      );
    }

    return (
      <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
        Open a YouTube video with English captions to begin.
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-white p-4 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header className="mb-4 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-lg font-semibold tracking-tight">UmActually</h1>
          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium capitalize text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
            {snapshot.theme}
          </span>
        </div>
        {snapshot.videoId ? (
          <div className="mt-2">
            <p className="truncate text-sm font-medium text-zinc-800 dark:text-zinc-200">
              {snapshot.title || snapshot.videoId}
            </p>
            <p className="mt-0.5 font-mono text-xs text-zinc-500 dark:text-zinc-400">
              {formatTimestamp(snapshot.currentTimeSec)}
              {snapshot.durationSec > 0 ? ` / ${formatTimestamp(snapshot.durationSec)}` : ''}
            </p>
          </div>
        ) : (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Playback-synced YouTube fact-checking
          </p>
        )}
      </header>
      <main>{renderBody()}</main>
    </div>
  );
}
