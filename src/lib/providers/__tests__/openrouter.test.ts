import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  buildOpenRouterAuthUrl,
  callOpenRouterChat,
  connectOpenRouterPkce,
  extractAuthCodeFromCallbackUrl,
  fetchOpenRouterKeyQuota,
  generatePkcePair,
} from '@/lib/providers/openrouter';
import { ProviderError } from '@/lib/providers/types';
import { DEFAULT_MODELS, getProviderSettings } from '@/lib/storage/settings';

describe('OpenRouter PKCE and chat client', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.restoreAllMocks();
  });

  it('generates valid S256 PKCE verifier/challenge pairs and auth URLs', async () => {
    const pair = await generatePkcePair();
    expect(pair.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(pair.codeChallenge.length).toBeGreaterThanOrEqual(43);
    expect(pair.codeChallenge).not.toMatch(/[+/=]/);

    const url = buildOpenRouterAuthUrl('https://ext.chromiumapp.org/openrouter', pair.codeChallenge);
    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://openrouter.ai');
    expect(parsed.pathname).toBe('/auth');
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsed.searchParams.get('code_challenge')).toBe(pair.codeChallenge);

    expect(
      extractAuthCodeFromCallbackUrl('https://ext.chromiumapp.org/openrouter?code=auth_123'),
    ).toBe('auth_123');
    expect(extractAuthCodeFromCallbackUrl('not-a-url')).toBeNull();
  });

  it('completes 2-click OAuth PKCE flow and stores key strictly in storage.local', async () => {
    const getRedirectURL = vi
      .fn()
      .mockReturnValue('https://ext.chromiumapp.org/openrouter');
    const launchWebAuthFlow = vi
      .fn()
      .mockResolvedValue('https://ext.chromiumapp.org/openrouter?code=temp_code_99');

    Object.assign(browser, { identity: { getRedirectURL, launchWebAuthFlow } });

    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ key: 'sk-or-user-key' })),
    );

    const key = await connectOpenRouterPkce(fetchImpl);
    expect(key).toBe('sk-or-user-key');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/auth/keys',
      expect.objectContaining({ method: 'POST' }),
    );

    const settings = await getProviderSettings();
    expect(settings).toEqual({
      activeProvider: 'openrouter',
      openrouter: { apiKey: 'sk-or-user-key', model: DEFAULT_MODELS.openrouter },
    });
    expect(await fakeBrowser.storage.sync.get()).toEqual({});
  });

  it('leaves settings untouched when the user cancels OAuth sign-in', async () => {
    Object.assign(browser, {
      identity: {
        getRedirectURL: vi.fn().mockReturnValue('https://ext.chromiumapp.org/openrouter'),
        launchWebAuthFlow: vi.fn().mockResolvedValue(undefined),
      },
    });

    await expect(connectOpenRouterPkce()).rejects.toMatchObject({
      provider: 'openrouter',
      code: 'AUTH_ERROR',
    });
    expect((await getProviderSettings()).activeProvider).toBeNull();
  });

  it('calls chat completions in JSON mode and maps 429/401 into ProviderError', async () => {
    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: 'nvidia/nemotron-3.5-super-vl:free',
          choices: [{ message: { content: '{"claims":[]}' } }],
        }),
      ),
    );

    const result = await callOpenRouterChat(
      'sk-or-test',
      { systemPrompt: 'Return JSON', userPrompt: 'Check this' },
      okFetch,
    );
    expect(result).toEqual({
      text: '{"claims":[]}',
      providerUsed: 'openrouter',
      modelUsed: 'nvidia/nemotron-3.5-super-vl:free',
    });

    const rateFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Daily free limit hit', { status: 429 }));
    await expect(
      callOpenRouterChat('sk-or-test', { systemPrompt: 's', userPrompt: 'u' }, rateFetch),
    ).rejects.toThrow(ProviderError);
    await expect(
      callOpenRouterChat('sk-or-test', { systemPrompt: 's', userPrompt: 'u' }, rateFetch),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 });

    const authFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Invalid key', { status: 401 }));
    await expect(
      callOpenRouterChat('sk-bad', { systemPrompt: 's', userPrompt: 'u' }, authFetch),
    ).rejects.toMatchObject({ code: 'AUTH_ERROR', status: 401 });
  });

  it('caps reasoning effort, retries empty length-truncated free responses, and handles HTTP 200 errors', async () => {
    const retryFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: 'liquid/lfm-3-1.7b-20261106:free',
            choices: [{ finish_reason: 'length', message: { content: '' } }],
            usage: { completion_tokens_details: { reasoning_tokens: 8192 } },
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: 'nvidia/nemotron-3.5-super-vl:free',
            choices: [{ finish_reason: 'stop', message: { content: [{ type: 'text', text: '{"claims":[]}' }] } }],
          }),
        ),
      );

    const recovered = await callOpenRouterChat(
      'sk-or-test',
      { systemPrompt: 'sys', userPrompt: 'usr', model: 'openrouter/free' },
      retryFetch,
    );
    expect(retryFetch).toHaveBeenCalledTimes(2);
    expect(recovered.text).toBe('{"claims":[]}');
    expect(recovered.modelUsed).toBe('nvidia/nemotron-3.5-super-vl:free');

    const sentBody = JSON.parse(String(retryFetch.mock.calls[0]?.[1]?.body)) as {
      max_tokens: number;
      reasoning: { effort: string };
    };
    expect(sentBody.max_tokens).toBe(2048);
    expect(sentBody.reasoning).toEqual({ effort: 'low' });
    expect(
      (retryFetch.mock.calls[0]?.[1]?.headers as Record<string, string>)['HTTP-Referer'],
    ).toBe('https://github.com/ADasari05/UmActually');

    // When both attempts return empty, error exposes routed model and reasoning tokens.
    const bothEmpty = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            model: 'liquid/lfm-3-1.7b-20261106:free',
            choices: [{ finish_reason: 'length', message: { content: '' } }],
            usage: { completion_tokens_details: { reasoning_tokens: 2048 } },
          }),
        ),
    );
    await expect(
      callOpenRouterChat('sk-or-test', { systemPrompt: 's', userPrompt: 'u' }, bothEmpty),
    ).rejects.toThrow(/liquid\/lfm-3-1\.7b.*finish_reason=length.*reasoning_tokens=2048/);

    // HTTP 200 with embedded 429 error maps to RATE_LIMITED.
    const embedded429 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 429, message: 'Rate limited' } })),
    );
    await expect(
      callOpenRouterChat('sk-or-test', { systemPrompt: 's', userPrompt: 'u' }, embedded429),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 });

    // HTTP 400 rejecting reasoning retries once without reasoning field.
    const noReasoningFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Unsupported parameter: reasoning', { status: 400 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: 'meta-llama/llama-3.3-70b-instruct:free',
            choices: [{ finish_reason: 'stop', message: { content: '{"claims":[]}' } }],
          }),
        ),
      );
    const noReasonRes = await callOpenRouterChat(
      'sk-or-test',
      {
        systemPrompt: 's',
        userPrompt: 'u',
        model: 'meta-llama/llama-3.3-70b-instruct:free',
      },
      noReasoningFetch,
    );
    expect(noReasonRes.text).toBe('{"claims":[]}');
    const secondBody = JSON.parse(String(noReasoningFetch.mock.calls[1]?.[1]?.body)) as Record<
      string,
      unknown
    >;
    expect('reasoning' in secondBody).toBe(false);
  });

  it('parses remaining daily quota safely from /api/v1/key', async () => {
    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { free_model_daily_requests: { used: 12, limit: 50, remaining: 38 } },
        }),
      ),
    );
    expect(await fetchOpenRouterKeyQuota('sk-or-test', okFetch)).toEqual({
      used: 12,
      limit: 50,
      remaining: 38,
    });

    const badFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('err', { status: 500 }));
    expect(await fetchOpenRouterKeyQuota('sk-or-test', badFetch)).toBeNull();
  });
});
