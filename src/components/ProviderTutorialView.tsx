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
  gemini: {
    name: 'Google AI Studio',
    tagline: 'Free with your Google account · Fast & generous daily limit · ~1 min',
    ctaLabel: 'Open Google AI Studio',
    busyLabel: 'Checking your key…',
    accountUrl: 'https://aistudio.google.com/app/apikey',
    steps: [
      {
        title: 'Open Google AI Studio',
        description:
          'Select the button below to open Google AI Studio in a new tab. Sign in with your regular Google account if asked.',
        mockUrl: 'aistudio.google.com',
        mockHeading: 'Welcome to AI Studio',
        mockButtonLabel: 'Sign in with Google',
        mockHint: 'Uses your existing Google login',
      },
      {
        title: 'Create and copy your free key',
        description:
          'Click "Create API key", then click Copy next to the new code that starts with "AIza". No credit card is required.',
        mockUrl: 'aistudio.google.com/app/apikey',
        mockHeading: 'API keys',
        mockButtonLabel: 'Create API key',
        mockHint: 'Then click Copy next to the key',
      },
      {
        title: 'Paste the key below',
        description:
          'Return to this panel, paste your key into the box below, and select "Save & Connect Key" to start fact-checking.',
        mockUrl: 'UmActually Side Panel',
        mockHeading: 'Paste your API key',
        mockButtonLabel: 'Save & Connect Key',
        mockHint: 'Saved only on this computer',
      },
    ],
  },
  openrouter: {
    name: 'OpenRouter',
    tagline: 'Optional free account · No credit card required',
    ctaLabel: 'Go to OpenRouter & Connect',
    busyLabel: 'Opening OpenRouter…',
    steps: [
      {
        title: 'Sign in to OpenRouter first',
        description:
          'If you are creating a brand-new account, signing in at openrouter.ai in a normal tab first works smoothest. Then click below to connect.',
        mockUrl: 'openrouter.ai/auth',
        mockHeading: 'Sign in to OpenRouter',
        mockButtonLabel: 'Continue with Google',
        mockHint: 'No credit card required',
      },
      {
        title: 'Click Authorize',
        description:
          'OpenRouter asks if UmActually may use your free account to check YouTube claims. Select Authorize to allow access.',
        mockUrl: 'openrouter.ai/auth',
        mockHeading: 'Connect UmActually?',
        mockButtonLabel: 'Authorize',
        mockHint: 'No password shared with UmActually',
      },
      {
        title: 'Ready when you are',
        description:
          'The sign-in window closes automatically. Open any English-captioned YouTube video and click "Check this video".',
        mockUrl: 'youtube.com/watch',
        mockHeading: 'Connected to OpenRouter',
        mockButtonLabel: 'Check this video',
        mockHint: 'Markers appear on the progress bar',
      },
    ],
  },
  puter: {
    name: 'Puter.js',
    tagline: 'Optional free monthly allowance · No API key to copy',
    ctaLabel: 'Go to Puter & Sign In',
    busyLabel: 'Opening Puter sign-in…',
    steps: [
      {
        title: 'Open the Puter sign-in window',
        description:
          'Select the button below to open a Puter pop-up window beside your browser.',
        mockUrl: 'puter.com',
        mockHeading: 'Sign in to Puter',
        mockButtonLabel: 'Create Free Account',
        mockHint: 'Takes less than a minute',
      },
      {
        title: 'Sign in or create a free account',
        description:
          'Choose a username and password, or sign in if you already have an account. No credit card is required.',
        mockUrl: 'puter.com/auth',
        mockHeading: 'Approve access',
        mockButtonLabel: 'Continue',
        mockHint: 'Returns to UmActually automatically',
      },
      {
        title: 'Keep this panel open while watching',
        description:
          'Puter runs inside this Side Panel, so leave the panel open whenever you click "Check this video".',
        mockUrl: 'youtube.com/watch',
        mockHeading: 'Puter.js Connected',
        mockButtonLabel: 'Check this video',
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
  const [userPaused, setUserPaused] = useState(false);
  const [hoverPaused, setHoverPaused] = useState(false);
  const [geminiKey, setGeminiKey] = useState('');
  const [showKey, setShowKey] = useState(false);

  const isPaused = userPaused || hoverPaused;

  useEffect(() => {
    setActiveStep(0);
    setUserPaused(false);
    setHoverPaused(false);
    setGeminiKey('');
    setShowKey(false);
  }, [provider]);

  useEffect(() => {
    if (isPaused) return;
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
  }, [config.steps.length, isPaused]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onBack]);

  const current = config.steps[activeStep] ?? config.steps[0];
  const progressPercent = Math.round(((activeStep + 1) / config.steps.length) * 100);

  const handleStepSelect = (index: number): void => {
    setActiveStep(index);
    setUserPaused(true);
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
        <div className="min-w-0">
          <h2
            id="tutorial-title"
            className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100"
          >
            How to set up {config.name}
          </h2>
          <p className="mt-0.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
            {config.tagline}
          </p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            fill="none"
            className="h-3.5 w-3.5 shrink-0"
          >
            <path
              d="M10 3.5L5.5 8L10 12.5"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Back
        </button>
      </div>

      {/* Interactive preview strip */}
      <div
        onMouseEnter={() => setHoverPaused(true)}
        onMouseLeave={() => setHoverPaused(false)}
        onFocus={() => setHoverPaused(true)}
        onBlur={() => setHoverPaused(false)}
        className="overflow-hidden rounded-lg border border-zinc-300 bg-white dark:border-zinc-700 dark:bg-[#0f0f0f]"
      >
        <div className="flex items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-100 px-3 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
          <div aria-hidden="true" className="flex min-w-0 items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-full bg-zinc-400 dark:bg-zinc-600" />
            <span className="h-2 w-2 shrink-0 rounded-full bg-zinc-400 dark:bg-zinc-600" />
            <span className="h-2 w-2 shrink-0 rounded-full bg-zinc-400 dark:bg-zinc-600" />
            <span className="ml-1 truncate rounded bg-white px-2 py-0.5 text-[11px] text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
              {current.mockUrl}
            </span>
          </div>
          <button
            type="button"
            aria-pressed={userPaused}
            onClick={() => setUserPaused((prev) => !prev)}
            className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded px-2 text-xs font-medium text-zinc-700 hover:bg-zinc-200 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            {userPaused ? 'Play' : 'Pause'}
          </button>
        </div>

        <div aria-hidden="true" className="h-1 w-full bg-zinc-200 dark:bg-zinc-800">
          <div
            className="h-full bg-blue-600 transition-all duration-300 ease-out motion-reduce:transition-none dark:bg-blue-500"
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        <div aria-hidden="true" className="space-y-2.5 p-4 text-center">
          <p className="text-xs font-medium tabular-nums text-blue-700 dark:text-blue-400">
            Step {activeStep + 1} of {config.steps.length}
          </p>
          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {current.mockHeading}
          </p>
          <div className="flex justify-center">
            <span className="inline-flex items-center rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white ring-2 ring-blue-500/35 ring-offset-2 ring-offset-white dark:bg-blue-600 dark:ring-blue-400/35 dark:ring-offset-[#0f0f0f]">
              {current.mockButtonLabel}
            </span>
          </div>
          <p className="text-xs text-zinc-600 dark:text-zinc-400">{current.mockHint}</p>
        </div>
      </div>

      {/* Clickable numbered steps */}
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
                    ? 'border-blue-600 bg-blue-50/75 dark:border-blue-500 dark:bg-blue-950/30'
                    : 'border-zinc-200 bg-white hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900'
                }`}
              >
                <span
                  className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums ${
                    isCurrent
                      ? 'bg-blue-700 text-white dark:bg-blue-500 dark:text-zinc-950'
                      : 'bg-zinc-200 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200'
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
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 break-words dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
        >
          {error}
        </div>
      )}

      {provider === 'gemini' ? (
        <div className="space-y-3 pt-1">
          <a
            href={config.accountUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            {config.ctaLabel}
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              fill="none"
              className="h-3.5 w-3.5 shrink-0"
            >
              <path
                d="M6.5 3.5H12.5V9.5M12.25 3.75L4 12"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </a>
          <form onSubmit={(e) => void handleGeminiSubmit(e)} className="space-y-2">
            <label
              htmlFor="gemini-api-key"
              className="block text-xs font-medium text-zinc-800 dark:text-zinc-200"
            >
              Paste your API key
            </label>
            <div className="flex gap-1.5">
              <input
                id="gemini-api-key"
                type={showKey ? 'text' : 'password'}
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="Starts with AIza..."
                className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-400"
              />
              <button
                type="button"
                aria-pressed={showKey}
                onClick={() => setShowKey((prev) => !prev)}
                className="min-h-8 shrink-0 rounded-md border border-zinc-300 bg-white px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                {showKey ? 'Hide' : 'Show'}
              </button>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="min-h-10 w-full rounded-lg bg-zinc-900 px-3 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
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
          className="min-h-10 w-full rounded-lg bg-zinc-900 px-3 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
        >
          {busy ? config.busyLabel : config.ctaLabel}
        </button>
      )}

      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
        Your connection is saved only in this browser on your computer. Free AI tiers may log
        prompts—only video titles and captions are sent when you check a video.
      </p>
    </section>
  );
}
