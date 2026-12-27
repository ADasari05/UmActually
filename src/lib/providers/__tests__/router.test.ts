import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callActiveProvider } from '@/lib/providers/router';
import { DEFAULT_MODELS } from '@/lib/storage/settings';
import type { ProviderSettings } from '@/lib/types';

function makeSettings(overrides: Partial<ProviderSettings> = {}): ProviderSettings {
  return {
    activeProvider: null,
    ...overrides,
  };
}

describe('callActiveProvider router', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('throws AUTH_ERROR when no provider is active or the selected provider lacks credentials without failing over', async () => {
    const openRouterChat = vi.fn();
    const geminiChat = vi.fn();

    await expect(
      callActiveProvider(
        { systemPrompt: 's', userPrompt: 'u' },
        {
          getSettings: async () =>
            makeSettings({
              activeProvider: null,
              openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
              gemini: { apiKey: 'AIza-1', model: DEFAULT_MODELS.gemini },
            }),
          openRouterChat,
          geminiChat,
        },
      ),
    ).rejects.toMatchObject({ code: 'AUTH_ERROR' });

    await expect(
      callActiveProvider(
        { systemPrompt: 's', userPrompt: 'u' },
        {
          getSettings: async () =>
            makeSettings({
              activeProvider: 'gemini',
              gemini: { apiKey: '   ', model: DEFAULT_MODELS.gemini },
              openrouter: { apiKey: 'sk-or-1', model: DEFAULT_MODELS.openrouter },
            }),
          openRouterChat,
          geminiChat,
        },
      ),
    ).rejects.toMatchObject({ provider: 'gemini', code: 'AUTH_ERROR' });

    await expect(
      callActiveProvider(
        { systemPrompt: 's', userPrompt: 'u' },
        {
          getSettings: async () =>
            makeSettings({
              activeProvider: 'openrouter',
              openrouter: { apiKey: '', model: DEFAULT_MODELS.openrouter },
            }),
          openRouterChat,
          geminiChat,
        },
      ),
    ).rejects.toMatchObject({ provider: 'openrouter', code: 'AUTH_ERROR' });

    await expect(
      callActiveProvider(
        { systemPrompt: 's', userPrompt: 'u' },
        {
          getSettings: async () =>
            makeSettings({
              activeProvider: 'puter',
              puter: { connected: false, model: DEFAULT_MODELS.puter },
            }),
          openRouterChat,
          geminiChat,
        },
      ),
    ).rejects.toMatchObject({ provider: 'puter', code: 'AUTH_ERROR' });

    expect(openRouterChat).not.toHaveBeenCalled();
    expect(geminiChat).not.toHaveBeenCalled();
  });

  it('routes Gemini calls with configured or overridden model and preserves enableWebSearch', async () => {
    const geminiChat = vi.fn().mockResolvedValue({
      text: '{"verdicts":[]}',
      providerUsed: 'gemini' as const,
      modelUsed: 'gemini-3.1-flash-lite',
    });

    const res = await callActiveProvider(
      { systemPrompt: 'sys', userPrompt: 'usr', enableWebSearch: true },
      {
        getSettings: async () =>
          makeSettings({
            activeProvider: 'gemini',
            gemini: { apiKey: 'AIza-key', model: 'gemini-3.1-flash-lite' },
          }),
        geminiChat,
      },
    );

    expect(res.providerUsed).toBe('gemini');
    expect(geminiChat).toHaveBeenCalledWith('AIza-key', {
      systemPrompt: 'sys',
      userPrompt: 'usr',
      enableWebSearch: true,
      model: 'gemini-3.1-flash-lite',
    });

    await callActiveProvider(
      { systemPrompt: 'sys', userPrompt: 'usr', model: 'gemini-3.5-flash-lite' },
      {
        getSettings: async () =>
          makeSettings({
            activeProvider: 'gemini',
            gemini: { apiKey: 'AIza-key', model: 'gemini-3.1-flash-lite' },
          }),
        geminiChat,
      },
    );
    expect(geminiChat).toHaveBeenLastCalledWith('AIza-key', {
      systemPrompt: 'sys',
      userPrompt: 'usr',
      model: 'gemini-3.5-flash-lite',
    });
  });

  it('routes OpenRouter calls with configured or overridden model', async () => {
    const openRouterChat = vi.fn().mockResolvedValue({
      text: '{"claims":[]}',
      providerUsed: 'openrouter' as const,
      modelUsed: 'openrouter/free',
    });

    const res = await callActiveProvider(
      { systemPrompt: 'sys', userPrompt: 'usr' },
      {
        getSettings: async () =>
          makeSettings({
            activeProvider: 'openrouter',
            openrouter: { apiKey: 'sk-or-abc', model: 'google/gemma-4-26b-a4b-it:free' },
          }),
        openRouterChat,
      },
    );

    expect(res.providerUsed).toBe('openrouter');
    expect(openRouterChat).toHaveBeenCalledWith('sk-or-abc', {
      systemPrompt: 'sys',
      userPrompt: 'usr',
      model: 'google/gemma-4-26b-a4b-it:free',
    });
  });

  it('routes Puter requests to Side Panel and maps closed-panel and quota errors accurately', async () => {
    const puterSettings = makeSettings({
      activeProvider: 'puter',
      puter: { connected: true, model: DEFAULT_MODELS.puter },
    });

    const okRes = await callActiveProvider(
      { systemPrompt: 'sys', userPrompt: 'usr' },
      {
        getSettings: async () => puterSettings,
        sendPuterRequest: async () => ({ ok: true, text: '{"claims":[]}' }),
      },
    );
    expect(okRes).toEqual({
      text: '{"claims":[]}',
      providerUsed: 'puter',
      modelUsed: DEFAULT_MODELS.puter,
    });

    await expect(
      callActiveProvider(
        { systemPrompt: 'sys', userPrompt: 'usr' },
        {
          getSettings: async () => puterSettings,
          sendPuterRequest: async () => undefined,
        },
      ),
    ).rejects.toMatchObject({
      provider: 'puter',
      code: 'UNAVAILABLE',
      message: expect.stringContaining('Keep the UmActually Side Panel open'),
    });

    await expect(
      callActiveProvider(
        { systemPrompt: 'sys', userPrompt: 'usr' },
        {
          getSettings: async () => puterSettings,
          sendPuterRequest: async () => ({
            ok: false,
            code: 'PUTER_INSUFFICIENT_FUNDS',
            detail: 'Monthly allowance exhausted.',
          }),
        },
      ),
    ).rejects.toMatchObject({
      provider: 'puter',
      code: 'INSUFFICIENT_FUNDS',
      status: 402,
      message: 'Monthly allowance exhausted.',
    });

    await expect(
      callActiveProvider(
        { systemPrompt: 'sys', userPrompt: 'usr' },
        {
          getSettings: async () => puterSettings,
          sendPuterRequest: async () => ({
            ok: false,
            code: 'PUTER_UNAVAILABLE',
            detail: 'Puter runtime error.',
          }),
        },
      ),
    ).rejects.toMatchObject({
      provider: 'puter',
      code: 'UNAVAILABLE',
      message: 'Puter runtime error.',
    });
  });
});
