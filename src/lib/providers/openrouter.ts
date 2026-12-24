import { DEFAULT_MODELS, updateProviderSettings } from '@/lib/storage/settings';
import { ProviderError, type LlmJsonRequest, type LlmJsonResponse } from './types';

export const OPENROUTER_PRESET_MODELS = [
  'openrouter/free',
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
] as const;

export interface OpenRouterQuota {
  used: number;
  limit: number;
  remaining: number;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
}> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const codeVerifier = toBase64Url(randomBytes);

  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const codeChallenge = toBase64Url(new Uint8Array(digest));

  return { codeVerifier, codeChallenge };
}

export function buildOpenRouterAuthUrl(callbackUrl: string, codeChallenge: string): string {
  const url = new URL('https://openrouter.ai/auth');
  url.searchParams.set('callback_url', callbackUrl);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export function extractAuthCodeFromCallbackUrl(redirectUrl: string): string | null {
  try {
    const parsed = new URL(redirectUrl);
    const code = parsed.searchParams.get('code')?.trim();
    return code ? code : null;
  } catch {
    return null;
  }
}

export async function exchangeOpenRouterAuthCode(
  code: string,
  codeVerifier: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchImpl('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code,
      code_verifier: codeVerifier,
      code_challenge_method: 'S256',
    }),
  });

  if (!response.ok) {
    throw new ProviderError(
      'openrouter',
      'AUTH_ERROR',
      `OpenRouter key exchange failed (${response.status}).`,
      response.status,
    );
  }

  const data = (await response.json()) as { key?: unknown };
  if (typeof data.key !== 'string' || !data.key.trim()) {
    throw new ProviderError('openrouter', 'AUTH_ERROR', 'OpenRouter did not return an API key.');
  }
  return data.key.trim();
}

export async function connectOpenRouterPkce(
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const { codeVerifier, codeChallenge } = await generatePkcePair();
  const callbackUrl = browser.identity.getRedirectURL('openrouter');
  const authUrl = buildOpenRouterAuthUrl(callbackUrl, codeChallenge);

  const redirectUrl = await browser.identity.launchWebAuthFlow({
    url: authUrl,
    interactive: true,
  });

  if (!redirectUrl) {
    throw new ProviderError('openrouter', 'AUTH_ERROR', 'OpenRouter sign-in was cancelled.');
  }

  const code = extractAuthCodeFromCallbackUrl(redirectUrl);
  if (!code) {
    throw new ProviderError(
      'openrouter',
      'AUTH_ERROR',
      'OpenRouter did not return an authorization code.',
    );
  }

  const apiKey = await exchangeOpenRouterAuthCode(code, codeVerifier, fetchImpl);
  await updateProviderSettings((current) => ({
    ...current,
    activeProvider: 'openrouter',
    openrouter: {
      apiKey,
      model: current.openrouter?.model || DEFAULT_MODELS.openrouter,
    },
  }));

  return apiKey;
}

export async function fetchOpenRouterKeyQuota(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterQuota | null> {
  if (!apiKey.trim()) return null;
  try {
    const response = await fetchImpl('https://openrouter.ai/api/v1/key', {
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
    });
    if (!response.ok) return null;

    const json = (await response.json()) as {
      data?: {
        free_model_daily_requests?: {
          used?: unknown;
          limit?: unknown;
          remaining?: unknown;
        };
      };
    };

    const quota = json.data?.free_model_daily_requests;
    if (
      quota &&
      typeof quota.used === 'number' &&
      typeof quota.limit === 'number' &&
      typeof quota.remaining === 'number'
    ) {
      return { used: quota.used, limit: quota.limit, remaining: quota.remaining };
    }
    return null;
  } catch {
    return null;
  }
}

export async function callOpenRouterChat(
  apiKey: string,
  request: LlmJsonRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmJsonResponse> {
  const model = request.model?.trim() || DEFAULT_MODELS.openrouter;
  let response: Response;

  try {
    response = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal: request.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
        'X-Title': 'UmActually',
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt },
        ],
      }),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ProviderError(
      'openrouter',
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Network error calling OpenRouter.',
    );
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    const suffix = errorText.slice(0, 180).trim();
    if (response.status === 429) {
      throw new ProviderError(
        'openrouter',
        'RATE_LIMITED',
        suffix || 'OpenRouter free-tier rate limit reached.',
        429,
      );
    }
    if (response.status === 402) {
      throw new ProviderError(
        'openrouter',
        'INSUFFICIENT_FUNDS',
        suffix || 'OpenRouter account has insufficient credits.',
        402,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new ProviderError(
        'openrouter',
        'AUTH_ERROR',
        suffix || 'OpenRouter API key was rejected.',
        response.status,
      );
    }
    throw new ProviderError(
      'openrouter',
      'UNAVAILABLE',
      `OpenRouter error (${response.status})${suffix ? `: ${suffix}` : ''}`,
      response.status,
    );
  }

  const data = (await response.json()) as {
    model?: unknown;
    choices?: Array<{ message?: { content?: unknown } }>;
  };

  const content = data.choices?.[0]?.message?.content;
  const text = typeof content === 'string' ? content : '';
  if (!text.trim()) {
    throw new ProviderError('openrouter', 'UNAVAILABLE', 'OpenRouter returned an empty response.');
  }

  return {
    text,
    providerUsed: 'openrouter',
    modelUsed: typeof data.model === 'string' && data.model.trim() ? data.model.trim() : model,
  };
}
