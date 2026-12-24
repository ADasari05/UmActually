import { DEFAULT_MODELS, updateProviderSettings } from '@/lib/storage/settings';
import { ProviderError, type LlmJsonRequest, type LlmJsonResponse } from './types';

export const OPENROUTER_PRESET_MODELS = [
  'openrouter/free',
  'nvidia/nemotron-3.5-super-vl:free',
  'meta-llama/llama-3.3-70b-instruct:free',
] as const;

const OPENROUTER_REFERER = 'https://github.com/ADasari05/UmActually';
const OPENROUTER_MAX_TOKENS = 2048;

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

function extractChoiceText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (
        typeof part === 'object' &&
        part !== null &&
        typeof (part as { text?: unknown }).text === 'string'
      ) {
        return (part as { text: string }).text;
      }
      return '';
    })
    .join('')
    .trim();
}

function mapHttpError(status: number, suffix: string): ProviderError {
  if (status === 429) {
    return new ProviderError(
      'openrouter',
      'RATE_LIMITED',
      suffix || 'OpenRouter free-tier rate limit reached.',
      429,
    );
  }
  if (status === 402) {
    return new ProviderError(
      'openrouter',
      'INSUFFICIENT_FUNDS',
      suffix || 'OpenRouter account has insufficient credits.',
      402,
    );
  }
  if (status === 401 || status === 403) {
    return new ProviderError(
      'openrouter',
      'AUTH_ERROR',
      suffix || 'OpenRouter API key was rejected.',
      status,
    );
  }
  return new ProviderError(
    'openrouter',
    'UNAVAILABLE',
    `OpenRouter error (${status})${suffix ? `: ${suffix}` : ''}`,
    status,
  );
}

interface OpenRouterCompletionPayload {
  model?: unknown;
  error?: { code?: unknown; message?: unknown };
  usage?: {
    completion_tokens_details?: { reasoning_tokens?: unknown };
  };
  choices?: Array<{
    finish_reason?: unknown;
    message?: {
      content?: unknown;
      reasoning?: unknown;
    };
  }>;
}

export async function callOpenRouterChat(
  apiKey: string,
  request: LlmJsonRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmJsonResponse> {
  const model = request.model?.trim() || DEFAULT_MODELS.openrouter;
  const maxAttempts = model === 'openrouter/free' ? 2 : 1;
  let includeReasoningCap = true;
  let lastError: ProviderError | null = null;

  for (let attempt = 1; attempt <= maxAttempts + 1; attempt += 1) {
    const bodyPayload: Record<string, unknown> = {
      model,
      temperature: 0.1,
      max_tokens: OPENROUTER_MAX_TOKENS,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
    };
    if (includeReasoningCap) {
      // Prevent small reasoning models from spending the entire output cap thinking.
      bodyPayload.reasoning = { effort: 'low' };
    }

    let response: Response;
    try {
      response = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        signal: request.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
          'HTTP-Referer': OPENROUTER_REFERER,
          'X-Title': 'UmActually',
        },
        body: JSON.stringify(bodyPayload),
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

      if (response.status === 400 && includeReasoningCap && /reasoning/i.test(suffix)) {
        includeReasoningCap = false;
        continue;
      }

      const mapped = mapHttpError(response.status, suffix);
      if (attempt < maxAttempts && response.status >= 500) {
        lastError = mapped;
        continue;
      }
      throw mapped;
    }

    const data = (await response.json()) as OpenRouterCompletionPayload;
    const routedModel =
      typeof data.model === 'string' && data.model.trim() ? data.model.trim() : model;

    // OpenRouter can return an embedded error object inside HTTP 200 responses.
    if (data.error) {
      const codeNum = typeof data.error.code === 'number' ? data.error.code : 502;
      const errMsg =
        typeof data.error.message === 'string'
          ? data.error.message
          : 'OpenRouter upstream error.';
      const mapped = mapHttpError(codeNum, errMsg);
      if (attempt < maxAttempts && mapped.code === 'UNAVAILABLE') {
        lastError = mapped;
        continue;
      }
      throw mapped;
    }

    const choice = data.choices?.[0];
    const text = extractChoiceText(choice?.message?.content);
    const finishReason =
      typeof choice?.finish_reason === 'string' ? choice.finish_reason : 'unknown';
    const reasoningTokens =
      typeof data.usage?.completion_tokens_details?.reasoning_tokens === 'number'
        ? data.usage.completion_tokens_details.reasoning_tokens
        : undefined;

    if (!text) {
      const details = [
        `model=${routedModel}`,
        `finish_reason=${finishReason}`,
        reasoningTokens !== undefined ? `reasoning_tokens=${reasoningTokens}` : null,
      ]
        .filter(Boolean)
        .join(', ');

      lastError = new ProviderError(
        'openrouter',
        'UNAVAILABLE',
        `OpenRouter returned an empty response (${details}).`,
      );
      if (attempt < maxAttempts) {
        continue;
      }
      throw lastError;
    }

    return {
      text,
      providerUsed: 'openrouter',
      modelUsed: routedModel,
    };
  }

  throw (
    lastError ??
    new ProviderError('openrouter', 'UNAVAILABLE', 'OpenRouter returned an empty response.')
  );
}
