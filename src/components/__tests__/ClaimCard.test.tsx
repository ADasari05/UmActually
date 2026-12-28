// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ClaimCard from '@/components/ClaimCard';
import type { FactCheckVerdict } from '@/lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeVerdict(overrides: Partial<FactCheckVerdict> = {}): FactCheckVerdict {
  return {
    id: 'vid-1:c1',
    videoId: 'vid-1',
    startSec: 95,
    endSec: 105,
    claimText: 'Lightning never strikes the same place twice.',
    verdict: 'false',
    explanation: 'Tall structures like the Empire State Building are struck dozens of times yearly.',
    sources: [
      {
        title: 'Lightning Myths',
        publisher: 'NWS',
        url: 'https://www.weather.gov/safety/lightning-myths',
      },
    ],
    providerUsed: 'openrouter',
    modelUsed: 'openrouter/free',
    checkedAt: 1000,
    ...overrides,
  };
}

describe('ClaimCard', () => {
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

  it('renders verdict badge, quote, explanation, source links, and seeks on timestamp click', async () => {
    const onSeek = vi.fn();
    await act(async () => {
      root.render(<ClaimCard verdict={makeVerdict()} isActive onSeek={onSeek} />);
    });

    expect(container.textContent).toContain('False');
    expect(container.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(container.textContent).toContain('01:35');
    expect(container.textContent).toContain('Lightning never strikes');
    expect(container.querySelector('article')?.getAttribute('data-active')).toBe('true');

    const sourceLink = container.querySelector('a') as HTMLAnchorElement;
    expect(sourceLink.href).toBe('https://www.weather.gov/safety/lightning-myths');
    expect(sourceLink.target).toBe('_blank');
    expect(sourceLink.rel).toContain('noopener');
    expect(container.textContent).not.toContain('Search Google');

    const tsBtn = container.querySelector('button') as HTMLButtonElement;
    await act(async () => {
      tsBtn.click();
    });
    expect(onSeek).toHaveBeenCalledWith(95);
  });

  it('includes a 1-click Search Google fallback link on unverified cards', async () => {
    await act(async () => {
      root.render(
        <ClaimCard
          verdict={makeVerdict({
            verdict: 'unverified',
            sources: [],
            claimText: 'Obscure rumor claim',
          })}
          onSeek={vi.fn()}
        />,
      );
    });

    expect(container.textContent).toContain('Unverified');
    const link = container.querySelector('a') as HTMLAnchorElement;
    expect(link.textContent).toBe('Search Google');
    expect(link.href).toContain('https://www.google.com/search?q=Obscure%20rumor%20claim');
  });
});
