import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { clearStoredLogs, getStoredLogs } from '@/lib/debug/logger';
import {
  callGeminiChat,
  resetGeminiGroundingCacheForTests,
  validateGeminiApiKey,
} from '@/lib/providers/gemini';

describe('Google AI Studio Gemini client', () => {
  beforeEach(() => {
    resetGeminiGroundingCacheForTests();
  });
  it('validates blank, accepted, and rejected API keys without exposing keys in the URL', async () => {
    expect(await validateGeminiApiKey('   ')).toEqual({
      ok: false,
      error: 'Please paste your Google AI Studio API key.',
    });

    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 200 }));
    expect(await validateGeminiApiKey('AIza-good', okFetch)).toEqual({ ok: true });
    const calledUrl = String(okFetch.mock.calls[0]?.[0]);
    const calledInit = okFetch.mock.calls[0]?.[1];
    expect(calledUrl).not.toContain('AIza-good');
    expect(calledInit?.headers).toEqual({ 'x-goog-api-key': 'AIza-good' });

    const badFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('denied', { status: 403 }));
    const rejected = await validateGeminiApiKey('AIza-bad', badFetch);
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toMatch(/rejected/i);
  });

  it('calls generateContent in JSON mode using header auth and maps 429/403 errors', async () => {
    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
        }),
      ),
    );

    const result = await callGeminiChat(
      'AIza-good',
      { systemPrompt: 'System rules', userPrompt: 'Verify claim' },
      okFetch,
    );
    expect(result).toEqual({
      text: '{"verdicts":[]}',
      providerUsed: 'gemini',
      modelUsed: 'gemini-3.5-flash-lite',
    });

    const [url, init] = okFetch.mock.calls[0]!;
    expect(String(url)).toContain('/models/gemini-3.5-flash-lite:generateContent');
    expect(String(url)).not.toContain('AIza-good');
    const body = JSON.parse(String(init?.body)) as {
      generationConfig: { responseMimeType: string; maxOutputTokens: number };
      system_instruction: { parts: Array<{ text: string }> };
    };
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.maxOutputTokens).toBe(4096);
    expect(body.system_instruction.parts[0]?.text).toBe('System rules');

    const rateFetch = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(new Response('quota', { status: 429 })));
    await expect(
      callGeminiChat('AIza-good', { systemPrompt: 's', userPrompt: 'u' }, rateFetch),
    ).rejects.toMatchObject({ provider: 'gemini', code: 'RATE_LIMITED', status: 429 });

    const authFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('bad key', { status: 403 }));
    await expect(
      callGeminiChat('AIza-bad', { systemPrompt: 's', userPrompt: 'u' }, authFetch),
    ).rejects.toMatchObject({ provider: 'gemini', code: 'AUTH_ERROR', status: 403 });
  });

  it('enables Google Search grounding, extracts valid groundingSources, falls back on 400, and times out cleanly', async () => {
    const groundedFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: '{"verdicts":[]}' }] },
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: 'https://www.reuters.com/trade-truce', title: 'Reuters' } },
                  { web: { uri: 'javascript:alert(1)', title: 'Bad Scheme' } },
                  { web: { uri: 'https://www.reuters.com/trade-truce', title: 'Duplicate' } },
                ],
              },
            },
          ],
        }),
      ),
    );

    const groundedRes = await callGeminiChat(
      'AIza-good',
      { systemPrompt: 'sys', userPrompt: 'usr', enableWebSearch: true },
      groundedFetch,
    );
    expect(String(groundedFetch.mock.calls[0]?.[0])).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(groundedRes.modelUsed).toBe('gemini-3.5-flash-lite');
    const sentBody = JSON.parse(String(groundedFetch.mock.calls[0]?.[1]?.body)) as {
      tools?: unknown;
      generationConfig: Record<string, unknown>;
    };
    expect(sentBody.tools).toEqual([{ google_search: {} }]);
    expect('responseMimeType' in sentBody.generationConfig).toBe(false);
    expect(groundedRes.groundingSources).toEqual([
      {
        title: 'Reuters',
        publisher: 'Reuters',
        url: 'https://www.reuters.com/trade-truce',
      },
    ]);

    // Falls back to primary model JSON mode without tools if model rejects google_search tool.
    const fallbackFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('google_search tool not supported', { status: 400 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
          }),
        ),
      );
    const fallbackRes = await callGeminiChat(
      'AIza-good',
      { systemPrompt: 'sys', userPrompt: 'usr', enableWebSearch: true },
      fallbackFetch,
    );
    expect(fallbackRes.text).toBe('{"verdicts":[]}');
    expect(fallbackRes.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(String(fallbackFetch.mock.calls[1]?.[0])).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );
    const secondBody = JSON.parse(String(fallbackFetch.mock.calls[1]?.[1]?.body)) as {
      tools?: unknown;
      generationConfig: { responseMimeType?: string };
    };
    expect('tools' in secondBody).toBe(false);
    expect(secondBody.generationConfig.responseMimeType).toBe('application/json');

    // 404 on retired grounding model falls back and remembers the blocked key.
    const retiredFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
          }),
        ),
      );
    const retiredRes = await callGeminiChat(
      'AIza-404-key',
      { systemPrompt: 'sys', userPrompt: 'usr', enableWebSearch: true },
      retiredFetch,
    );
    expect(retiredRes.modelUsed).toBe('gemini-3.5-flash-lite');
    await callGeminiChat(
      'AIza-404-key',
      { systemPrompt: 'sys', userPrompt: 'usr2', enableWebSearch: true },
      retiredFetch,
    );
    expect(String(retiredFetch.mock.calls[2]?.[0])).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );

    // Transient 503 on grounding model falls back WITHOUT blocking grounding for future calls.
    const transientGroundingFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('high demand', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
          }),
        ),
      );
    const transientRes = await callGeminiChat(
      'AIza-transient-grounding',
      { systemPrompt: 'sys', userPrompt: 'usr', enableWebSearch: true },
      transientGroundingFetch,
    );
    expect(transientRes.modelUsed).toBe('gemini-3.5-flash-lite');
    const nextRes = await callGeminiChat(
      'AIza-transient-grounding',
      { systemPrompt: 'sys', userPrompt: 'usr2', enableWebSearch: true },
      transientGroundingFetch,
    );
    expect(nextRes.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(String(transientGroundingFetch.mock.calls[2]?.[0])).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );
    const nextBody = JSON.parse(String(transientGroundingFetch.mock.calls[2]?.[1]?.body)) as {
      tools?: unknown;
    };
    expect(nextBody.tools).toEqual([{ google_search: {} }]);

    // Aborts hung requests on timeout.
    const hungFetch = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    await expect(
      callGeminiChat('AIza-good', { systemPrompt: 's', userPrompt: 'u' }, hungFetch, 20),
    ).rejects.toMatchObject({ provider: 'gemini', code: 'UNAVAILABLE' });
  });

  it('falls back to JSON mode when google_search returns 429 and remembers the blocked key, while surfacing clean JSON errors', async () => {
    const quotaThenOk = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 429,
              message: 'You exceeded your current quota, please check your plan and billing details.',
            },
          }),
          { status: 429 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
          }),
        ),
      );

    const first = await callGeminiChat(
      'AIza-free-tier',
      { systemPrompt: 's', userPrompt: 'u', enableWebSearch: true },
      quotaThenOk,
    );
    expect(first.text).toBe('{"verdicts":[]}');
    expect(first.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(String(quotaThenOk.mock.calls[0]?.[0])).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(String(quotaThenOk.mock.calls[1]?.[0])).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );
    const retryBody = JSON.parse(String(quotaThenOk.mock.calls[1]?.[1]?.body)) as {
      tools?: unknown;
      generationConfig: { responseMimeType?: string };
    };
    expect('tools' in retryBody).toBe(false);
    expect(retryBody.generationConfig.responseMimeType).toBe('application/json');

    // Subsequent Stage B call for the same key skips google_search immediately (1 fetch, no 429).
    await callGeminiChat(
      'AIza-free-tier',
      { systemPrompt: 's', userPrompt: 'u2', enableWebSearch: true },
      quotaThenOk,
    );
    expect(quotaThenOk).toHaveBeenCalledTimes(3);
    expect(String(quotaThenOk.mock.calls[2]?.[0])).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );
    const thirdBody = JSON.parse(String(quotaThenOk.mock.calls[2]?.[1]?.body)) as {
      tools?: unknown;
    };
    expect('tools' in thirdBody).toBe(false);

    // Genuine 429 without grounding fails over once and then throws RATE_LIMITED with clean parsed message.
    const real429 = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: 429, message: 'Rate limit exceeded.' } }),
          { status: 429 },
        ),
      ),
    );
    await expect(
      callGeminiChat('AIza-free-tier', { systemPrompt: 's', userPrompt: 'u' }, real429),
    ).rejects.toMatchObject({
      provider: 'gemini',
      code: 'RATE_LIMITED',
      message: 'Rate limit exceeded.',
    });
    expect(real429).toHaveBeenCalledTimes(2);
  });

  it('retries transient 5xx responses with backoff and combines cleanly with grounding fallback', async () => {
    const okBody = JSON.stringify({
      candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
    });

    // 503 -> 502 -> 200 recovers in 3 calls.
    const recoverFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('high demand', { status: 503 }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response(okBody, { status: 200 }));
    const recovered = await callGeminiChat(
      'AIza-retry',
      { systemPrompt: 's', userPrompt: 'u' },
      recoverFetch,
      28_000,
      [0, 0],
    );
    expect(recovered.text).toBe('{"verdicts":[]}');
    expect(recoverFetch).toHaveBeenCalledTimes(3);

    // Persistent 503 stops after 2 retries + 1 sibling failover (4 calls total) with clean message.
    const overloadedFetch = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: {
              code: 503,
              message: 'This model is currently experiencing high demand.',
            },
          }),
          { status: 503 },
        ),
      ),
    );
    await expect(
      callGeminiChat(
        'AIza-retry',
        { systemPrompt: 's', userPrompt: 'u' },
        overloadedFetch,
        28_000,
        [0, 0],
      ),
    ).rejects.toMatchObject({
      provider: 'gemini',
      code: 'UNAVAILABLE',
      status: 503,
      message: expect.stringContaining('high demand'),
    });
    expect(overloadedFetch).toHaveBeenCalledTimes(4);

    // 429 grounding fallback followed by transient 503 -> 200 still succeeds.
    const comboFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('quota', { status: 429 }))
      .mockResolvedValueOnce(new Response('overloaded', { status: 503 }))
      .mockResolvedValueOnce(new Response(okBody, { status: 200 }));
    const comboRes = await callGeminiChat(
      'AIza-combo',
      { systemPrompt: 's', userPrompt: 'u', enableWebSearch: true },
      comboFetch,
      28_000,
      [0, 0],
    );
    expect(comboRes.text).toBe('{"verdicts":[]}');
    expect(comboFetch).toHaveBeenCalledTimes(3);
  });

  it('fails over between gemini-3.5-flash-lite and gemini-3.1-flash-lite on 429, persistent 5xx, and empty text, but never on auth or custom models', async () => {
    const okBody = JSON.stringify({
      candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
    });

    // 429 on 3.5 fails over immediately to 3.1.
    const fail35to31 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('quota', { status: 429 }))
      .mockResolvedValueOnce(new Response(okBody, { status: 200 }));
    const res31 = await callGeminiChat(
      'AIza-fo',
      { systemPrompt: 's', userPrompt: 'u', model: 'gemini-3.5-flash-lite' },
      fail35to31,
    );
    expect(res31.modelUsed).toBe('gemini-3.1-flash-lite');
    expect(String(fail35to31.mock.calls[0]?.[0])).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(String(fail35to31.mock.calls[1]?.[0])).toContain(
      '/models/gemini-3.1-flash-lite:generateContent',
    );

    // 429 on 3.1 fails over immediately to 3.5.
    const fail31to35 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('quota', { status: 429 }))
      .mockResolvedValueOnce(new Response(okBody, { status: 200 }));
    const res35 = await callGeminiChat(
      'AIza-fo',
      { systemPrompt: 's', userPrompt: 'u', model: 'gemini-3.1-flash-lite' },
      fail31to35,
    );
    expect(res35.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(String(fail31to35.mock.calls[1]?.[0])).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );

    // Persistent 503 on 3.5 retries twice then succeeds on 3.1 failover.
    const retryThenFailover = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('overloaded', { status: 503 }))
      .mockResolvedValueOnce(new Response('overloaded', { status: 503 }))
      .mockResolvedValueOnce(new Response('overloaded', { status: 503 }))
      .mockResolvedValueOnce(new Response(okBody, { status: 200 }));
    const res503 = await callGeminiChat(
      'AIza-fo',
      { systemPrompt: 's', userPrompt: 'u' },
      retryThenFailover,
      28_000,
      [0, 0],
    );
    expect(res503.modelUsed).toBe('gemini-3.1-flash-lite');
    expect(retryThenFailover).toHaveBeenCalledTimes(4);

    // Empty response on 3.5 fails over once to 3.1.
    const emptyThenOk = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(okBody, { status: 200 }));
    const resEmpty = await callGeminiChat(
      'AIza-fo',
      { systemPrompt: 's', userPrompt: 'u' },
      emptyThenOk,
    );
    expect(resEmpty.modelUsed).toBe('gemini-3.1-flash-lite');
    expect(emptyThenOk).toHaveBeenCalledTimes(2);

    // 403 auth error does NOT fail over.
    const authFail = vi.fn<typeof fetch>().mockResolvedValue(new Response('forbidden', { status: 403 }));
    await expect(
      callGeminiChat('AIza-bad', { systemPrompt: 's', userPrompt: 'u' }, authFail),
    ).rejects.toMatchObject({ provider: 'gemini', code: 'AUTH_ERROR', status: 403 });
    expect(authFail).toHaveBeenCalledTimes(1);

    // Custom model ID does NOT fail over on 429.
    const customFail = vi.fn<typeof fetch>().mockResolvedValue(new Response('quota', { status: 429 }));
    await expect(
      callGeminiChat(
        'AIza-fo',
        { systemPrompt: 's', userPrompt: 'u', model: 'gemini-custom-test' },
        customFail,
      ),
    ).rejects.toMatchObject({ provider: 'gemini', code: 'RATE_LIMITED', status: 429 });
    expect(customFail).toHaveBeenCalledTimes(1);
  });

  it('records gemini_grounding_fallback, gemini_retry, and gemini_model_failover events in dev logs', async () => {
    fakeBrowser.reset();
    await clearStoredLogs();

    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('quota limited', { status: 429 }))
      .mockResolvedValueOnce(new Response('high demand', { status: 503 }))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }],
          }),
          { status: 200 },
        ),
      );

    await callGeminiChat(
      'AIza-log-test',
      { systemPrompt: 's', userPrompt: 'u', enableWebSearch: true },
      fetchImpl,
      28_000,
      [0, 0],
    );

    await new Promise((r) => setTimeout(r, 10));
    const logs = await getStoredLogs();
    expect(logs.find((e) => e.event === 'gemini_grounding_fallback')?.data).toMatchObject({
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-3.5-flash-lite',
      groundingDisabled: true,
      status: 429,
    });
    expect(logs.find((e) => e.event === 'gemini_retry')?.data).toMatchObject({
      model: 'gemini-3.5-flash-lite',
      status: 503,
      attempt: 1,
      delayMs: 0,
    });
    expect(logs.find((e) => e.event === 'gemini_model_failover')?.data).toMatchObject({
      from: 'gemini-3.5-flash-lite',
      to: 'gemini-3.1-flash-lite',
      status: 429,
    });
  });
});
