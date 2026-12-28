// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import VerificationProgress from '@/components/VerificationProgress';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('VerificationProgress', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('renders nothing on IDLE or READY with zero claims', async () => {
    await act(async () => {
      root.render(<VerificationProgress status={{ state: 'IDLE' }} verdictCount={0} />);
    });
    expect(container.querySelector('[role="progressbar"]')).toBeNull();

    await act(async () => {
      root.render(
        <VerificationProgress
          status={{
            state: 'READY',
            checkedUpToSec: 120,
            totalDurationSec: 120,
            extractedClaims: 0,
            checkedClaims: 0,
          }}
          verdictCount={0}
        />,
      );
    });
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('shows indeterminate scanning state when PROCESSING with 0 extracted claims', async () => {
    await act(async () => {
      root.render(
        <VerificationProgress
          status={{
            state: 'PROCESSING',
            checkedUpToSec: 0,
            totalDurationSec: 474,
            extractedClaims: 0,
            checkedClaims: 0,
            completedBlocks: 0,
            totalBlocks: 4,
          }}
          verdictCount={0}
        />,
      );
    });

    expect(container.textContent).toContain('Scanning transcript… · 0 extracted');
    expect(container.textContent).toContain('Section 1/4');
    expect(container.textContent).toContain('Section 1 of 4 · Scanning ahead');
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.hasAttribute('aria-valuenow')).toBe(false);
    expect(bar?.getAttribute('aria-valuetext')).toContain('Scanning transcript');
  });

  it('displays checked/extracted counts, percentage, and section caption during PROCESSING', async () => {
    await act(async () => {
      root.render(
        <VerificationProgress
          status={{
            state: 'PROCESSING',
            checkedUpToSec: 147,
            totalDurationSec: 474,
            extractedClaims: 6,
            checkedClaims: 4,
            completedBlocks: 1,
            totalBlocks: 4,
          }}
          verdictCount={4}
        />,
      );
    });

    expect(container.textContent).toContain('4 checked · 6 extracted');
    expect(container.textContent).toContain('67%');
    expect(container.textContent).toContain('Section 2 of 4 · Scanning ahead');
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-valuenow')).toBe('67');
    expect(bar?.firstElementChild?.getAttribute('style')).toContain('width: 67%');
    expect(bar?.firstElementChild?.className).toContain('bg-blue-700');
  });

  it('shows 100% emerald fill when READY with completed claims', async () => {
    await act(async () => {
      root.render(
        <VerificationProgress
          status={{
            state: 'READY',
            checkedUpToSec: 474,
            totalDurationSec: 474,
            extractedClaims: 11,
            checkedClaims: 11,
            completedBlocks: 4,
            totalBlocks: 4,
          }}
          verdictCount={11}
        />,
      );
    });

    expect(container.textContent).toContain('11 checked · 11 extracted');
    expect(container.textContent).toContain('100%');
    expect(container.textContent).not.toContain('Scanning ahead');
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-valuenow')).toBe('100');
    expect(bar?.firstElementChild?.className).toContain('bg-emerald-600');
  });

  it('shows paused summary on RATE_LIMITED when partial verdicts exist', async () => {
    await act(async () => {
      root.render(
        <VerificationProgress
          status={{
            state: 'RATE_LIMITED',
            provider: 'openrouter',
            detail: 'Quota reached.',
          }}
          verdictCount={4}
        />,
      );
    });
    expect(container.textContent).toContain('4 checked · Paused at rate limit');
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext')).toContain(
      '4 claims checked',
    );
  });
});
