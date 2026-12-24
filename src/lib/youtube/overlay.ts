import type { FactCheckVerdict, VerdictType } from '@/lib/types';

export const VERDICT_COLORS: Record<VerdictType, string> = {
  true: '#22c55e',
  false: '#ef4444',
  misleading: '#f59e0b',
  unverified: '#9ca3af',
};

export const VERDICT_LABELS: Record<VerdictType, string> = {
  true: 'True',
  false: 'False',
  misleading: 'Misleading',
  unverified: 'Unverified',
};

export function computeMarkerPositionPct(startSec: number, durationSec: number): number {
  if (!Number.isFinite(startSec) || !Number.isFinite(durationSec) || durationSec <= 0) {
    return 0;
  }
  const pct = (startSec / durationSec) * 100;
  return Math.min(100, Math.max(0, pct));
}

export function findActiveVerdictAtTime(
  verdicts: FactCheckVerdict[],
  currentTimeSec: number,
): FactCheckVerdict | null {
  let match: FactCheckVerdict | null = null;
  for (const verdict of verdicts) {
    if (currentTimeSec >= verdict.startSec && currentTimeSec <= verdict.endSec) {
      match = verdict;
    }
  }
  return match;
}

export function truncateClaim(text: string, maxLen: number = 90): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}
