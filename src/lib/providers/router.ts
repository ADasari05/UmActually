import { createLogger } from '@/lib/debug/logger';
import type { PuterChatResult } from '@/lib/messaging';
import { DEFAULT_MODELS, getProviderSettings } from '@/lib/storage/settings';
import type { ProviderSettings } from '@/lib/types';
import { callGeminiChat } from './gemini';
import { callOpenRouterChat } from './openrouter';
import { ProviderError, type LlmJsonRequest, type LlmJsonResponse } from './types';

export interface ActiveProviderDeps {
  getSettings?: () => Promise<ProviderSettings>;
  openRouterChat?: typeof callOpenRouterChat;
  geminiChat?: typeof callGeminiChat;
  sendPuterRequest?: (payload: {
    model: string;
    systemPrompt: string;
    userPrompt: string;
  }) => Promise<PuterChatResult | undefined>;
}

async function defaultSendPuterRequest(payload: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
}): Promise<PuterChatResult | undefined> {
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    return (await browser.runtime.sendMessage({
      type: 'PUTER_CHAT_REQUEST',
      requestId,
      model: payload.model,
      systemPrompt: payload.systemPrompt,
      userPrompt: payload.userPrompt,
    })) as PuterChatResult | undefined;
  } catch {
    return undefined;
  }
}

export async function callActiveProvider(
  request: LlmJsonRequest,
  deps: ActiveProviderDeps = {},
): Promise<LlmJsonResponse> {
  const log = createLogger('provider');
  const settings = await (deps.getSettings ?? getProviderSettings)();
  const active = settings.activeProvider;

  if (!active) {
    log.warn('provider_missing', 'No active AI provider configured');
    throw new ProviderError(
      'openrouter',
      'AUTH_ERROR',
      'No AI provider connected. Connect one in Settings to start fact-checking.',
    );
  }

  // Strictly route to the manually selected provider with no silent failover.
  if (active === 'openrouter') {
    const apiKey = settings.openrouter?.apiKey?.trim();
    if (!apiKey) {
      throw new ProviderError('openrouter', 'AUTH_ERROR', 'OpenRouter is not connected.');
    }
    const model = request.model?.trim() || settings.openrouter?.model || DEFAULT_MODELS.openrouter;
    log.info('provider_call', 'Calling OpenRouter', { provider: 'openrouter', model });
    try {
      return await (deps.openRouterChat ?? callOpenRouterChat)(apiKey, { ...request, model });
    } catch (err) {
      log.error('provider_error', err instanceof Error ? err.message : String(err), {
        provider: 'openrouter',
        model,
        code: err instanceof ProviderError ? err.code : 'UNKNOWN',
        status: err instanceof ProviderError ? err.status : undefined,
      });
      throw err;
    }
  }

  if (active === 'gemini') {
    const apiKey = settings.gemini?.apiKey?.trim();
    if (!apiKey) {
      throw new ProviderError('gemini', 'AUTH_ERROR', 'Google AI Studio is not connected.');
    }
    const model = request.model?.trim() || settings.gemini?.model || DEFAULT_MODELS.gemini;
    log.info('provider_call', 'Calling Google AI Studio', { provider: 'gemini', model });
    try {
      return await (deps.geminiChat ?? callGeminiChat)(apiKey, { ...request, model });
    } catch (err) {
      log.error('provider_error', err instanceof Error ? err.message : String(err), {
        provider: 'gemini',
        model,
        code: err instanceof ProviderError ? err.code : 'UNKNOWN',
        status: err instanceof ProviderError ? err.status : undefined,
      });
      throw err;
    }
  }

  if (!settings.puter?.connected) {
    throw new ProviderError('puter', 'AUTH_ERROR', 'Puter.js is not connected.');
  }

  const model = request.model?.trim() || settings.puter.model || DEFAULT_MODELS.puter;
  log.info('provider_call', 'Delegating request to Puter.js in Side Panel', {
    provider: 'puter',
    model,
  });
  const result = await (deps.sendPuterRequest ?? defaultSendPuterRequest)({
    model,
    systemPrompt: request.systemPrompt,
    userPrompt: request.userPrompt,
  });

  if (!result) {
    log.warn('provider_error', 'Puter.js unavailable (Side Panel closed)', {
      provider: 'puter',
      model,
      code: 'UNAVAILABLE',
    });
    throw new ProviderError(
      'puter',
      'UNAVAILABLE',
      'Keep the UmActually Side Panel open while using Puter.js.',
    );
  }

  if (!result.ok) {
    log.error('provider_error', result.detail, {
      provider: 'puter',
      model,
      code: result.code,
    });
    if (result.code === 'PUTER_INSUFFICIENT_FUNDS') {
      throw new ProviderError('puter', 'INSUFFICIENT_FUNDS', result.detail, 402);
    }
    if (result.code === 'PUTER_UNAVAILABLE') {
      throw new ProviderError('puter', 'UNAVAILABLE', result.detail);
    }
    throw new ProviderError('puter', 'UNAVAILABLE', result.detail);
  }

  return {
    text: result.text,
    providerUsed: 'puter',
    modelUsed: model,
  };
}
