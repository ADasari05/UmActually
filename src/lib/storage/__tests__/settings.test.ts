import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  DEFAULT_MODELS,
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  disconnectProvider,
  getProviderSettings,
  hasConnectedProvider,
  isProviderConfigured,
  onSettingsChanged,
  saveProviderSettings,
  setActiveProvider,
} from '@/lib/storage/settings';

describe('settings storage', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  it('returns default settings when storage is empty or malformed', async () => {
    expect(await getProviderSettings()).toEqual(DEFAULT_SETTINGS);

    await fakeBrowser.storage.local.set({ [SETTINGS_STORAGE_KEY]: 'corrupted' });
    expect(await getProviderSettings()).toEqual(DEFAULT_SETTINGS);

    await fakeBrowser.storage.local.set({
      [SETTINGS_STORAGE_KEY]: { activeProvider: 'unknown', gemini: { apiKey: 'abc', model: '  ' } },
    });
    expect(await getProviderSettings()).toEqual({
      activeProvider: null,
      gemini: { apiKey: 'abc', model: DEFAULT_MODELS.gemini },
    });
  });

  it('writes provider keys strictly to storage.local and never storage.sync', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-test', model: DEFAULT_MODELS.openrouter },
    });

    const loaded = await getProviderSettings();
    expect(loaded.activeProvider).toBe('openrouter');
    expect(loaded.openrouter?.apiKey).toBe('sk-or-test');
    expect(await fakeBrowser.storage.sync.get()).toEqual({});
  });

  it('checks configured providers and rejects blank API keys', () => {
    expect(isProviderConfigured({ activeProvider: null }, 'openrouter')).toBe(false);
    expect(
      isProviderConfigured(
        { activeProvider: null, openrouter: { apiKey: '   ', model: DEFAULT_MODELS.openrouter } },
        'openrouter',
      ),
    ).toBe(false);
    expect(
      isProviderConfigured(
        { activeProvider: null, gemini: { apiKey: 'gem-key', model: DEFAULT_MODELS.gemini } },
        'gemini',
      ),
    ).toBe(true);
    expect(
      isProviderConfigured(
        { activeProvider: null, puter: { connected: false, model: DEFAULT_MODELS.puter } },
        'puter',
      ),
    ).toBe(false);
    expect(
      hasConnectedProvider({
        activeProvider: null,
        puter: { connected: true, model: DEFAULT_MODELS.puter },
      }),
    ).toBe(true);
  });

  it('validates setActiveProvider against configured providers', async () => {
    await expect(setActiveProvider('gemini')).rejects.toThrow(/not configured/i);

    await saveProviderSettings({
      activeProvider: null,
      gemini: { apiKey: 'gem-key', model: DEFAULT_MODELS.gemini },
    });

    const updated = await setActiveProvider('gemini');
    expect(updated.activeProvider).toBe('gemini');
    expect((await getProviderSettings()).activeProvider).toBe('gemini');
  });

  it('clears activeProvider on disconnect without failing over to another provider', async () => {
    await saveProviderSettings({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-test', model: DEFAULT_MODELS.openrouter },
      gemini: { apiKey: 'gem-key', model: DEFAULT_MODELS.gemini },
    });

    const updated = await disconnectProvider('openrouter');
    expect(updated.openrouter).toBeUndefined();
    expect(updated.gemini?.apiKey).toBe('gem-key');
    expect(updated.activeProvider).toBeNull();
  });

  it('notifies subscribers on local settings changes and stops after unsubscribe', async () => {
    const listener = vi.fn();
    const unsubscribe = onSettingsChanged(listener);

    await saveProviderSettings({
      activeProvider: 'puter',
      puter: { connected: true, model: DEFAULT_MODELS.puter },
    });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({
      activeProvider: 'puter',
      puter: { connected: true, model: DEFAULT_MODELS.puter },
    });

    unsubscribe();

    await saveProviderSettings({ activeProvider: null });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
