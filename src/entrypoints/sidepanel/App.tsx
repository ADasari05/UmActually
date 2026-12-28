import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ClaimCard from '@/components/ClaimCard';
import DevLogsView from '@/components/DevLogsView';
import OnboardingGate from '@/components/OnboardingGate';
import SettingsView from '@/components/SettingsView';
import VerificationProgress from '@/components/VerificationProgress';
import { createLogger, getStoredLogs, onLogsChanged } from '@/lib/debug/logger';
import { isRuntimeMessage, sendRuntimeMessage } from '@/lib/messaging';
import { runPuterChat } from '@/lib/providers/puter';
import { getProviderSettings, onSettingsChanged } from '@/lib/storage/settings';
import {
  createIdleSnapshot,
  type ProviderId,
  type VerdictType,
  type VideoStateSnapshot,
} from '@/lib/types';
import { formatTimestamp } from '@/lib/youtube/captions';
import { findActiveVerdictAtTime } from '@/lib/youtube/overlay';

type FilterId = 'all' | VerdictType;
type ActiveView = 'feed' | 'settings' | 'logs';

const FILTER_ORDER: readonly FilterId[] = ['all', 'false', 'misleading', 'true', 'unverified'];

const FILTER_LABELS: Record<FilterId, string> = {
  all: 'All',
  false: 'False',
  misleading: 'Misleading',
  true: 'True',
  unverified: 'Unverified',
};

const FILTER_ACTIVE_CLASSES: Record<FilterId, string> = {
  all: 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950',
  false:
    'border-red-700 bg-red-700 text-white dark:border-red-500 dark:bg-red-500 dark:text-zinc-950',
  misleading:
    'border-amber-700 bg-amber-700 text-white dark:border-amber-400 dark:bg-amber-400 dark:text-zinc-950',
  true: 'border-emerald-700 bg-emerald-700 text-white dark:border-emerald-400 dark:bg-emerald-400 dark:text-zinc-950',
  unverified:
    'border-zinc-700 bg-zinc-700 text-white dark:border-zinc-300 dark:bg-zinc-300 dark:text-zinc-950',
};

const PROVIDER_SHORT_LABELS: Record<ProviderId, string> = {
  openrouter: 'OpenRouter',
  gemini: 'Gemini',
  puter: 'Puter.js',
};

export default function App() {
  const [snapshot, setSnapshot] = useState<VideoStateSnapshot>(() => createIdleSnapshot());
  const [activeProvider, setActiveProvider] = useState<ProviderId | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [activeView, setActiveView] = useState<ActiveView>('feed');
  const [errorLogCount, setErrorLogCount] = useState(0);
  const [filter, setFilter] = useState<FilterId>('all');
  const [highlightedClaimId, setHighlightedClaimId] = useState<string | null>(null);
  const [autoScrollEnabled, setAutoScrollEnabled] = useState(true);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checkingTab, setCheckingTab] = useState(false);

  const activeTabIdRef = useRef<number | null>(null);
  const windowIdRef = useRef<number | null>(null);
  const videoIdRef = useRef<string | null>(snapshot.videoId);
  videoIdRef.current = snapshot.videoId;
  const feedRef = useRef<HTMLElement | null>(null);
  const lastScrolledIdRef = useRef<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', snapshot.theme === 'dark');
  }, [snapshot.theme]);

  useEffect(() => {
    const log = createLogger('sidepanel', { viaRuntime: true });
    const onError = (event: ErrorEvent): void => {
      log.error('window_error', event.message || 'Unhandled Side Panel error', {
        filename: event.filename,
        lineno: event.lineno,
      });
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
      log.error(
        'unhandled_rejection',
        event.reason instanceof Error ? event.reason.message : String(event.reason),
      );
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, []);

  useEffect(() => {
    let active = true;
    void getStoredLogs().then((entries) => {
      if (active) setErrorLogCount(entries.filter((e) => e.level === 'error').length);
    });
    const unsubscribe = onLogsChanged((entries) => {
      setErrorLogCount(entries.filter((e) => e.level === 'error').length);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let active = true;
    void getProviderSettings().then((s) => {
      if (active) {
        setActiveProvider(s.activeProvider);
        setSettingsLoaded(true);
      }
    });
    const unsubscribe = onSettingsChanged((s) => {
      setActiveProvider(s.activeProvider);
      setSettingsLoaded(true);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    setCheckError(null);
  }, [snapshot.videoId, snapshot.status.state]);

  useEffect(() => {
    let cancelled = false;

    const loadTabState = async (tabId: number): Promise<void> => {
      activeTabIdRef.current = tabId;
      try {
        const next = await sendRuntimeMessage({ type: 'GET_VIDEO_STATE', tabId });
        if (!cancelled && activeTabIdRef.current === tabId) {
          setSnapshot(next);
          setFilter('all');
          setHighlightedClaimId(null);
          setAutoScrollEnabled(true);
          setCheckError(null);
        }
      } catch {
        // Ignore transient background wake errors during panel mount.
      }
    };

    const init = async (): Promise<void> => {
      const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!cancelled && activeTab?.id !== undefined) {
        if (typeof activeTab.windowId === 'number') {
          windowIdRef.current = activeTab.windowId;
        }
        await loadTabState(activeTab.id);
      }
    };

    const onRuntimeMessage = (
      message: unknown,
      _sender: unknown,
      sendResponse: (response: unknown) => void,
    ): boolean => {
      if (!isRuntimeMessage(message)) return false;
      if (message.type === 'STATE_BROADCAST' && message.tabId === activeTabIdRef.current) {
        setSnapshot(message.snapshot);
        return false;
      }
      if (message.type === 'HIGHLIGHT_CLAIM') {
        setActiveView('feed');
        setFilter('all');
        setHighlightedClaimId(message.claimId);
        setAutoScrollEnabled(true);
        return false;
      }
      if (message.type === 'PUTER_CHAT_REQUEST') {
        void runPuterChat({
          model: message.model,
          systemPrompt: message.systemPrompt,
          userPrompt: message.userPrompt,
        }).then((result) => sendResponse(result));
        return true;
      }
      return false;
    };

    const onTabActivated = (activeInfo: { tabId: number; windowId?: number }): void => {
      if (
        windowIdRef.current !== null &&
        typeof activeInfo.windowId === 'number' &&
        activeInfo.windowId !== windowIdRef.current
      ) {
        return;
      }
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

  const counts = useMemo(() => {
    const tally: Record<FilterId, number> = {
      all: snapshot.verdicts.length,
      false: 0,
      misleading: 0,
      true: 0,
      unverified: 0,
    };
    for (const verdict of snapshot.verdicts) {
      tally[verdict.verdict] += 1;
    }
    return tally;
  }, [snapshot.verdicts]);

  const filteredVerdicts = useMemo(() => {
    if (filter === 'all') return snapshot.verdicts;
    return snapshot.verdicts.filter((v) => v.verdict === filter);
  }, [snapshot.verdicts, filter]);

  const activePlaybackVerdict = useMemo(
    () => findActiveVerdictAtTime(snapshot.verdicts, snapshot.currentTimeSec),
    [snapshot.verdicts, snapshot.currentTimeSec],
  );

  const activeClaimId = highlightedClaimId ?? activePlaybackVerdict?.id ?? null;

  useEffect(() => {
    if (!autoScrollEnabled || !activeClaimId || activeView !== 'feed') return;
    if (lastScrolledIdRef.current === activeClaimId) return;
    const container = feedRef.current;
    if (!container) return;
    const el = Array.from(container.querySelectorAll('[data-claim-id]')).find(
      (node) => node.getAttribute('data-claim-id') === activeClaimId,
    );
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      lastScrolledIdRef.current = activeClaimId;
    }
  }, [activeClaimId, autoScrollEnabled, activeView]);

  const handleSeek = useCallback((timeSec: number): void => {
    const videoId = videoIdRef.current;
    if (!videoId) return;
    void sendRuntimeMessage({
      type: 'SEEK_VIDEO',
      videoId,
      timeSec,
      tabId: activeTabIdRef.current ?? undefined,
    }).catch(() => {});
  }, []);

  const handleRetry = (): void => {
    if (!snapshot.videoId) return;
    void sendRuntimeMessage({ type: 'RETRY_VIDEO', videoId: snapshot.videoId }).catch(() => {});
  };

  const handleStartCheck = async (): Promise<void> => {
    setCheckError(null);
    setCheckingTab(true);
    try {
      let targetTabId = activeTabIdRef.current ?? undefined;
      try {
        const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
        if (activeTab?.id !== undefined) {
          targetTabId = activeTab.id;
          if (typeof activeTab.windowId === 'number') {
            windowIdRef.current = activeTab.windowId;
          }
          if (activeTab.id !== activeTabIdRef.current) {
            activeTabIdRef.current = activeTab.id;
            const synced = await sendRuntimeMessage({
              type: 'GET_VIDEO_STATE',
              tabId: activeTab.id,
            });
            setSnapshot(synced);
          }
        }
      } catch {
        // Fall back to cached activeTabIdRef if querying current tab fails.
      }

      const res = await sendRuntimeMessage({
        type: 'START_VERIFICATION',
        tabId: targetTabId,
      });
      if (!res?.ok) {
        setCheckError(res?.error || 'Could not start verification.');
      }
    } catch {
      setCheckError('Could not start verification. Try again.');
    } finally {
      setCheckingTab(false);
    }
  };

  const renderProgressText = (): string | null => {
    if (snapshot.status.state === 'PROCESSING') {
      return `Checking… ${
        snapshot.status.checkedUpToSec > 0
          ? `Checked 0:00–${formatTimestamp(snapshot.status.checkedUpToSec)}`
          : 'Analyzing transcript'
      }`;
    }
    if (snapshot.status.state === 'READY' && snapshot.status.checkedUpToSec > 0) {
      return `Checked 0:00–${formatTimestamp(snapshot.status.checkedUpToSec)}`;
    }
    return null;
  };

  useEffect(() => {
    if (activeView === 'feed') return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setActiveView('feed');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeView]);

  const renderFeed = () => {
    if (snapshot.verdicts.length === 0) {
      if (snapshot.status.state === 'PROCESSING') {
        return (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-ua-border bg-ua-card p-4 text-sm text-zinc-700 dark:text-zinc-300"
          >
            Analyzing claims in this section and checking official sources…
          </div>
        );
      }
      if (snapshot.status.state === 'READY') {
        return (
          <div className="rounded-xl border border-ua-border bg-ua-card p-4 text-sm text-zinc-700 dark:text-zinc-300">
            No verifiable factual claims found in this video.
          </div>
        );
      }
      return (
        <div className="rounded-xl border border-ua-border bg-ua-card p-4 text-sm text-zinc-700 dark:text-zinc-300">
          <p>Click below to fact-check this video. Cached videos load automatically.</p>
          <button
            type="button"
            disabled={checkingTab}
            onClick={() => void handleStartCheck()}
            className="mt-2.5 rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
          >
            {checkingTab ? 'Checking…' : 'Check this video'}
          </button>
          {checkError && (
            <div
              role="alert"
              className="mt-2.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-xs text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
            >
              {checkError}
            </div>
          )}
        </div>
      );
    }

    if (filteredVerdicts.length === 0) {
      return (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-ua-border bg-ua-card p-4 text-xs text-zinc-600 dark:text-zinc-400"
        >
          No {FILTER_LABELS[filter].toLowerCase()} claims in this video yet.
        </div>
      );
    }

    return (
      <div className="space-y-2.5">
        {!autoScrollEnabled && (
          <button
            type="button"
            onClick={() => setAutoScrollEnabled(true)}
            className="inline-flex min-h-8 w-full items-center justify-center rounded-lg border border-ua-border bg-ua-card px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Resume playback sync
          </button>
        )}
        {filteredVerdicts.map((verdict) => (
          <ClaimCard
            key={verdict.id}
            verdict={verdict}
            isActive={verdict.id === activeClaimId}
            onSeek={handleSeek}
          />
        ))}
      </div>
    );
  };

  const renderBody = () => {
    if (activeView === 'settings') {
      return <SettingsView onClose={() => setActiveView('feed')} />;
    }

    if (activeView === 'logs') {
      return (
        <DevLogsView
          videoId={snapshot.videoId}
          activeProvider={activeProvider}
          onClose={() => setActiveView('feed')}
        />
      );
    }

    if (settingsLoaded && !activeProvider) {
      return <OnboardingGate onConnected={() => setActiveView('feed')} />;
    }

    switch (snapshot.status.state) {
      case 'NO_CAPTIONS':
        return (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <h2 className="mb-1 text-sm font-semibold">No English captions found</h2>
            <p className="text-xs leading-relaxed">{snapshot.status.message}</p>
          </div>
        );

      case 'AUTH_REQUIRED':
        return <OnboardingGate onConnected={() => setActiveView('feed')} />;

      case 'RATE_LIMITED':
        return (
          <div className="space-y-3">
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 break-words dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <p className="font-semibold">
                {PROVIDER_SHORT_LABELS[snapshot.status.provider]} hit its rate limit
              </p>
              <p className="mt-1 opacity-90">{snapshot.status.detail}</p>
              <div className="mt-2.5 flex gap-2">
                <button
                  type="button"
                  onClick={() => setActiveView('settings')}
                  className="inline-flex min-h-8 items-center rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
                >
                  Switch Provider
                </button>
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex min-h-8 items-center rounded-md border border-amber-400 bg-white px-2.5 py-1 text-xs font-medium text-amber-950 hover:bg-amber-100 dark:border-amber-700 dark:bg-zinc-900 dark:text-amber-200"
                >
                  Retry
                </button>
              </div>
            </div>
            {snapshot.verdicts.length > 0 && renderFeed()}
          </div>
        );

      case 'ERROR':
        return (
          <div className="space-y-3">
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-900 break-words dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
            >
              <p className="font-semibold">Could not finish checking this video</p>
              <p className="mt-1 opacity-90">{snapshot.status.detail}</p>
              <button
                type="button"
                onClick={handleRetry}
                className="mt-2.5 inline-flex min-h-8 items-center rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
              >
                Retry
              </button>
            </div>
            {snapshot.verdicts.length > 0 && renderFeed()}
          </div>
        );

      case 'PROCESSING':
      case 'READY':
      case 'IDLE':
        if (!snapshot.videoId) {
          return (
            <div className="rounded-xl border border-ua-border bg-ua-card p-4 text-sm text-zinc-700 dark:text-zinc-300">
              <p>Open a YouTube video with English captions, then click below to fact-check it.</p>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={checkingTab}
                  onClick={() => void handleStartCheck()}
                  className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
                >
                  {checkingTab ? 'Checking…' : 'Check this video'}
                </button>
                <a
                  href="https://www.youtube.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Open YouTube
                </a>
              </div>
              {checkError && (
                <div
                  role="alert"
                  className="mt-2.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-xs text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                >
                  {checkError}
                </div>
              )}
            </div>
          );
        }
        return renderFeed();
    }
  };

  const progressText =
    activeView !== 'feed' ||
    snapshot.status.state === 'PROCESSING' ||
    snapshot.status.state === 'READY'
      ? null
      : renderProgressText();
  const showFilters = activeView === 'feed' && snapshot.verdicts.length > 0;

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-ua-page text-zinc-900 dark:text-zinc-100">
      <header className="shrink-0 border-b border-ua-border bg-ua-page px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="text-base font-semibold tracking-tight">UmActually</h1>
            {activeProvider && (
              <span className="truncate rounded-full bg-ua-card px-2 py-0.5 text-xs font-medium text-zinc-700 border border-ua-border dark:text-zinc-300">
                {PROVIDER_SHORT_LABELS[activeProvider]}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveView((prev) => (prev === 'logs' ? 'feed' : 'logs'))}
              className="inline-flex min-h-8 items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Logs
              {errorLogCount > 0 && (
                <span
                  aria-label={`${errorLogCount} error logs`}
                  className="rounded-full bg-red-600 px-1.5 text-[10px] font-semibold leading-4 text-white"
                >
                  {errorLogCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveView((prev) => (prev === 'settings' ? 'feed' : 'settings'))}
              className="inline-flex min-h-8 items-center rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {activeView === 'settings' ? 'Done' : 'Settings'}
            </button>
          </div>
        </div>

        {snapshot.videoId ? (
          <div className="mt-2">
            <p
              title={snapshot.title || snapshot.videoId}
              className="line-clamp-2 text-sm font-medium leading-snug text-zinc-900 dark:text-zinc-100"
            >
              {snapshot.title || snapshot.videoId}
            </p>
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-400">
              <span className="tabular-nums">
                {formatTimestamp(snapshot.currentTimeSec)}
                {snapshot.durationSec > 0 ? ` / ${formatTimestamp(snapshot.durationSec)}` : ''}
              </span>
              {progressText && <span className="truncate">{progressText}</span>}
            </div>
            {activeView === 'feed' && (
              <VerificationProgress
                status={snapshot.status}
                verdictCount={snapshot.verdicts.length}
              />
            )}
          </div>
        ) : (
          <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
            Playback-synced YouTube fact-checking
          </p>
        )}

        {showFilters && (
          <nav aria-label="Filter claims by verdict" className="mt-2.5 flex flex-wrap gap-1.5">
            {FILTER_ORDER.map((id) => {
              const isSelected = filter === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setFilter(id)}
                  className={`inline-flex min-h-7 items-center rounded-full border px-2.5 py-0.5 text-xs font-medium transition motion-reduce:transition-none ${
                    isSelected
                      ? FILTER_ACTIVE_CLASSES[id]
                      : 'border-zinc-300 bg-transparent text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  }`}
                >
                  {FILTER_LABELS[id]} ({counts[id]})
                </button>
              );
            })}
          </nav>
        )}
      </header>

      <main
        ref={feedRef}
        onWheel={() => {
          if (snapshot.verdicts.length > 0 && autoScrollEnabled) {
            setAutoScrollEnabled(false);
          }
        }}
        className="flex-1 overflow-y-auto overscroll-contain p-4"
      >
        {renderBody()}
      </main>
    </div>
  );
}
