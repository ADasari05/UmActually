import { createLogger } from '@/lib/debug/logger';
import { DEFAULT_MODELS } from '@/lib/storage/settings';
import {
  ProviderError,
  type GroundingSource,
  type LlmJsonRequest,
  type LlmJsonResponse,
} from './types';

export const GEMINI_PRESET_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] as const;
export const GEMINI_GROUNDING_MODEL = 'gemini-2.5-flash-lite';
export const GEMINI_TIMEOUT_MS = 28_000;
export const GEMINI_MAX_OUTPUT_TOKENS = 4096;
export const GEMINI_RETRY_DELAYS_MS = [1_000, 2_500] as const;

const TRANSIENT_STATUS_CODES: ReadonlySet<number> = new Set([500, 502, 503, 504]);

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(id);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const id = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

// Remember keys whose project rejects google_search (e.g. unbilled free tier limit: 0)
// so later blocks skip the wasted 429 round-trip during this worker session.
const groundingBlockedKeys = new Set<string>();

function getGeminiFailoverModel(model: string): string | null {
  if (model === 'gemini-3.5-flash-lite') return 'gemini-3.1-flash-lite';
  if (model === 'gemini-3.1-flash-lite') return 'gemini-3.5-flash-lite';
  return null;
}

export function resetGeminiGroundingCacheForTests(): void {
  groundingBlockedKeys.clear();
}

function extractGeminiErrorMessage(errorText: string): string {
  const trimmed = errorText.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: unknown } };
      if (typeof parsed.error?.message === 'string' && parsed.error.message.trim()) {
        return parsed.error.message.trim().slice(0, 200);
      }
    } catch {
      // Fall through to raw snippet.
    }
  }
  return trimmed.slice(0, 180);
}

interface GeminiGroundingChunk {
  web?: {
    uri?: unknown;
    title?: unknown;
  };
}

function extractGroundingSources(chunks: unknown): GroundingSource[] {
  if (!Array.isArray(chunks)) return [];
  const seen = new Set<string>();
  const sources: GroundingSource[] = [];

  for (const raw of chunks as GeminiGroundingChunk[]) {
    const uri = typeof raw?.web?.uri === 'string' ? raw.web.uri.trim() : '';
    if (!uri) continue;
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
    const normalized = parsed.toString();
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    const rawTitle = typeof raw?.web?.title === 'string' ? raw.web.title.trim() : '';
    const hostname = parsed.hostname.replace(/^www\./, '');
    sources.push({
      title: rawTitle || hostname,
      publisher: rawTitle || hostname,
      url: normalized,
    });
  }

  return sources;
}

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
  timeoutMs: number = GEMINI_TIMEOUT_MS,
  retryDelaysMs: readonly number[] = GEMINI_RETRY_DELAYS_MS,
): Promise<LlmJsonResponse> {
  const log = createLogger('provider');
  const trimmedKey = apiKey.trim();
  const primaryModel = request.model?.trim() || DEFAULT_MODELS.gemini;
  const failoverModel = getGeminiFailoverModel(primaryModel);
  let useWebSearch = Boolean(request.enableWebSearch) && !groundingBlockedKeys.has(trimmedKey);
  let activeModel = useWebSearch ? GEMINI_GROUNDING_MODEL : primaryModel;
  let groundingFallbackUsed = false;
  let failoverUsed = false;
  let transientRetries = 0;

  while (true) {
    const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(activeModel)}:generateContent`;
    const generationConfig: Record<string, unknown> = {
      temperature: 0.1,
      maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
    };
    if (!useWebSearch) {
      generationConfig.responseMimeType = 'application/json';
    }

    const bodyPayload: Record<string, unknown> = {
      system_instruction: {
        parts: [{ text: request.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: request.userPrompt }],
        },
      ],
      generationConfig,
    };
    if (useWebSearch) {
      bodyPayload.tools = [{ google_search: {} }];
    }

    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort();
    if (request.signal) {
      if (request.signal.aborted) {
        controller.abort();
      } else {
        request.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey.trim(),
        },
        body: JSON.stringify(bodyPayload),
      });
    } catch (err) {
      if (request.signal?.aborted) throw err;
      if (controller.signal.aborted) {
        throw new ProviderError('gemini', 'UNAVAILABLE', 'Google AI Studio request timed out.');
      }
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ProviderError(
        'gemini',
        'NETWORK_ERROR',
        err instanceof Error ? err.message : 'Network error calling Google AI Studio.',
      );
    } finally {
      clearTimeout(timeoutId);
      request.signal?.removeEventListener('abort', onExternalAbort);
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      const suffix = extractGeminiErrorMessage(errorText);
      // Fall back to primary model in JSON mode if grounding model is unsupported (400), retired (404), or quota-gated/exhausted (429).
      if (useWebSearch && !groundingFallbackUsed) {
        if (
          response.status === 429 ||
          response.status === 404 ||
          (response.status === 400 && /google_search|tool/i.test(suffix))
        ) {
          log.warn(
            'gemini_grounding_fallback',
            'Gemini google_search unavailable; falling back to JSON mode',
            {
              model: activeModel,
              fallbackModel: primaryModel,
              groundingDisabled: true,
              status: response.status,
              detail: suffix,
            },
          );
          groundingBlockedKeys.add(trimmedKey);
          activeModel = primaryModel;
          useWebSearch = false;
          groundingFallbackUsed = true;
          transientRetries = 0;
          continue;
        }
        if (TRANSIENT_STATUS_CODES.has(response.status)) {
          log.warn(
            'gemini_grounding_fallback',
            'Gemini google_search unavailable; falling back to JSON mode',
            {
              model: activeModel,
              fallbackModel: primaryModel,
              groundingDisabled: false,
              status: response.status,
              detail: suffix,
            },
          );
          activeModel = primaryModel;
          useWebSearch = false;
          groundingFallbackUsed = true;
          transientRetries = 0;
          continue;
        }
      }
      if (TRANSIENT_STATUS_CODES.has(response.status)) {
        if (!failoverUsed && transientRetries < retryDelaysMs.length) {
          const delayMs = retryDelaysMs[transientRetries]!;
          log.warn('gemini_retry', 'Transient Gemini 5xx error; retrying with backoff', {
            model: activeModel,
            status: response.status,
            attempt: transientRetries + 1,
            delayMs,
            detail: suffix,
          });
          await sleepWithSignal(delayMs, request.signal);
          transientRetries += 1;
          continue;
        }
        if (!failoverUsed && failoverModel) {
          log.warn('gemini_model_failover', 'Gemini model failed; failing over to sibling model', {
            from: activeModel,
            to: failoverModel,
            status: response.status,
            detail: suffix,
          });
          activeModel = failoverModel;
          failoverUsed = true;
          continue;
        }
      }
      if (response.status === 429) {
        if (!failoverUsed && failoverModel) {
          log.warn('gemini_model_failover', 'Gemini model failed; failing over to sibling model', {
            from: activeModel,
            to: failoverModel,
            status: response.status,
            detail: suffix,
          });
          activeModel = failoverModel;
          failoverUsed = true;
          continue;
        }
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
        groundingMetadata?: {
          groundingChunks?: unknown;
        };
      }>;
    };

    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const text = parts
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();

    if (!text) {
      if (useWebSearch && !groundingFallbackUsed) {
        log.warn(
          'gemini_grounding_fallback',
          'Gemini google_search unavailable; falling back to JSON mode',
          {
            model: activeModel,
            fallbackModel: primaryModel,
            groundingDisabled: false,
            status: 200,
            detail: 'empty response',
          },
        );
        activeModel = primaryModel;
        useWebSearch = false;
        groundingFallbackUsed = true;
        transientRetries = 0;
        continue;
      }
      if (!failoverUsed && failoverModel) {
        log.warn('gemini_model_failover', 'Gemini model failed; failing over to sibling model', {
          from: activeModel,
          to: failoverModel,
          status: 200,
          detail: 'empty response',
        });
        activeModel = failoverModel;
        failoverUsed = true;
        continue;
      }
      throw new ProviderError(
        'gemini',
        'UNAVAILABLE',
        'Google AI Studio returned an empty response.',
      );
    }

    const groundingSources = extractGroundingSources(candidate?.groundingMetadata?.groundingChunks);
    return {
      text,
      providerUsed: 'gemini',
      modelUsed: activeModel,
      ...(groundingSources.length > 0 ? { groundingSources } : {}),
    };
  }
}
