import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  OPENROUTER_FREE_FALLBACK_MODELS,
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

  it('disables reasoning, sends 3-model free fallback array, retries without response_format, and handles HTTP 200 errors', async () => {
    const retryFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: 'nvidia/nemotron-3.5-lightning:free',
            choices: [{ finish_reason: 'length', message: { content: '' } }],
            usage: { completion_tokens_details: { reasoning_tokens: 4096 } },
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

    const firstBody = JSON.parse(String(retryFetch.mock.calls[0]?.[1]?.body)) as {
      model: string;
      models?: string[];
      max_tokens: number;
      reasoning: { enabled: boolean };
      response_format?: unknown;
    };
    expect(firstBody.model).toBe(OPENROUTER_FREE_FALLBACK_MODELS[0]);
    expect(firstBody.models).toEqual([...OPENROUTER_FREE_FALLBACK_MODELS]);
    expect(firstBody.models?.length).toBeLessThanOrEqual(3);
    expect(firstBody.max_tokens).toBe(4096);
    expect(firstBody.reasoning).toEqual({ enabled: false });
    expect(firstBody.response_format).toEqual({ type: 'json_object' });
    expect(
      (retryFetch.mock.calls[0]?.[1]?.headers as Record<string, string>)['HTTP-Referer'],
    ).toBe('https://github.com/ADasari05/UmActually');

    const secondAttemptBody = JSON.parse(String(retryFetch.mock.calls[1]?.[1]?.body)) as Record<
      string,
      unknown
    >;
    expect(secondAttemptBody.model).toBe('openrouter/free');
    expect('models' in secondAttemptBody).toBe(false);
    expect('response_format' in secondAttemptBody).toBe(false);

    // When both attempts return empty, error exposes routed model and reasoning tokens.
    const bothEmpty = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            model: 'nvidia/nemotron-3.5-lightning:free',
            choices: [{ finish_reason: 'length', message: { content: '' } }],
            usage: { completion_tokens_details: { reasoning_tokens: 4096 } },
          }),
        ),
    );
    await expect(
      callOpenRouterChat('sk-or-test', { systemPrompt: 's', userPrompt: 'u' }, bothEmpty),
    ).rejects.toThrow(/nvidia\/nemotron-3\.5-lightning.*finish_reason=length.*reasoning_tokens=4096/);

    // HTTP 200 with embedded 429 error maps to RATE_LIMITED.
    const embedded429 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 429, message: 'Rate limited' } })),
    );
    await expect(
      callOpenRouterChat('sk-or-test', { systemPrompt: 's', userPrompt: 'u' }, embedded429),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 });

    // HTTP 400 rejecting reasoning and response_format retries cleanly without them.
    const noCompatFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Unsupported parameter: reasoning', { status: 400 }))
      .mockResolvedValueOnce(
        new Response('Unsupported parameter: response_format json_object', { status: 400 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: 'meta-llama/llama-3.3-70b-instruct:free',
            choices: [{ finish_reason: 'stop', message: { content: '{"claims":[]}' } }],
          }),
        ),
      );
    const noCompatRes = await callOpenRouterChat(
      'sk-or-test',
      {
        systemPrompt: 's',
        userPrompt: 'u',
        model: 'meta-llama/llama-3.3-70b-instruct:free',
      },
      noCompatFetch,
    );
    expect(noCompatRes.text).toBe('{"claims":[]}');
    const finalBody = JSON.parse(String(noCompatFetch.mock.calls[2]?.[1]?.body)) as Record<
      string,
      unknown
    >;
    expect('reasoning' in finalBody).toBe(false);
    expect('response_format' in finalBody).toBe(false);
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

  it('aborts hung requests on timeout and falls back, while preserving external AbortError', async () => {
    const timeoutThenOk = vi
      .fn<typeof fetch>()
      .mockImplementationOnce((_url, init) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      })
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: 'openrouter/free',
            choices: [{ finish_reason: 'stop', message: { content: '{"claims":[]}' } }],
          }),
        ),
      );

    const recovered = await callOpenRouterChat(
      'sk-or-test',
      { systemPrompt: 's', userPrompt: 'u', model: 'openrouter/free' },
      timeoutThenOk,
      25,
    );
    expect(timeoutThenOk).toHaveBeenCalledTimes(2);
    expect(recovered.text).toBe('{"claims":[]}');

    const externalAbort = new AbortController();
    externalAbort.abort();
    const abortedFetch = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(new DOMException('Cancelled', 'AbortError'));
        }
      });
    });

    await expect(
      callOpenRouterChat(
        'sk-or-test',
        { systemPrompt: 's', userPrompt: 'u', signal: externalAbort.signal },
        abortedFetch,
        500,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
