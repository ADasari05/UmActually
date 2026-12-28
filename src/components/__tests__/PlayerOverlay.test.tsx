// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PlayerToast from '@/components/PlayerToast';
import TimelineMarkers from '@/components/TimelineMarkers';
import type { FactCheckVerdict } from '@/lib/types';
import {
  computeMarkerPositionPct,
  findActiveVerdictAtTime,
  truncateClaim,
} from '@/lib/youtube/overlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_VERDICT: FactCheckVerdict = {
  id: 'v-1',
  videoId: 'vid-1',
  startSec: 120,
  endSec: 140,
  claimText: 'Humans only use 10 percent of their brain.',
  verdict: 'false',
  explanation: 'Brain imaging shows widespread activity across all brain regions.',
  sources: [],
  providerUsed: 'openrouter',
  modelUsed: 'openrouter/free',
  checkedAt: 1000,
};

describe('YouTube overlay markers and toast', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  it('computes clamped marker positions and finds active verdicts at playhead time', () => {
    expect(computeMarkerPositionPct(50, 200)).toBe(25);
    expect(computeMarkerPositionPct(-5, 200)).toBe(0);
    expect(computeMarkerPositionPct(300, 200)).toBe(100);
    expect(computeMarkerPositionPct(10, 0)).toBe(0);

    expect(findActiveVerdictAtTime([SAMPLE_VERDICT], 119)).toBeNull();
    expect(findActiveVerdictAtTime([SAMPLE_VERDICT], 125)?.id).toBe('v-1');
    expect(findActiveVerdictAtTime([SAMPLE_VERDICT], 141)).toBeNull();
  });

  it('shows hover tooltip on marker and calls onSelect when clicked', async () => {
    const onSelect = vi.fn();
    await act(async () => {
      root.render(
        <TimelineMarkers verdicts={[SAMPLE_VERDICT]} durationSec={240} onSelect={onSelect} />,
      );
    });

    const anchor = container.querySelector('.ua-marker-anchor') as HTMLDivElement;
    expect(anchor.style.left).toBe('50%');
    expect(container.querySelector('[role="tooltip"]')).toBeNull();

    const tick = container.querySelector('.ua-marker-tick') as HTMLButtonElement;
    expect(tick.querySelector('.ua-marker-bar.ua-marker-flagged')).not.toBeNull();
    await act(async () => {
      tick.focus();
    });
    expect(container.querySelector('[role="tooltip"]')?.textContent).toContain('False');
    expect(container.querySelector('[role="tooltip"]')?.textContent).toContain('02:00');

    await act(async () => {
      tick.click();
    });
    expect(onSelect).toHaveBeenCalledWith(SAMPLE_VERDICT);
  });

  it('auto-dismisses toast after 6s and supports manual dismiss and details click', async () => {
    const onDismiss = vi.fn();
    const onViewDetails = vi.fn();

    await act(async () => {
      root.render(
        <PlayerToast
          verdict={SAMPLE_VERDICT}
          autoHideMs={6000}
          onDismiss={onDismiss}
          onViewDetails={onViewDetails}
        />,
      );
    });

    const bodyBtn = container.querySelector('.ua-toast-body') as HTMLButtonElement;
    await act(async () => {
      bodyBtn.click();
    });
    expect(onViewDetails).toHaveBeenCalledWith(SAMPLE_VERDICT);

    const closeBtn = container.querySelector('.ua-toast-close') as HTMLButtonElement;
    expect(closeBtn.querySelector('svg')).not.toBeNull();
    await act(async () => {
      closeBtn.click();
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it('truncates long claims cleanly, applies subtle style to unverified markers, and hides when durationSec <= 0', async () => {
    expect(truncateClaim('  Short claim  ', 20)).toBe('Short claim');
    expect(truncateClaim('One two three four five six', 14)).toBe('One two three…');

    await act(async () => {
      root.render(
        <TimelineMarkers verdicts={[SAMPLE_VERDICT]} durationSec={0} onSelect={vi.fn()} />,
      );
    });
    expect(container.querySelector('.ua-markers-track')).toBeNull();

    const unverified: FactCheckVerdict = {
      ...SAMPLE_VERDICT,
      id: 'v-unv',
      verdict: 'unverified',
    };
    await act(async () => {
      root.render(
        <TimelineMarkers verdicts={[unverified]} durationSec={240} onSelect={vi.fn()} />,
      );
    });
    expect(container.querySelector('.ua-marker-subtle')).not.toBeNull();
  });
});
