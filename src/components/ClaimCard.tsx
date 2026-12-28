import { memo } from 'react';
import type { FactCheckVerdict, VerdictType } from '@/lib/types';
import { formatTimestamp } from '@/lib/youtube/captions';

export interface ClaimCardProps {
  verdict: FactCheckVerdict;
  isActive?: boolean;
  onSeek: (startSec: number) => void;
}

export const VERDICT_META: Record<
  VerdictType,
  { label: string; badgeClass: string; activeRingClass: string }
> = {
  true: {
    label: 'True',
    badgeClass:
      'bg-emerald-100 text-emerald-900 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800/70',
    activeRingClass: 'border-emerald-500 ring-1 ring-emerald-500/40',
  },
  false: {
    label: 'False',
    badgeClass:
      'bg-red-100 text-red-900 border-red-200 dark:bg-red-950/60 dark:text-red-200 dark:border-red-800/70',
    activeRingClass: 'border-red-500 ring-1 ring-red-500/40',
  },
  misleading: {
    label: 'Misleading',
    badgeClass:
      'bg-amber-100 text-amber-900 border-amber-200 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800/70',
    activeRingClass: 'border-amber-500 ring-1 ring-amber-500/40',
  },
  unverified: {
    label: 'Unverified',
    badgeClass:
      'bg-zinc-200 text-zinc-800 border-zinc-300 dark:bg-zinc-800 dark:text-zinc-200 dark:border-zinc-700',
    activeRingClass: 'border-zinc-400 ring-1 ring-zinc-400/40',
  },
};

function VerdictIcon({ verdict }: { verdict: VerdictType }) {
  if (verdict === 'true') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="h-3 w-3 shrink-0">
        <path
          d="M3.25 8.5L6.5 11.75L12.75 4.75"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (verdict === 'false') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="h-3 w-3 shrink-0">
        <path
          d="M4 4L12 12M12 4L4 12"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (verdict === 'misleading') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="h-3 w-3 shrink-0">
        <path
          d="M8 2.75L13.75 13H2.25L8 2.75Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path d="M8 6.5V9.25M8 11.2V11.3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="h-3 w-3 shrink-0">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.6" />
      <path d="M6.4 6.4A1.75 1.75 0 1 1 8.6 8.6c-.4.2-.6.5-.6.9M8 11.4v.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function ClaimCard({ verdict, isActive = false, onSeek }: ClaimCardProps) {
  const meta = VERDICT_META[verdict.verdict];
  const googleSearchUrl = `https://www.google.com/search?q=${encodeURIComponent(verdict.claimText)}`;

  return (
    <article
      data-claim-id={verdict.id}
      data-active={isActive ? 'true' : 'false'}
      className={`rounded-xl border bg-ua-card p-3.5 transition motion-reduce:transition-none ${
        isActive ? meta.activeRingClass : 'border-ua-border'
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${meta.badgeClass}`}
        >
          <VerdictIcon verdict={verdict.verdict} />
          {meta.label}
        </span>
        <button
          type="button"
          onClick={() => onSeek(verdict.startSec)}
          aria-label={`Jump to ${formatTimestamp(verdict.startSec)}`}
          className="inline-flex min-h-7 items-center rounded-md bg-zinc-200/80 px-2.5 py-0.5 text-xs font-medium tabular-nums text-zinc-800 hover:bg-zinc-300 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
        >
          {formatTimestamp(verdict.startSec)}
        </button>
      </div>

      <blockquote className="text-sm font-medium leading-snug text-zinc-900 break-words dark:text-zinc-100">
        “{verdict.claimText}”
      </blockquote>

      <p className="mt-1.5 text-xs leading-relaxed text-zinc-700 break-words dark:text-zinc-300">
        {verdict.explanation}
      </p>

      {(verdict.sources.length > 0 || verdict.verdict === 'unverified') && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-zinc-200/80 pt-2 dark:border-zinc-700/70">
          {verdict.sources.map((source) => (
            <a
              key={source.url}
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
              title={source.title}
              className="text-xs font-medium text-blue-700 underline decoration-blue-700/40 underline-offset-2 hover:text-blue-900 dark:text-blue-400 dark:decoration-blue-400/40 dark:hover:text-blue-300"
            >
              {source.publisher}
            </a>
          ))}
          {verdict.verdict === 'unverified' && (
            <a
              href={googleSearchUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-medium text-zinc-700 underline underline-offset-2 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white"
            >
              Search Google
            </a>
          )}
        </div>
      )}
    </article>
  );
}

export default memo(ClaimCard);
