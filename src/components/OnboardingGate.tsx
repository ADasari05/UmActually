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
      className="space-y-5 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-[#212121]"
    >
      <div className="space-y-1.5">
        <h2
          id="onboarding-title"
          className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100"
        >
          Connect a free AI provider
        </h2>
        <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          UmActually runs in your browser with no developer server. Choose a free provider below —
          each option includes a step-by-step walkthrough.
        </p>
      </div>

      <div className="space-y-2">
        <button
          type="button"
          onClick={() => openTutorial('gemini')}
          className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-zinc-900 px-3.5 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
        >
          Set up Google AI Studio (Recommended — Free)
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            fill="none"
            className="h-3.5 w-3.5 shrink-0"
          >
            <path
              d="M6 3.5L10.5 8L6 12.5"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          Free with your Google account — fast with a generous daily limit, no credit card needed
          (uses live Google Search automatically if enabled on your account).
        </p>
      </div>

      <div className="space-y-2.5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
          Other free options (optional)
        </p>

        <button
          type="button"
          onClick={() => openTutorial('openrouter')}
          className="flex min-h-9 w-full items-center justify-between rounded-lg border border-zinc-300 bg-white px-3 py-2 text-left text-sm font-medium text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <span>Connect with OpenRouter</span>
          <span className="text-xs font-normal text-zinc-600 dark:text-zinc-400">
            Browser sign-in
          </span>
        </button>

        <button
          type="button"
          onClick={() => openTutorial('puter')}
          className="flex min-h-9 w-full items-center justify-between rounded-lg border border-zinc-300 bg-white px-3 py-2 text-left text-sm font-medium text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <span>Connect with Puter.js</span>
          <span className="text-xs font-normal text-zinc-600 dark:text-zinc-400">
            Quick sign-in
          </span>
        </button>
      </div>

      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
        Your API keys are saved only in this browser on your computer. Free AI tiers may log
        prompts to improve models; only video titles and caption chunks are sent when you check a
        video.
      </p>
    </section>
  );
}
