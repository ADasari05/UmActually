import { useEffect } from 'react';
import type { FactCheckVerdict } from '@/lib/types';
import { VERDICT_COLORS, VERDICT_LABELS, truncateClaim } from '@/lib/youtube/overlay';

export interface PlayerToastProps {
  verdict: FactCheckVerdict | null;
  autoHideMs?: number;
  onDismiss: () => void;
  onViewDetails: (verdict: FactCheckVerdict) => void;
}

export default function PlayerToast({
  verdict,
  autoHideMs = 6000,
  onDismiss,
  onViewDetails,
}: PlayerToastProps) {
  useEffect(() => {
    if (!verdict || autoHideMs <= 0) return;
    const timer = window.setTimeout(onDismiss, autoHideMs);
    return () => window.clearTimeout(timer);
  }, [verdict, autoHideMs, onDismiss]);

  if (!verdict) return null;

  const color = VERDICT_COLORS[verdict.verdict];

  return (
    <div role="status" aria-live="polite" className="ua-toast">
      <button
        type="button"
        className="ua-toast-body"
        onClick={(event) => {
          event.stopPropagation();
          onViewDetails(verdict);
        }}
      >
        <span className="ua-toast-dot" style={{ backgroundColor: color }} />
        <span className="ua-toast-content">
          <span className="ua-toast-header">{VERDICT_LABELS[verdict.verdict]}</span>
          <span className="ua-toast-text">{truncateClaim(verdict.claimText, 72)}</span>
        </span>
      </button>
      <button
        type="button"
        aria-label="Dismiss fact-check alert"
        className="ua-toast-close"
        onClick={(event) => {
          event.stopPropagation();
          onDismiss();
        }}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" width="14" height="14">
          <path
            d="M4 4L12 12M12 4L4 12"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
}
