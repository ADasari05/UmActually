import type { ProviderId } from '@/lib/types';

export interface LlmJsonRequest {
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  signal?: AbortSignal;
}

export interface LlmJsonResponse {
  text: string;
  providerUsed: ProviderId;
  modelUsed: string;
}

export type ProviderErrorCode =
  | 'RATE_LIMITED'
  | 'AUTH_ERROR'
  | 'INSUFFICIENT_FUNDS'
  | 'UNAVAILABLE'
  | 'NETWORK_ERROR';

export class ProviderError extends Error {
  readonly provider: ProviderId;
  readonly code: ProviderErrorCode;
  readonly status?: number;

  constructor(
    provider: ProviderId,
    code: ProviderErrorCode,
    message: string,
    status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.code = code;
    this.status = status;
  }
}

export function isRateLimitOrQuotaError(error: unknown): error is ProviderError {
  return (
    error instanceof ProviderError &&
    (error.code === 'RATE_LIMITED' || error.code === 'INSUFFICIENT_FUNDS')
  );
}
