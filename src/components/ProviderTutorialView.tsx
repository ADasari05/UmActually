import { useEffect, useState } from 'react';
import type { ProviderId } from '@/lib/types';

export interface ProviderTutorialViewProps {
  provider: ProviderId;
  busy?: boolean;
  error?: string | null;
  onBack: () => void;
  onProceed: () => void;
  onSubmitGeminiKey?: (apiKey: string) => Promise<void>;
}

interface TutorialStep {
  title: string;
  description: string;
  mockUrl: string;
  mockHeading: string;
  mockButtonLabel: string;
  mockHint: string;
}

interface ProviderTutorialConfig {
  name: string;
  tagline: string;
  ctaLabel: string;
  busyLabel: string;
  accountUrl?: string;
  steps: readonly [TutorialStep, TutorialStep, TutorialStep];
}

export const PROVIDER_TUTORIALS: Record<ProviderId, ProviderTutorialConfig> = {
  openrouter: {
    name: 'OpenRouter',
    tagline: 'Free account · No credit card required',
    ctaLabel: 'Go to OpenRouter & Connect',
    busyLabel: 'Opening OpenRouter…',
    steps: [
      {
        title: 'Create a free account',
        description:
          'When you click the button below, a small OpenRouter window opens. Sign in with Google or email — you do not need to add a credit card.',
        mockUrl: 'openrouter.ai/auth',
        mockHeading: 'Sign in to OpenRouter',
        mockButtonLabel: 'Continue with Google',
        mockHint: 'Pick your normal email account',
      },
      {
        title: 'Click Authorize',
        description:
          'OpenRouter asks if UmActually may use your free account to check YouTube claims. Click the Authorize button to allow it.',
        mockUrl: 'openrouter.ai/auth',
        mockHeading: 'Connect UmActually?',
        mockButtonLabel: 'Authorize',
        mockHint: 'One click — no password shared',
      },
      {
        title: 'You are all set',
        description:
          'The sign-in window closes automatically and UmActually starts checking English-captioned YouTube videos right away.',
        mockUrl: 'youtube.com/watch',
        mockHeading: 'Connected to OpenRouter',
        mockButtonLabel: 'Fact-checking ready',
        mockHint: 'Colors appear on the video bar',
      },
    ],
  },
  gemini: {
    name: 'Google AI Studio',
    tagline: 'Free with your Google account · Generous daily limit',
    ctaLabel: 'Open Google AI Studio Account Page',
    busyLabel: 'Checking your key…',
    accountUrl: 'https://aistudio.google.com/app/apikey',
    steps: [
      {
        title: 'Open Google AI Studio',
        description:
          'Click the button below to open Google AI Studio in a new tab. Sign in with your regular Google account if asked.',
        mockUrl: 'aistudio.google.com',
        mockHeading: 'Welcome to AI Studio',
        mockButtonLabel: 'Sign in with Google',
        mockHint: 'Uses your existing Google login',
      },
      {
        title: 'Create and copy your free key',
        description:
          'Click "Create API key", then click the Copy button next to the new code that appears on screen. It starts with "AIza".',
        mockUrl: 'aistudio.google.com/app/apikey',
        mockHeading: 'API keys',
        mockButtonLabel: 'Create API key',
        mockHint: 'Then click Copy',
      },
      {
        title: 'Paste the key below',
        description:
          'Come back to this panel, paste your copied key into the box at the bottom, and click "Save & Connect Key".',
        mockUrl: 'UmActually Side Panel',
        mockHeading: 'Paste your key',
        mockButtonLabel: 'Save & Connect Key',
        mockHint: 'Stored safely on this computer only',
      },
    ],
  },
  puter: {
    name: 'Puter.js',
    tagline: 'Free monthly allowance · No API key to copy',
    ctaLabel: 'Go to Puter & Sign In',
    busyLabel: 'Opening Puter sign-in…',
    steps: [
      {
        title: 'Open the Puter sign-in window',
        description:
          'Click the button below to open a small Puter pop-up window right beside your browser.',
        mockUrl: 'puter.com',
        mockHeading: 'Sign in to Puter',
        mockButtonLabel: 'Create Free Account',
        mockHint: 'Takes less than a minute',
      },
      {
        title: 'Sign in or create a free account',
        description:
          'Choose a username and password (or sign in if you already have one). No credit card is required.',
        mockUrl: 'puter.com/auth',
        mockHeading: 'Approve access',
        mockButtonLabel: 'Continue',
        mockHint: 'Returns to UmActually automatically',
      },
      {
        title: 'Keep this panel open while watching',
        description:
          'Puter works inside this Side Panel, so leave the panel open whenever you want UmActually to check claims on a video.',
        mockUrl: 'youtube.com/watch',
        mockHeading: 'Puter.js Connected',
        mockButtonLabel: 'Ready to check claims',
        mockHint: 'Works while this panel stays open',
      },
    ],
  },
};

export default function ProviderTutorialView({
  provider,
  busy = false,
  error = null,
  onBack,
  onProceed,
  onSubmitGeminiKey,
}: ProviderTutorialViewProps) {
  const config = PROVIDER_TUTORIALS[provider];
  const [activeStep, setActiveStep] = useState(0);
  const [paused, setPaused] = useState(false);
  const [geminiKey, setGeminiKey] = useState('');

  useEffect(() => {
    setActiveStep(0);
    setPaused(false);
    setGeminiKey('');
  }, [provider]);

  useEffect(() => {
    if (paused) return;
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      setActiveStep((prev) => (prev + 1) % config.steps.length);
    }, 3500);
    return () => window.clearInterval(timer);
  }, [config.steps.length, paused]);

  const current = config.steps[activeStep] ?? config.steps[0];

  const handleStepSelect = (index: number): void => {
    setActiveStep(index);
    setPaused(true);
  };

  const handleGeminiSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!onSubmitGeminiKey) return;
    await onSubmitGeminiKey(geminiKey.trim());
  };

  return (
    <section
      aria-labelledby="tutorial-title"
      className="space-y-4 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-[#212121]"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2
            id="tutorial-title"
            className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
          >
            How to set up {config.name}
          </h2>
          <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">{config.tagline}</p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="shrink-0 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          ← Back
        </button>
      </div>

      {/* Animated step preview card */}
      <div
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        className="overflow-hidden rounded-xl border border-zinc-300 bg-white shadow-sm dark:border-zinc-700 dark:bg-[#0f0f0f]"
      >
        <div className="flex items-center gap-1.5 border-b border-zinc-200 bg-zinc-100 px-3 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
          <span className="h-2 w-2 rounded-full bg-zinc-300 dark:bg-zinc-700" />
          <span className="h-2 w-2 rounded-full bg-zinc-300 dark:bg-zinc-700" />
          <span className="h-2 w-2 rounded-full bg-zinc-300 dark:bg-zinc-700" />
          <span className="ml-1 truncate rounded bg-white px-2 py-0.5 text-[11px] text-zinc-600 dark:bg-zinc-950 dark:text-zinc-400">
            {current.mockUrl}
          </span>
        </div>

        <div className="space-y-2.5 p-4 text-center transition-all duration-300">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-400">
            Step {activeStep + 1} of {config.steps.length}
          </p>
          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {current.mockHeading}
          </p>
          <div className="flex justify-center">
            <span className="inline-flex animate-pulse items-center rounded-lg border-2 border-blue-500 bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm">
              {current.mockButtonLabel}
            </span>
          </div>
          <p className="text-xs text-zinc-600 dark:text-zinc-400">{current.mockHint}</p>
        </div>
      </div>

      {/* Clickable numbered step list */}
      <ol className="space-y-2" aria-label="Setup steps">
        {config.steps.map((step, index) => {
          const isCurrent = index === activeStep;
          return (
            <li key={step.title}>
              <button
                type="button"
                aria-current={isCurrent ? 'step' : undefined}
                onClick={() => handleStepSelect(index)}
                className={`flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left transition ${
                  isCurrent
                    ? 'border-blue-500 bg-blue-50/70 dark:border-blue-500/80 dark:bg-blue-950/30'
                    : 'border-zinc-200 bg-white hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900'
                }`}
              >
                <span
                  className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    isCurrent
                      ? 'bg-blue-600 text-white'
                      : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                  }`}
                >
                  {index + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {step.title}
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {step.description}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 break-words dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
        >
          {error}
        </div>
      )}

      {provider === 'gemini' ? (
        <div className="space-y-2.5 pt-1">
          <a
            href={config.accountUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2.5 text-center text-sm font-medium text-zinc-900 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            {config.ctaLabel} ↗
          </a>
          <form onSubmit={(e) => void handleGeminiSubmit(e)} className="space-y-2">
            <input
              type="password"
              value={geminiKey}
              onChange={(e) => setGeminiKey(e.target.value)}
              placeholder="Paste your copied key here (AIza...)"
              aria-label="Google AI Studio API key"
              className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-zinc-900 px-3 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
            >
              {busy ? config.busyLabel : 'Save & Connect Key'}
            </button>
          </form>
        </div>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={onProceed}
          className="w-full rounded-lg bg-zinc-900 px-3 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
        >
          {busy ? config.busyLabel : config.ctaLabel}
        </button>
      )}

      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
        Your connection stays only in <code className="font-mono">chrome.storage.local</code> on
        this computer. Free AI tiers may log prompts—only public YouTube captions are sent.
      </p>
    </section>
  );
}
