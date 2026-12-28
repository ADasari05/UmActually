// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import OnboardingGate from '@/components/OnboardingGate';
import SettingsView from '@/components/SettingsView';
import { isRuntimeMessage } from '@/lib/messaging';
import { DEFAULT_MODELS, getProviderSettings, saveProviderSettings } from '@/lib/storage/settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
  }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('OnboardingGate and SettingsView user journeys', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    fakeBrowser.reset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('lets a first-time user connect with OpenRouter in 1 click', async () => {
    const onConnected = vi.fn();
    fakeBrowser.runtime.onMessage.addListener((msg: unknown) => {
      if (isRuntimeMessage(msg) && msg.type === 'CONNECT_OPENROUTER') {
        return Promise.resolve({ ok: true });
      }
      if (isRuntimeMessage(msg) && msg.type === 'SETTINGS_UPDATED') {
        return Promise.resolve({ ok: true });
      }
      return undefined;
    });

    await act(async () => {
      root.render(<OnboardingGate onConnected={onConnected} />);
      await flushAsync();
    });

    expect(container.textContent).toContain('saved only in this browser');
    const button = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Connect with OpenRouter'),
    );
    expect(button).toBeDefined();

    // First click opens the animated step-by-step tutorial screen.
    await act(async () => {
      button?.click();
      await flushAsync();
    });
    expect(container.textContent).toContain('How to set up OpenRouter');

    const proceedBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Go to OpenRouter & Connect'),
    );
    await act(async () => {
      proceedBtn?.click();
      await flushAsync();
    });

    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it('validates and saves a Google AI Studio key during onboarding', async () => {
    const onConnected = vi.fn();
    const validateGeminiKeyFn = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Google AI Studio rejected this API key.' })
      .mockResolvedValueOnce({ ok: true });

    fakeBrowser.runtime.onMessage.addListener((msg: unknown) => {
      if (isRuntimeMessage(msg) && msg.type === 'SETTINGS_UPDATED') {
        return Promise.resolve({ ok: true });
      }
      return undefined;
    });

    await act(async () => {
      root.render(
        <OnboardingGate onConnected={onConnected} validateGeminiKeyFn={validateGeminiKeyFn} />,
      );
      await flushAsync();
    });

    const toggle = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Set up Google AI Studio'),
    );
    expect(container.querySelector('button')?.textContent).toContain('Google AI Studio');
    await act(async () => {
      toggle?.click();
      await flushAsync();
    });

    const input = container.querySelector('input[type="password"]') as HTMLInputElement;
    const form = container.querySelector('form') as HTMLFormElement;

    // Invalid key surfaces inline error and does not proceed.
    await act(async () => {
      setInputValue(input, 'bad-key');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushAsync();
    });
    expect(container.textContent).toContain('rejected this API key');
    expect(onConnected).not.toHaveBeenCalled();

    // Valid key saves to storage.local and proceeds.
    await act(async () => {
      setInputValue(input, 'AIza-valid-key');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushAsync();
    });
    expect(onConnected).toHaveBeenCalledTimes(1);
    const saved = await getProviderSettings();
    expect(saved.activeProvider).toBe('gemini');
    expect(saved.gemini?.apiKey).toBe('AIza-valid-key');
  });

  it('supports manual provider switching, disconnect without failover, and cache clearing', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
      gemini: { apiKey: 'AIza-1', model: DEFAULT_MODELS.gemini },
    });

    const clearCacheFn = vi.fn().mockResolvedValue(undefined);
    const fetchOpenRouterQuotaFn = vi.fn().mockResolvedValue({ used: 5, limit: 50, remaining: 45 });

    fakeBrowser.runtime.onMessage.addListener((msg: unknown) => {
      if (isRuntimeMessage(msg) && msg.type === 'SETTINGS_UPDATED') {
        return Promise.resolve({ ok: true });
      }
      return undefined;
    });

    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <SettingsView
          onClose={onClose}
          clearCacheFn={clearCacheFn}
          fetchOpenRouterQuotaFn={fetchOpenRouterQuotaFn}
          listPuterModelsFn={vi.fn().mockResolvedValue(['gemini-3.5-flash-lite'])}
        />,
      );
      await flushAsync();
    });

    expect(container.textContent).toContain('45 / 50 remaining');

    // Google AI Studio is now the primary (first) radio and OpenRouter is second.
    const radios = container.querySelectorAll('input[type="radio"]');
    await act(async () => {
      (radios[0] as HTMLInputElement).click();
      await flushAsync();
    });
    expect((await getProviderSettings()).activeProvider).toBe('gemini');

    // Disconnect uses inline 2-step confirmation: Cancel preserves key, Confirm disconnects (no silent failover).
    const geminiDisconnect = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent === 'Disconnect',
    )[0];
    await act(async () => {
      geminiDisconnect?.click();
      await flushAsync();
    });
    const cancelBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Cancel',
    );
    await act(async () => {
      cancelBtn?.click();
      await flushAsync();
    });
    expect((await getProviderSettings()).activeProvider).toBe('gemini');

    const geminiDisconnectAgain = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent === 'Disconnect',
    )[0];
    await act(async () => {
      geminiDisconnectAgain?.click();
      await flushAsync();
    });
    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Confirm',
    );
    await act(async () => {
      confirmBtn?.click();
      await flushAsync();
    });
    const afterDisconnect = await getProviderSettings();
    expect(afterDisconnect.activeProvider).toBeNull();
    expect(afterDisconnect.openrouter?.apiKey).toBe('sk-or-1');

    // Clear saved video results.
    const clearBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Clear Saved Results'),
    );
    await act(async () => {
      clearBtn?.click();
      await flushAsync();
    });
    expect(clearCacheFn).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Cleared saved results.');

    // Pressing Escape closes SettingsView when no nested tutorial is open.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flushAsync();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('completes Puter onboarding tutorial, surfaces OpenRouter OAuth errors, and persists model changes in SettingsView', async () => {
    const onConnected = vi.fn();
    const signInPuterFn = vi.fn().mockResolvedValue({ ok: true });

    fakeBrowser.runtime.onMessage.addListener((msg: unknown) => {
      if (isRuntimeMessage(msg) && msg.type === 'CONNECT_OPENROUTER') {
        return Promise.resolve({ ok: false, error: 'OAuth cancelled.' });
      }
      if (isRuntimeMessage(msg) && msg.type === 'SETTINGS_UPDATED') {
        return Promise.resolve({ ok: true });
      }
      return undefined;
    });

    await act(async () => {
      root.render(<OnboardingGate onConnected={onConnected} signInPuterFn={signInPuterFn} />);
      await flushAsync();
    });

    // OpenRouter error is shown inside the tutorial view without calling onConnected.
    const orBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Connect with OpenRouter'),
    );
    await act(async () => {
      orBtn?.click();
      await flushAsync();
    });
    const orProceed = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Go to OpenRouter & Connect'),
    );
    await act(async () => {
      orProceed?.click();
      await flushAsync();
    });
    expect(container.textContent).toContain('OAuth cancelled.');
    expect(onConnected).not.toHaveBeenCalled();

    // Go back and connect via Puter.js tutorial.
    const backBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Back'),
    );
    await act(async () => {
      backBtn?.click();
      await flushAsync();
    });
    const puterBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Connect with Puter.js'),
    );
    await act(async () => {
      puterBtn?.click();
      await flushAsync();
    });
    const puterProceed = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Go to Puter & Sign In'),
    );
    await act(async () => {
      puterProceed?.click();
      await flushAsync();
    });
    expect(signInPuterFn).toHaveBeenCalledTimes(1);
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect((await getProviderSettings()).activeProvider).toBe('puter');

    // SettingsView persists edited Gemini model into storage.local.
    await saveProviderSettings({
      activeProvider: 'gemini',
      gemini: { apiKey: 'AIza-1', model: DEFAULT_MODELS.gemini },
    });
    await act(async () => {
      root.render(
        <SettingsView
          onClose={vi.fn()}
          clearCacheFn={vi.fn().mockResolvedValue(undefined)}
          listPuterModelsFn={vi.fn().mockResolvedValue(['gemini-3.5-flash-lite'])}
        />,
      );
      await flushAsync();
    });
    const modelInput = container.querySelector('#gm-model') as HTMLInputElement;
    await act(async () => {
      setInputValue(modelInput, 'gemini-3.1-flash-lite');
      await flushAsync();
    });
    expect((await getProviderSettings()).gemini?.model).toBe('gemini-3.1-flash-lite');
  });
});
