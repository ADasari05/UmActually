import { describe, expect, it, vi } from 'vitest';
import { callGeminiChat, validateGeminiApiKey } from '@/lib/providers/gemini';

describe('Google AI Studio Gemini client', () => {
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
      generationConfig: { responseMimeType: string };
      system_instruction: { parts: Array<{ text: string }> };
    };
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.system_instruction.parts[0]?.text).toBe('System rules');

    const rateFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('quota', { status: 429 }));
    await expect(
      callGeminiChat('AIza-good', { systemPrompt: 's', userPrompt: 'u' }, rateFetch),
    ).rejects.toMatchObject({ provider: 'gemini', code: 'RATE_LIMITED', status: 429 });

    const authFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('bad key', { status: 403 }));
    await expect(
      callGeminiChat('AIza-bad', { systemPrompt: 's', userPrompt: 'u' }, authFetch),
    ).rejects.toMatchObject({ provider: 'gemini', code: 'AUTH_ERROR', status: 403 });
  });
});
