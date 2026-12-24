import { describe, expect, it, vi } from 'vitest';
import {
  PUTER_PRESET_MODELS,
  listPuterModels,
  runPuterChat,
  signInPuter,
  type PuterSdkLike,
} from '@/lib/providers/puter';
import { callActiveProvider } from '@/lib/providers/router';
import { ProviderError } from '@/lib/providers/types';

describe('Puter.js adapter and active provider router', () => {
  it('handles Puter sign-in, model listing with fallback, and empty/error states gracefully', async () => {
    const okSdk: PuterSdkLike = {
      auth: { signIn: vi.fn().mockResolvedValue({ username: 'demo' }) },
      ai: {
        listModels: vi.fn().mockResolvedValue([{ id: 'gemini-3.5-flash-lite' }, { id: 'gpt-5.4-mini' }]),
        chat: vi.fn().mockResolvedValue({ message: { content: '{"claims":[]}' } }),
      },
    };

    expect(await signInPuter(okSdk)).toEqual({ ok: true });
    expect(await listPuterModels(okSdk)).toEqual([
      ...PUTER_PRESET_MODELS,
      'gpt-5.4-mini',
    ]);
    expect(
      await runPuterChat(
        { model: 'gemini-3.5-flash-lite', systemPrompt: 's', userPrompt: 'u' },
        okSdk,
      ),
    ).toEqual({ ok: true, text: '{"claims":[]}' });

    const brokenSdk: PuterSdkLike = {
      ai: {
        listModels: vi.fn().mockRejectedValue(new Error('offline')),
      },
    };
    expect(await listPuterModels(brokenSdk)).toEqual([...PUTER_PRESET_MODELS]);
    expect(
      await runPuterChat(
        { model: 'gemini-3.5-flash-lite', systemPrompt: 's', userPrompt: 'u' },
        brokenSdk,
      ),
    ).toMatchObject({ ok: false, code: 'PUTER_UNAVAILABLE' });
  });

  it('maps Puter 402 insufficient_funds cleanly without throwing', async () => {
    const quotaSdk: PuterSdkLike = {
      ai: {
        chat: vi.fn().mockRejectedValue({ status: 402, code: 'insufficient_funds' }),
      },
    };

    const result = await runPuterChat(
      { model: 'gpt-5.4-nano', systemPrompt: 's', userPrompt: 'u' },
      quotaSdk,
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'PUTER_INSUFFICIENT_FUNDS',
    });
  });

  it('routes strictly to the active provider with no silent failover on 429', async () => {
    const geminiChat = vi.fn();
    const openRouterChat = vi
      .fn()
      .mockRejectedValue(new ProviderError('openrouter', 'RATE_LIMITED', 'Hit 50 RPD', 429));

    await expect(
      callActiveProvider(
        { systemPrompt: 's', userPrompt: 'u' },
        {
          getSettings: async () => ({
            activeProvider: 'openrouter',
            openrouter: { apiKey: 'sk-or-1', model: 'openrouter/free' },
            gemini: { apiKey: 'AIza-backup', model: 'gemini-3.5-flash-lite' },
          }),
          openRouterChat,
          geminiChat,
        },
      ),
    ).rejects.toMatchObject({ provider: 'openrouter', code: 'RATE_LIMITED' });

    expect(geminiChat).not.toHaveBeenCalled();
  });

  it('tells the user to keep the Side Panel open when Puter has no listener', async () => {
    await expect(
      callActiveProvider(
        { systemPrompt: 's', userPrompt: 'u' },
        {
          getSettings: async () => ({
            activeProvider: 'puter',
            puter: { connected: true, model: 'gemini-3.5-flash-lite' },
          }),
          sendPuterRequest: async () => undefined,
        },
      ),
    ).rejects.toMatchObject({
      provider: 'puter',
      code: 'UNAVAILABLE',
      message: expect.stringMatching(/Side Panel open/i),
    });
  });
});
