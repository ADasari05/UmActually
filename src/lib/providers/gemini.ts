import { DEFAULT_MODELS } from '@/lib/storage/settings';
import { ProviderError, type LlmJsonRequest, type LlmJsonResponse } from './types';

export const GEMINI_PRESET_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] as const;

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export async function validateGeminiApiKey(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; error?: string }> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return { ok: false, error: 'Please paste your Google AI Studio API key.' };
  }

  try {
    const response = await fetchImpl(`${GEMINI_API_BASE}/${DEFAULT_MODELS.gemini}`, {
      method: 'GET',
      headers: { 'x-goog-api-key': trimmed },
    });

    if (response.ok) {
      return { ok: true };
    }

    if (response.status === 400 || response.status === 401 || response.status === 403) {
      return { ok: false, error: 'Google AI Studio rejected this API key.' };
    }

    if (response.status === 429) {
      return { ok: true };
    }

    return { ok: false, error: `Validation failed (${response.status}).` };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error validating Gemini API key.',
    };
  }
}

export async function callGeminiChat(
  apiKey: string,
  request: LlmJsonRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmJsonResponse> {
  const model = request.model?.trim() || DEFAULT_MODELS.gemini;
  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      signal: request.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey.trim(),
      },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: request.systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: request.userPrompt }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      }),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ProviderError(
      'gemini',
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Network error calling Google AI Studio.',
    );
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    const suffix = errorText.slice(0, 180).trim();
    if (response.status === 429) {
      throw new ProviderError(
        'gemini',
        'RATE_LIMITED',
        suffix || 'Google AI Studio free-tier rate limit reached.',
        429,
      );
    }
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw new ProviderError(
        'gemini',
        'AUTH_ERROR',
        suffix || 'Google AI Studio API key was rejected.',
        response.status,
      );
    }
    throw new ProviderError(
      'gemini',
      'UNAVAILABLE',
      `Google AI Studio error (${response.status})${suffix ? `: ${suffix}` : ''}`,
      response.status,
    );
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: unknown }>;
      };
    }>;
  };

  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim();

  if (!text) {
    throw new ProviderError('gemini', 'UNAVAILABLE', 'Google AI Studio returned an empty response.');
  }

  return {
    text,
    providerUsed: 'gemini',
    modelUsed: model,
  };
}
