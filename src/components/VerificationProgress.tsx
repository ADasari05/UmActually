import type { VideoStatus } from '@/lib/types';

export interface VerificationProgressProps {
  status: VideoStatus;
  verdictCount: number;
}

export default function VerificationProgress({
  status,
  verdictCount,
}: VerificationProgressProps) {
  if (status.state === 'RATE_LIMITED' && verdictCount > 0) {
    return (
      <div className="mt-2.5 space-y-1">
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="font-medium tabular-nums text-amber-800 dark:text-amber-300">
            {verdictCount} checked · Paused at rate limit
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Fact-check progress"
          aria-valuetext={`${verdictCount} claims checked before hitting rate limit`}
          className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
        >
          <div className="h-full w-full rounded-full bg-amber-600 dark:bg-amber-500" />
        </div>
      </div>
    );
  }

  if (status.state !== 'PROCESSING' && status.state !== 'READY') {
    return null;
  }

  const checked = Math.max(0, status.checkedClaims ?? verdictCount);
  const extracted = Math.max(checked, status.extractedClaims ?? verdictCount);

  if (status.state === 'READY' && extracted === 0) {
    return null;
  }

  const isScanningOnly = status.state === 'PROCESSING' && extracted === 0;
  const pct =
    extracted > 0
      ? status.state === 'READY'
        ? 100
        : Math.min(100, Math.round((checked / extracted) * 100))
      : 0;
  const completedBlocks = status.completedBlocks ?? 0;
  const totalBlocks = status.totalBlocks ?? 0;
  const currentSection = totalBlocks > 0 ? Math.min(completedBlocks + 1, totalBlocks) : 0;

  const valueText = isScanningOnly
    ? 'Scanning transcript for factual claims'
    : `${checked} of ${extracted} extracted claims checked (${pct}%)`;

  const fillClass =
    status.state === 'READY'
      ? 'bg-emerald-600 dark:bg-emerald-500'
      : 'bg-blue-700 dark:bg-blue-500';

  return (
    <div className="mt-2.5 space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium tabular-nums text-zinc-700 dark:text-zinc-300">
          {isScanningOnly
            ? 'Scanning transcript… · 0 extracted'
            : `${checked} checked · ${extracted} extracted`}
        </span>
        <span className="shrink-0 tabular-nums text-zinc-600 dark:text-zinc-400">
          {isScanningOnly
            ? currentSection > 0
              ? `Section ${currentSection}/${totalBlocks}`
              : '0%'
            : `${pct}%`}
        </span>
      </div>

      <div
        role="progressbar"
        aria-label="Fact-check progress"
        aria-valuemin={0}
        aria-valuemax={100}
        {...(isScanningOnly ? {} : { 'aria-valuenow': pct })}
        aria-valuetext={valueText}
        className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
      >
        {isScanningOnly ? (
          <div className="h-full w-1/3 animate-pulse rounded-full bg-blue-700 motion-reduce:animate-none dark:bg-blue-500" />
        ) : (
          <div
            className={`h-full rounded-full transition-[width,background-color] duration-300 ease-out motion-reduce:transition-none ${fillClass}`}
            style={{ width: `${pct}%` }}
          />
        )}
      </div>

      {status.state === 'PROCESSING' && totalBlocks > 1 && (
        <p className="text-[11px] tabular-nums text-zinc-600 dark:text-zinc-400">
          Section {currentSection} of {totalBlocks} · Scanning ahead
        </p>
      )}
    </div>
  );
}
