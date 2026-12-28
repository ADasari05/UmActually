import { useEffect, useState } from 'react';
import ProviderTutorialView from '@/components/ProviderTutorialView';
import { sendRuntimeMessage } from '@/lib/messaging';
import { validateGeminiApiKey, GEMINI_PRESET_MODELS } from '@/lib/providers/gemini';
import {
  OPENROUTER_PRESET_MODELS,
  fetchOpenRouterKeyQuota,
  type OpenRouterQuota,
} from '@/lib/providers/openrouter';
import {
  PUTER_PRESET_MODELS,
  listPuterModels,
  signInPuter,
  signOutPuter,
} from '@/lib/providers/puter';
import { clearVideoCache } from '@/lib/storage/cache';
import {
  DEFAULT_MODELS,
  disconnectProvider,
  getProviderSettings,
  isProviderConfigured,
  setActiveProvider,
  updateProviderSettings,
} from '@/lib/storage/settings';
import type { ProviderId, ProviderSettings } from '@/lib/types';

export interface SettingsViewProps {
  onClose: () => void;
  validateGeminiKeyFn?: typeof validateGeminiApiKey;
  signInPuterFn?: typeof signInPuter;
  listPuterModelsFn?: typeof listPuterModels;
  fetchOpenRouterQuotaFn?: typeof fetchOpenRouterKeyQuota;
  clearCacheFn?: typeof clearVideoCache;
}

const PROVIDER_LABELS: Record<ProviderId, string> = {
  openrouter: 'OpenRouter',
  gemini: 'Google AI Studio',
  puter: 'Puter.js',
};

export default function SettingsView({
  onClose,
  validateGeminiKeyFn = validateGeminiApiKey,
  signInPuterFn = signInPuter,
  listPuterModelsFn = listPuterModels,
  fetchOpenRouterQuotaFn = fetchOpenRouterKeyQuota,
  clearCacheFn = clearVideoCache,
}: SettingsViewProps) {
  const [settings, setSettings] = useState<ProviderSettings>({ activeProvider: null });
  const [tutorialProvider, setTutorialProvider] = useState<ProviderId | null>(null);
  const [puterModels, setPuterModels] = useState<string[]>([...PUTER_PRESET_MODELS]);
  const [openRouterQuota, setOpenRouterQuota] = useState<OpenRouterQuota | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState<ProviderId | null>(null);

  useEffect(() => {
    if (tutorialProvider) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, tutorialProvider]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const loaded = await getProviderSettings();
      if (!active) return;
      setSettings(loaded);

      if (loaded.openrouter?.apiKey) {
        const quota = await fetchOpenRouterQuotaFn(loaded.openrouter.apiKey);
        if (active) setOpenRouterQuota(quota);
      }

      if (loaded.puter?.connected) {
        const models = await listPuterModelsFn();
        if (active) setPuterModels(models);
      }
    })();

    return () => {
      active = false;
    };
  }, [fetchOpenRouterQuotaFn, listPuterModelsFn]);

  const notifyUpdated = async (): Promise<void> => {
    await sendRuntimeMessage({ type: 'SETTINGS_UPDATED' }).catch(() => {});
  };

  const handleSelectActive = async (provider: ProviderId): Promise<void> => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const next = await setActiveProvider(provider);
      setSettings(next);
      await notifyUpdated();
      setStatusMessage(`Switched active provider to ${PROVIDER_LABELS[provider]}.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Cannot activate this provider.');
    }
  };

  const handleConnectOpenRouter = async (): Promise<void> => {
    setBusy('openrouter');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const result = await sendRuntimeMessage({ type: 'CONNECT_OPENROUTER' });
      if (!result?.ok) {
        setErrorMessage(result?.error || 'Could not connect OpenRouter.');
        return;
      }
      const next = await getProviderSettings();
      setSettings(next);
      if (next.openrouter?.apiKey) {
        setOpenRouterQuota(await fetchOpenRouterQuotaFn(next.openrouter.apiKey));
      }
      await notifyUpdated();
      setTutorialProvider(null);
      setStatusMessage('Connected OpenRouter.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveGeminiKey = async (apiKey: string): Promise<void> => {
    setBusy('gemini');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const validation = await validateGeminiKeyFn(apiKey);
      if (!validation.ok) {
        setErrorMessage(validation.error || 'Invalid Gemini API key.');
        return;
      }
      const next = await updateProviderSettings((current) => ({
        ...current,
        activeProvider: 'gemini',
        gemini: {
          apiKey,
          model: current.gemini?.model || DEFAULT_MODELS.gemini,
        },
      }));
      setSettings(next);
      await notifyUpdated();
      setTutorialProvider(null);
      setStatusMessage('Connected Google AI Studio.');
    } finally {
      setBusy(null);
    }
  };

  const handleConnectPuter = async (): Promise<void> => {
    setBusy('puter');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const result = await signInPuterFn();
      if (!result.ok) {
        setErrorMessage(result.error || 'Could not sign in to Puter.js.');
        return;
      }
      const next = await updateProviderSettings((current) => ({
        ...current,
        activeProvider: 'puter',
        puter: {
          connected: true,
          model: current.puter?.model || DEFAULT_MODELS.puter,
        },
      }));
      setSettings(next);
      setPuterModels(await listPuterModelsFn());
      await notifyUpdated();
      setTutorialProvider(null);
      setStatusMessage('Connected Puter.js.');
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async (provider: ProviderId): Promise<void> => {
    setConfirmDisconnect(null);
    setErrorMessage(null);
    setStatusMessage(null);
    if (provider === 'puter') {
      await signOutPuter();
    }
    const next = await disconnectProvider(provider);
    setSettings(next);
    if (provider === 'openrouter') setOpenRouterQuota(null);
    await notifyUpdated();
    setStatusMessage(`Disconnected ${PROVIDER_LABELS[provider]}.`);
  };

  const handleModelChange = async (provider: ProviderId, model: string): Promise<void> => {
    const trimmed = model.trim() || DEFAULT_MODELS[provider];
    const next = await updateProviderSettings((current) => {
      if (provider === 'openrouter' && current.openrouter) {
        return { ...current, openrouter: { ...current.openrouter, model: trimmed } };
      }
      if (provider === 'gemini' && current.gemini) {
        return { ...current, gemini: { ...current.gemini, model: trimmed } };
      }
      if (provider === 'puter' && current.puter) {
        return { ...current, puter: { ...current.puter, model: trimmed } };
      }
      return current;
    });
    setSettings(next);
  };

  const handleClearCache = async (): Promise<void> => {
    setBusy('cache');
    setErrorMessage(null);
    try {
      await clearCacheFn();
      setStatusMessage('Cleared saved results.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to clear cache.');
    } finally {
      setBusy(null);
    }
  };

  if (tutorialProvider) {
    return (
      <ProviderTutorialView
        provider={tutorialProvider}
        busy={busy === tutorialProvider}
        error={errorMessage}
        onBack={() => {
          setErrorMessage(null);
          setTutorialProvider(null);
        }}
        onProceed={() => {
          if (tutorialProvider === 'openrouter') void handleConnectOpenRouter();
          else if (tutorialProvider === 'puter') void handleConnectPuter();
        }}
        onSubmitGeminiKey={handleSaveGeminiKey}
      />
    );
  }

  return (
    <section aria-labelledby="settings-title" className="space-y-4">
      <div className="flex items-center justify-between">
        <h2
          id="settings-title"
          className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
        >
          Settings
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Back
        </button>
      </div>

      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
        >
          {statusMessage}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 break-words dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
        >
          {errorMessage}
        </div>
      )}

      <fieldset className="space-y-3">
        <legend className="mb-1 text-xs font-medium text-zinc-600 dark:text-zinc-400">
          Active AI Provider (manual switching only)
        </legend>

        {/* Google AI Studio (Primary) */}
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-[#212121]">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
              <input
                type="radio"
                name="active-provider"
                checked={settings.activeProvider === 'gemini'}
                disabled={!isProviderConfigured(settings, 'gemini')}
                onChange={() => void handleSelectActive('gemini')}
              />
              Google AI Studio (Recommended)
            </label>
            {isProviderConfigured(settings, 'gemini') ? (
              confirmDisconnect === 'gemini' ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleDisconnect('gemini')}
                    className="min-h-8 rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(null)}
                    className="min-h-8 rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDisconnect('gemini')}
                  className="min-h-8 rounded-md px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  Disconnect
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setTutorialProvider('gemini');
                }}
                className="min-h-8 rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
              >
                Connect
              </button>
            )}
          </div>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
            Fast free tier (auto-enables live Google Search grounding when available on your
            account).
          </p>
          {isProviderConfigured(settings, 'gemini') && (
            <div className="mt-2 space-y-1">
              <label className="block text-xs text-zinc-600 dark:text-zinc-400" htmlFor="gm-model">
                Model
              </label>
              <input
                id="gm-model"
                list="gemini-models"
                value={settings.gemini?.model ?? DEFAULT_MODELS.gemini}
                onChange={(e) => void handleModelChange('gemini', e.target.value)}
                className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
              <datalist id="gemini-models">
                {GEMINI_PRESET_MODELS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
          )}
        </div>

        {/* OpenRouter (Optional) */}
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-[#212121]">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
              <input
                type="radio"
                name="active-provider"
                checked={settings.activeProvider === 'openrouter'}
                disabled={!isProviderConfigured(settings, 'openrouter')}
                onChange={() => void handleSelectActive('openrouter')}
              />
              OpenRouter (Optional)
            </label>
            {isProviderConfigured(settings, 'openrouter') ? (
              confirmDisconnect === 'openrouter' ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleDisconnect('openrouter')}
                    className="min-h-8 rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(null)}
                    className="min-h-8 rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDisconnect('openrouter')}
                  className="min-h-8 rounded-md px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  Disconnect
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setTutorialProvider('openrouter');
                }}
                className="min-h-8 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Connect
              </button>
            )}
          </div>
          {openRouterQuota && (
            <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-400">
              Daily free requests: {openRouterQuota.remaining} / {openRouterQuota.limit} remaining
            </p>
          )}
          {isProviderConfigured(settings, 'openrouter') && (
            <div className="mt-2 space-y-1">
              <label className="block text-xs text-zinc-600 dark:text-zinc-400" htmlFor="or-model">
                Model
              </label>
              <input
                id="or-model"
                list="openrouter-models"
                value={settings.openrouter?.model ?? DEFAULT_MODELS.openrouter}
                onChange={(e) => void handleModelChange('openrouter', e.target.value)}
                className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
              <datalist id="openrouter-models">
                {OPENROUTER_PRESET_MODELS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
          )}
        </div>

        {/* Puter.js (Optional) */}
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-[#212121]">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
              <input
                type="radio"
                name="active-provider"
                checked={settings.activeProvider === 'puter'}
                disabled={!isProviderConfigured(settings, 'puter')}
                onChange={() => void handleSelectActive('puter')}
              />
              Puter.js (Optional)
            </label>
            {isProviderConfigured(settings, 'puter') ? (
              confirmDisconnect === 'puter' ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleDisconnect('puter')}
                    className="min-h-8 rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(null)}
                    className="min-h-8 rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDisconnect('puter')}
                  className="min-h-8 rounded-md px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  Disconnect
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setTutorialProvider('puter');
                }}
                className="min-h-8 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Connect
              </button>
            )}
          </div>
          {isProviderConfigured(settings, 'puter') && (
            <div className="mt-2 space-y-1">
              <p className="text-xs text-amber-800 dark:text-amber-300">
                Keep this Side Panel open when using Puter.js.
              </p>
              <label className="block text-xs text-zinc-600 dark:text-zinc-400" htmlFor="pt-model">
                Model
              </label>
              <select
                id="pt-model"
                value={settings.puter?.model ?? DEFAULT_MODELS.puter}
                onChange={(e) => void handleModelChange('puter', e.target.value)}
                className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                {puterModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </fieldset>

      <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-[#212121]">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              Saved Video Results
            </p>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              Remove saved verdicts for previously checked videos.
            </p>
          </div>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleClearCache()}
            className="min-h-8 shrink-0 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            {busy === 'cache' ? 'Clearing…' : 'Clear Saved Results'}
          </button>
        </div>
      </div>

      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
        Your API keys are saved only in this browser. Free AI tiers may log prompts to improve
        models; only public YouTube transcript segments are sent.
      </p>
    </section>
  );
}
