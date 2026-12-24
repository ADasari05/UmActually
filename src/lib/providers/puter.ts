import type { PuterChatResult } from '@/lib/messaging';
import { DEFAULT_MODELS } from '@/lib/storage/settings';

export const PUTER_PRESET_MODELS = ['gemini-3.5-flash-lite', 'gpt-5.4-nano'] as const;

export interface PuterSdkLike {
  auth?: {
    signIn?: () => Promise<unknown>;
    signOut?: () => void | Promise<void>;
    isSignedIn?: () => boolean;
  };
  ai?: {
    chat?: (
      prompt: string | Array<{ role: string; content: string }>,
      options?: { model?: string; stream?: boolean },
    ) => Promise<unknown>;
    listModels?: () => Promise<unknown>;
  };
}

export interface PuterChatRequestPayload {
  model: string;
  systemPrompt: string;
  userPrompt: string;
}

async function loadPuterSdk(): Promise<PuterSdkLike> {
  try {
    const mod = (await import('@heyputer/puter.js')) as {
      puter?: PuterSdkLike;
      default?: PuterSdkLike;
    };
    const sdk = mod.puter ?? mod.default;
    if (!sdk) {
      throw new Error('Puter.js SDK export not found.');
    }
    return sdk;
  } catch (err) {
    throw new Error(
      err instanceof Error ? `Puter.js failed to load: ${err.message}` : 'Puter.js failed to load.',
    );
  }
}

function isInsufficientFundsError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return String(err).toLowerCase().includes('insufficient_funds');
  }
  const obj = err as { status?: unknown; code?: unknown; message?: unknown; error?: unknown };
  if (obj.status === 402 || obj.code === 402) return true;
  const text = `${String(obj.code ?? '')} ${String(obj.message ?? '')} ${String(obj.error ?? '')}`.toLowerCase();
  return text.includes('insufficient_funds') || text.includes('402');
}

function extractPuterText(response: unknown): string {
  if (typeof response === 'string') return response.trim();
  if (typeof response !== 'object' || response === null) return '';

  const rec = response as {
    message?: { content?: unknown };
    text?: unknown;
    toString?: () => string;
  };
  const content = rec.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('')
      .trim();
  }
  if (typeof rec.text === 'string') return rec.text.trim();
  return '';
}

export async function signInPuter(
  sdk?: PuterSdkLike,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const client = sdk ?? (await loadPuterSdk());
    if (typeof client.auth?.signIn !== 'function') {
      return { ok: false, error: 'Puter.js sign-in is unavailable in this environment.' };
    }
    await client.auth.signIn();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Puter.js sign-in was cancelled or failed.',
    };
  }
}

export async function signOutPuter(sdk?: PuterSdkLike): Promise<void> {
  try {
    const client = sdk ?? (await loadPuterSdk());
    await client.auth?.signOut?.();
  } catch {
    // Ignore Puter sign-out errors so local disconnect always completes cleanly.
  }
}

export async function listPuterModels(sdk?: PuterSdkLike): Promise<string[]> {
  try {
    const client = sdk ?? (await loadPuterSdk());
    if (typeof client.ai?.listModels !== 'function') {
      return [...PUTER_PRESET_MODELS];
    }
    const raw = await client.ai.listModels();
    if (!Array.isArray(raw)) {
      return [...PUTER_PRESET_MODELS];
    }
    const ids = raw
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim();
        if (typeof entry === 'object' && entry !== null && typeof (entry as { id?: unknown }).id === 'string') {
          return (entry as { id: string }).id.trim();
        }
        return '';
      })
      .filter((id) => id.length > 0);
    return ids.length > 0 ? Array.from(new Set([...PUTER_PRESET_MODELS, ...ids])) : [...PUTER_PRESET_MODELS];
  } catch {
    return [...PUTER_PRESET_MODELS];
  }
}

export async function runPuterChat(
  request: PuterChatRequestPayload,
  sdk?: PuterSdkLike,
): Promise<PuterChatResult> {
  let client: PuterSdkLike;
  try {
    client = sdk ?? (await loadPuterSdk());
  } catch (err) {
    return {
      ok: false,
      code: 'PUTER_UNAVAILABLE',
      detail: err instanceof Error ? err.message : 'Puter.js is unavailable.',
    };
  }

  if (typeof client.ai?.chat !== 'function') {
    return {
      ok: false,
      code: 'PUTER_UNAVAILABLE',
      detail: 'Puter.js chat API is unavailable.',
    };
  }

  const model = request.model.trim() || DEFAULT_MODELS.puter;
  try {
    const response = await client.ai.chat(
      [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
      { model, stream: false },
    );

    const text = extractPuterText(response);
    if (!text) {
      return {
        ok: false,
        code: 'PUTER_ERROR',
        detail: 'Puter.js returned an empty response.',
      };
    }
    return { ok: true, text };
  } catch (err) {
    if (isInsufficientFundsError(err)) {
      return {
        ok: false,
        code: 'PUTER_INSUFFICIENT_FUNDS',
        detail: 'Puter.js monthly free allowance exhausted (402 insufficient_funds).',
      };
    }
    return {
      ok: false,
      code: 'PUTER_ERROR',
      detail: err instanceof Error ? err.message : 'Puter.js request failed.',
    };
  }
}
