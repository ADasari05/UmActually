import { useState } from 'react';
import { sendRuntimeMessage } from '@/lib/messaging';
import { validateGeminiApiKey } from '@/lib/providers/gemini';
import { signInPuter } from '@/lib/providers/puter';
import { DEFAULT_MODELS, updateProviderSettings } from '@/lib/storage/settings';

export interface OnboardingGateProps {
  onConnected: () => void;
  validateGeminiKeyFn?: typeof validateGeminiApiKey;
  signInPuterFn?: typeof signInPuter;
}

export default function OnboardingGate({
  onConnected,
  validateGeminiKeyFn = validateGeminiApiKey,
  signInPuterFn = signInPuter,
}: OnboardingGateProps) {
  const [showGeminiForm, setShowGeminiForm] = useState(false);
  const [geminiKey, setGeminiKey] = useState('');
  const [busy, setBusy] = useState<'openrouter' | 'gemini' | 'puter' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleOpenRouter = async (): Promise<void> => {
    setBusy('openrouter');
    setError(null);
    try {
      const result = await sendRuntimeMessage({ type: 'CONNECT_OPENROUTER' });
      if (!result?.ok) {
        setError(result?.error || 'Could not connect OpenRouter.');
        return;
      }
      await sendRuntimeMessage({ type: 'SETTINGS_UPDATED' }).catch(() => {});
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OpenRouter sign-in failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleGeminiSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = geminiKey.trim();
    setBusy('gemini');
    setError(null);
    try {
      const validation = await validateGeminiKeyFn(trimmed);
      if (!validation.ok) {
        setError(validation.error || 'Invalid Google AI Studio API key.');
        return;
      }
      await updateProviderSettings((current) => ({
        ...current,
        activeProvider: 'gemini',
        gemini: {
          apiKey: trimmed,
          model: current.gemini?.model || DEFAULT_MODELS.gemini,
        },
      }));
      await sendRuntimeMessage({ type: 'SETTINGS_UPDATED' }).catch(() => {});
      setGeminiKey('');
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save API key.');
    } finally {
      setBusy(null);
    }
  };

  const handlePuter = async (): Promise<void> => {
    setBusy('puter');
    setError(null);
    try {
      const result = await signInPuterFn();
      if (!result.ok) {
        setError(result.error || 'Could not sign in to Puter.js.');
        return;
      }
      await updateProviderSettings((current) => ({
        ...current,
        activeProvider: 'puter',
        puter: {
          connected: true,
          model: current.puter?.model || DEFAULT_MODELS.puter,
        },
      }));
      await sendRuntimeMessage({ type: 'SETTINGS_UPDATED' }).catch(() => {});
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Puter.js sign-in failed.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-labelledby="onboarding-title"
      className="space-y-4 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900"
    >
      <div>
        <h2
          id="onboarding-title"
          className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
        >
          Connect a free AI provider
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          UmActually runs 100% locally in your browser with no backend server. Connect one free
          provider to start fact-checking this video.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 break-words dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
        >
          {error}
        </div>
      )}

      <div className="space-y-2.5">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleOpenRouter()}
          className="w-full rounded-lg bg-zinc-900 px-3 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
        >
          {busy === 'openrouter'
            ? 'Connecting OpenRouter…'
            : 'Connect with OpenRouter (Recommended — Free)'}
        </button>

        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handlePuter()}
          className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          {busy === 'puter' ? 'Connecting Puter.js…' : 'Connect with Puter.js'}
        </button>

        <button
          type="button"
          disabled={busy !== null}
          onClick={() => setShowGeminiForm((prev) => !prev)}
          className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Use Google AI Studio API Key
        </button>
      </div>

      {showGeminiForm && (
        <form
          onSubmit={(e) => void handleGeminiSubmit(e)}
          className="space-y-2 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-950"
        >
          <p className="text-xs text-zinc-600 dark:text-zinc-400">
            1. Create a free key at{' '}
            <a
              href="https://aistudio.google.com/app/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-zinc-900 dark:hover:text-zinc-200"
            >
              aistudio.google.com/app/apikey
            </a>
            . 2. Paste it below:
          </p>
          <input
            type="password"
            value={geminiKey}
            onChange={(e) => setGeminiKey(e.target.value)}
            placeholder="AIza..."
            aria-label="Google AI Studio API key"
            className="w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          <button
            type="submit"
            disabled={busy !== null}
            className="w-full rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
          >
            {busy === 'gemini' ? 'Validating key…' : 'Save & Connect Key'}
          </button>
        </form>
      )}

      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
        Keys are stored only in <code className="font-mono">chrome.storage.local</code>. Free AI
        tiers (Google AI Studio free tier and some OpenRouter <code className="font-mono">:free</code>{' '}
        hosts) may log prompts to improve models—only public YouTube transcript chunks are sent.
      </p>
    </section>
  );
}
