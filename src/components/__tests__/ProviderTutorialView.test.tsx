// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProviderTutorialView from '@/components/ProviderTutorialView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('ProviderTutorialView', () => {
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

  it('auto-advances animated steps, allows manual step selection, and proceeds for OpenRouter', async () => {
    const onBack = vi.fn();
    const onProceed = vi.fn();

    await act(async () => {
      root.render(
        <ProviderTutorialView provider="openrouter" onBack={onBack} onProceed={onProceed} />,
      );
    });

    expect(container.textContent).toContain('How to set up OpenRouter');
    expect(container.textContent).toContain('Step 1 of 3');

    // Auto-advances after 3.5s.
    await act(async () => {
      vi.advanceTimersByTime(3500);
    });
    expect(container.textContent).toContain('Step 2 of 3');

    // Clicking step 3 selects it directly.
    const stepButtons = container.querySelectorAll('ol button');
    await act(async () => {
      (stepButtons[2] as HTMLButtonElement).click();
    });
    expect(container.textContent).toContain('Step 3 of 3');

    const cta = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Go to OpenRouter & Connect'),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      cta?.click();
    });
    expect(onProceed).toHaveBeenCalledTimes(1);

    const back = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Back'),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      back?.click();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('renders Puter tutorial and bottom sign-in CTA', async () => {
    const onProceed = vi.fn();
    await act(async () => {
      root.render(
        <ProviderTutorialView provider="puter" onBack={vi.fn()} onProceed={onProceed} />,
      );
    });

    expect(container.textContent).toContain('How to set up Puter.js');
    expect(container.textContent).toContain('Keep this panel open while watching');

    const cta = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Go to Puter & Sign In'),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      cta?.click();
    });
    expect(onProceed).toHaveBeenCalledTimes(1);
  });

  it('renders Google AI Studio account creation link and submits pasted key', async () => {
    const onSubmitGeminiKey = vi.fn().mockResolvedValue(undefined);
    await act(async () => {
      root.render(
        <ProviderTutorialView
          provider="gemini"
          onBack={vi.fn()}
          onProceed={vi.fn()}
          onSubmitGeminiKey={onSubmitGeminiKey}
        />,
      );
    });

    const link = container.querySelector('a') as HTMLAnchorElement;
    expect(link.href).toBe('https://aistudio.google.com/app/apikey');
    expect(link.target).toBe('_blank');

    const label = container.querySelector('label[for="gemini-api-key"]');
    expect(label?.textContent).toContain('Paste your API key');

    const input = container.querySelector('#gemini-api-key') as HTMLInputElement;
    expect(input.type).toBe('password');

    const showBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Show',
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      showBtn?.click();
    });
    expect(input.type).toBe('text');

    const pauseBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Pause',
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      pauseBtn?.click();
    });
    expect(pauseBtn?.textContent).toBe('Play');
    // Leaving hover on the preview strip must not override explicit Pause.
    const preview = pauseBtn?.closest('div')?.parentElement;
    await act(async () => {
      preview?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      vi.advanceTimersByTime(7000);
    });
    expect(container.textContent).toContain('Step 1 of 3');

    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      setInputValue(input, '  AIza-demo  ');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSubmitGeminiKey).toHaveBeenCalledWith('AIza-demo');
  });
});
