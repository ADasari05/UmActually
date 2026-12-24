import { useEffect, useMemo, useState } from 'react';
import {
  clearStoredLogs,
  formatLogsForExport,
  getStoredLogs,
  onLogsChanged,
  type LogEntry,
  type LogLevel,
} from '@/lib/debug/logger';
import type { ProviderId } from '@/lib/types';

export interface DevLogsViewProps {
  videoId: string | null;
  activeProvider: ProviderId | null;
  onClose: () => void;
}

type LogFilter = 'all' | LogLevel;

const FILTER_ORDER: readonly LogFilter[] = ['all', 'error', 'warn', 'info', 'debug'];

const FILTER_LABELS: Record<LogFilter, string> = {
  all: 'All',
  error: 'Errors',
  warn: 'Warnings',
  info: 'Info',
  debug: 'Debug',
};

const LEVEL_BADGES: Record<LogLevel, string> = {
  error:
    'bg-red-100 text-red-900 border-red-200 dark:bg-red-950/60 dark:text-red-200 dark:border-red-800/70',
  warn:
    'bg-amber-100 text-amber-900 border-amber-200 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800/70',
  info:
    'bg-blue-100 text-blue-900 border-blue-200 dark:bg-blue-950/60 dark:text-blue-200 dark:border-blue-800/70',
  debug:
    'bg-zinc-200 text-zinc-800 border-zinc-300 dark:bg-zinc-800 dark:text-zinc-200 dark:border-zinc-700',
};

function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export default function DevLogsView({ videoId, activeProvider, onClose }: DevLogsViewProps) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [filter, setFilter] = useState<LogFilter>('all');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    void getStoredLogs().then((loaded) => {
      if (active) setEntries(loaded);
    });
    const unsubscribe = onLogsChanged((updated) => {
      setEntries(updated);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const counts = useMemo(() => {
    const tally: Record<LogFilter, number> = {
      all: entries.length,
      error: 0,
      warn: 0,
      info: 0,
      debug: 0,
    };
    for (const entry of entries) {
      tally[entry.level] += 1;
    }
    return tally;
  }, [entries]);

  const visible = useMemo(() => {
    const list = filter === 'all' ? entries : entries.filter((e) => e.level === filter);
    return [...list].reverse();
  }, [entries, filter]);

  const handleCopy = async (): Promise<void> => {
    const text = formatLogsForExport(
      filter === 'all' ? entries : entries.filter((e) => e.level === filter),
      { version: '0.1.0', videoId, activeProvider },
    );
    await navigator.clipboard?.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = (): void => {
    const text = formatLogsForExport(entries, {
      version: '0.1.0',
      videoId,
      activeProvider,
    });
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'umactually-logs.txt';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleClear = async (): Promise<void> => {
    await clearStoredLogs();
    setEntries([]);
  };

  return (
    <section aria-labelledby="dev-logs-title" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2
          id="dev-logs-title"
          className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
        >
          Dev Logs
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Back
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
        >
          {copied ? 'Copied!' : 'Copy'}
        </button>
        <button
          type="button"
          onClick={handleDownload}
          className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-[#212121] dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Download
        </button>
        <button
          type="button"
          onClick={() => void handleClear()}
          className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-zinc-700 dark:bg-[#212121] dark:text-red-400 dark:hover:bg-red-950/30"
        >
          Clear
        </button>
      </div>

      <nav aria-label="Filter logs by level" className="flex flex-wrap gap-1.5">
        {FILTER_ORDER.map((id) => {
          const isSelected = filter === id;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => setFilter(id)}
              className={`rounded-full border px-2 py-0.5 text-xs font-medium transition ${
                isSelected
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                  : 'border-zinc-300 bg-transparent text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
              }`}
            >
              {FILTER_LABELS[id]} ({counts[id]})
            </button>
          );
        })}
      </nav>

      {visible.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-[#212121] dark:text-zinc-400">
          No logs recorded for this filter yet.
        </div>
      ) : (
        <ul className="space-y-2">
          {visible.map((entry) => (
            <li
              key={entry.id}
              className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5 text-xs dark:border-zinc-800 dark:bg-[#212121]"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${LEVEL_BADGES[entry.level]}`}
                >
                  {entry.level}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-600 dark:text-zinc-400">
                  {formatClock(entry.ts)}
                </span>
                <span className="rounded bg-zinc-200 px-1.5 py-0.5 text-[11px] font-medium text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                  {entry.source}
                </span>
                <span className="font-mono text-[11px] font-semibold text-zinc-900 break-all dark:text-zinc-100">
                  {entry.event}
                </span>
              </div>
              <p className="mt-1 leading-snug text-zinc-800 break-words dark:text-zinc-200">
                {entry.message}
              </p>
              {entry.data && (
                <pre className="mt-1.5 overflow-x-auto rounded bg-zinc-100 p-1.5 font-mono text-[10px] text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                  {JSON.stringify(entry.data)}
                </pre>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
