import type { ProviderId, ProviderSettings } from '@/lib/types';

export const SETTINGS_STORAGE_KEY = 'umactually_provider_settings';

export const DEFAULT_MODELS = {
  openrouter: 'openrouter/free',
  gemini: 'gemini-3.5-flash-lite',
  puter: 'gemini-3.5-flash-lite',
} as const satisfies Record<ProviderId, string>;

export const DEFAULT_SETTINGS: ProviderSettings = {
  activeProvider: null,
};

function isProviderId(value: unknown): value is ProviderId {
  return value === 'openrouter' || value === 'gemini' || value === 'puter';
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeSettings(raw: unknown): ProviderSettings {
  if (typeof raw !== 'object' || raw === null) {
    return { ...DEFAULT_SETTINGS };
  }

  const record = raw as Record<string, unknown>;
  const normalized: ProviderSettings = {
    activeProvider: isProviderId(record.activeProvider) ? record.activeProvider : null,
  };

  if (typeof record.openrouter === 'object' && record.openrouter !== null) {
    const or = record.openrouter as Record<string, unknown>;
    if (typeof or.apiKey === 'string') {
      normalized.openrouter = {
        apiKey: or.apiKey,
        model: isNonEmptyString(or.model) ? or.model.trim() : DEFAULT_MODELS.openrouter,
      };
    }
  }

  if (typeof record.gemini === 'object' && record.gemini !== null) {
    const gm = record.gemini as Record<string, unknown>;
    if (typeof gm.apiKey === 'string') {
      normalized.gemini = {
        apiKey: gm.apiKey,
        model: isNonEmptyString(gm.model) ? gm.model.trim() : DEFAULT_MODELS.gemini,
      };
    }
  }

  if (typeof record.puter === 'object' && record.puter !== null) {
    const pt = record.puter as Record<string, unknown>;
    if (typeof pt.connected === 'boolean') {
      normalized.puter = {
        connected: pt.connected,
        model: isNonEmptyString(pt.model) ? pt.model.trim() : DEFAULT_MODELS.puter,
      };
    }
  }

  return normalized;
}

export function isProviderConfigured(settings: ProviderSettings, provider: ProviderId): boolean {
  switch (provider) {
    case 'openrouter':
      return isNonEmptyString(settings.openrouter?.apiKey);
    case 'gemini':
      return isNonEmptyString(settings.gemini?.apiKey);
    case 'puter':
      return settings.puter?.connected === true;
  }
}

export function hasConnectedProvider(settings: ProviderSettings): boolean {
  return (
    isProviderConfigured(settings, 'openrouter') ||
    isProviderConfigured(settings, 'gemini') ||
    isProviderConfigured(settings, 'puter')
  );
}

export async function getProviderSettings(): Promise<ProviderSettings> {
  const result = await browser.storage.local.get(SETTINGS_STORAGE_KEY);
  return normalizeSettings(result[SETTINGS_STORAGE_KEY]);
}

export async function saveProviderSettings(settings: ProviderSettings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings });
}

export async function updateProviderSettings(
  updater: (current: ProviderSettings) => ProviderSettings,
): Promise<ProviderSettings> {
  const current = await getProviderSettings();
  const next = updater(current);
  await saveProviderSettings(next);
  return next;
}

export async function setActiveProvider(provider: ProviderId | null): Promise<ProviderSettings> {
  return updateProviderSettings((current) => {
    if (provider !== null && !isProviderConfigured(current, provider)) {
      throw new Error(`Provider "${provider}" is not configured.`);
    }
    return { ...current, activeProvider: provider };
  });
}

export async function disconnectProvider(provider: ProviderId): Promise<ProviderSettings> {
  return updateProviderSettings((current) => {
    const next: ProviderSettings = { ...current };
    delete next[provider];
    // Never auto-failover to another configured provider on disconnect.
    if (next.activeProvider === provider) {
      next.activeProvider = null;
    }
    return next;
  });
}

export function onSettingsChanged(listener: (settings: ProviderSettings) => void): () => void {
  const handler = (
    changes: Record<string, { newValue?: unknown }>,
    areaName: string,
  ): void => {
    if (areaName !== 'local' || !(SETTINGS_STORAGE_KEY in changes)) return;
    listener(normalizeSettings(changes[SETTINGS_STORAGE_KEY]?.newValue));
  };

  browser.storage.onChanged.addListener(handler);
  return () => {
    browser.storage.onChanged.removeListener(handler);
  };
}
