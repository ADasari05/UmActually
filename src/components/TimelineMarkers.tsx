import { useState } from 'react';
import type { FactCheckVerdict } from '@/lib/types';
import { formatTimestamp } from '@/lib/youtube/captions';
import {
  VERDICT_COLORS,
  VERDICT_LABELS,
  computeMarkerPositionPct,
  truncateClaim,
} from '@/lib/youtube/overlay';

export interface TimelineMarkersProps {
  verdicts: FactCheckVerdict[];
  durationSec: number;
  showUnverified?: boolean;
  onSelect: (verdict: FactCheckVerdict) => void;
}

export default function TimelineMarkers({
  verdicts,
  durationSec,
  showUnverified = true,
  onSelect,
}: TimelineMarkersProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  if (durationSec <= 0 || verdicts.length === 0) return null;

  const visible = showUnverified ? verdicts : verdicts.filter((v) => v.verdict !== 'unverified');

  return (
    <div className="ua-markers-track" aria-label="Fact-check timeline markers">
      {visible.map((verdict) => {
        const leftPct = computeMarkerPositionPct(verdict.startSec, durationSec);
        const color = VERDICT_COLORS[verdict.verdict];
        const isHovered = hoveredId === verdict.id;

        const isFlagged = verdict.verdict === 'false' || verdict.verdict === 'misleading';

        return (
          <div
            key={verdict.id}
            className="ua-marker-anchor"
            style={{ left: `${leftPct}%` }}
          >
            <button
              type="button"
              className="ua-marker-tick"
              aria-label={`${VERDICT_LABELS[verdict.verdict]} at ${formatTimestamp(verdict.startSec)}: ${truncateClaim(verdict.claimText, 60)}`}
              onMouseEnter={() => setHoveredId(verdict.id)}
              onMouseLeave={() => setHoveredId((prev) => (prev === verdict.id ? null : prev))}
              onFocus={() => setHoveredId(verdict.id)}
              onBlur={() => setHoveredId((prev) => (prev === verdict.id ? null : prev))}
              onClick={(event) => {
                event.stopPropagation();
                onSelect(verdict);
              }}
            >
              <span
                aria-hidden="true"
                className={`ua-marker-bar${isFlagged ? ' ua-marker-flagged' : ''}${verdict.verdict === 'unverified' ? ' ua-marker-subtle' : ''}`}
                style={{ backgroundColor: color }}
              />
            </button>
            {isHovered && (
              <div role="tooltip" className="ua-marker-tooltip">
                <span className="ua-tooltip-badge" style={{ backgroundColor: color }}>
                  {VERDICT_LABELS[verdict.verdict]}
                </span>
                <span className="ua-tooltip-time">{formatTimestamp(verdict.startSec)}</span>
                <div className="ua-tooltip-claim">{truncateClaim(verdict.claimText, 85)}</div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
