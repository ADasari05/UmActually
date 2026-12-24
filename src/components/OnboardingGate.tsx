import { useState } from 'react';
import ProviderTutorialView from '@/components/ProviderTutorialView';
import { sendRuntimeMessage } from '@/lib/messaging';
import { validateGeminiApiKey } from '@/lib/providers/gemini';
import { signInPuter } from '@/lib/providers/puter';
import { DEFAULT_MODELS, updateProviderSettings } from '@/lib/storage/settings';
import type { ProviderId } from '@/lib/types';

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
  const [tutorialProvider, setTutorialProvider] = useState<ProviderId | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openTutorial = (provider: ProviderId): void => {
    setError(null);
    setTutorialProvider(provider);
  };

  const handleOpenRouter = async (): Promise<void> => {
    setBusy(true);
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
      setBusy(false);
    }
  };

  const handleGeminiSubmit = async (apiKey: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const validation = await validateGeminiKeyFn(apiKey);
      if (!validation.ok) {
        setError(validation.error || 'Invalid Google AI Studio API key.');
        return;
      }
      await updateProviderSettings((current) => ({
        ...current,
        activeProvider: 'gemini',
        gemini: {
          apiKey,
          model: current.gemini?.model || DEFAULT_MODELS.gemini,
        },
      }));
      await sendRuntimeMessage({ type: 'SETTINGS_UPDATED' }).catch(() => {});
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save API key.');
    } finally {
      setBusy(false);
    }
  };

  const handlePuter = async (): Promise<void> => {
    setBusy(true);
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
      setBusy(false);
    }
  };

  if (tutorialProvider) {
    return (
      <ProviderTutorialView
        provider={tutorialProvider}
        busy={busy}
        error={error}
        onBack={() => {
          setError(null);
          setTutorialProvider(null);
        }}
        onProceed={() => {
          if (tutorialProvider === 'openrouter') void handleOpenRouter();
          else if (tutorialProvider === 'puter') void handlePuter();
        }}
        onSubmitGeminiKey={handleGeminiSubmit}
      />
    );
  }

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
          UmActually runs 100% locally in your browser with no backend server. Pick one free
          provider below — we will walk you through every step.
        </p>
      </div>

      <div className="space-y-2.5">
        <button
          type="button"
          onClick={() => openTutorial('openrouter')}
          className="w-full rounded-lg bg-zinc-900 px-3 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
        >
          Connect with OpenRouter (Recommended — Free)
        </button>

        <button
          type="button"
          onClick={() => openTutorial('puter')}
          className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Connect with Puter.js
        </button>

        <button
          type="button"
          onClick={() => openTutorial('gemini')}
          className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Use Google AI Studio API Key
        </button>
      </div>

      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
        Keys are stored only in <code className="font-mono">chrome.storage.local</code>. Free AI
        tiers (Google AI Studio free tier and some OpenRouter <code className="font-mono">:free</code>{' '}
        hosts) may log prompts to improve models—only public YouTube transcript chunks are sent.
      </p>
    </section>
  );
}
