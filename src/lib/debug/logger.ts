export const LOGS_STORAGE_KEY = 'umactually_dev_logs';
export const MAX_LOG_ENTRIES = 300;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogSource =
  | 'content'
  | 'background'
  | 'sidepanel'
  | 'pipeline'
  | 'provider'
  | 'retrieval';

export interface LogEntry {
  id: string;
  ts: number;
  level: LogLevel;
  source: LogSource;
  event: string;
  message: string;
  data?: Record<string, unknown>;
}

export type LogEntryInput = Omit<LogEntry, 'id' | 'ts'> & {
  id?: string;
  ts?: number;
};

const SENSITIVE_KEY_PATTERN = /key|token|secret|auth|password|verifier/i;
const MAX_STRING_LEN = 500;
const MAX_DEPTH = 4;

let writeChain: Promise<unknown> = Promise.resolve();

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    return value.length > MAX_STRING_LEN
      ? `${value.slice(0, MAX_STRING_LEN - 1)}…`
      : value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeValue(value.message, depth + 1),
      stack: typeof value.stack === 'string' ? value.stack.slice(0, MAX_STRING_LEN) : undefined,
    };
  }
  if (depth >= MAX_DEPTH) return '[Truncated]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function sanitizeLogData(data: unknown): Record<string, unknown> | undefined {
  if (data === undefined || data === null) return undefined;
  if (typeof data !== 'object' || Array.isArray(data) || data instanceof Error) {
    return { value: sanitizeValue(data, 0) };
  }
  return sanitizeValue(data, 0) as Record<string, unknown>;
}

function hasStorageLocal(): boolean {
  return typeof browser !== 'undefined' && Boolean(browser.storage?.local);
}

function isLogEntry(value: unknown): value is LogEntry {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    typeof r.ts === 'number' &&
    typeof r.level === 'string' &&
    typeof r.source === 'string' &&
    typeof r.event === 'string' &&
    typeof r.message === 'string'
  );
}

export async function getStoredLogs(): Promise<LogEntry[]> {
  if (!hasStorageLocal()) return [];
  try {
    const result = await browser.storage.local.get(LOGS_STORAGE_KEY);
    const raw = result[LOGS_STORAGE_KEY];
    if (!Array.isArray(raw)) return [];
    return raw.filter(isLogEntry);
  } catch {
    return [];
  }
}

export async function appendLogEntry(input: LogEntryInput): Promise<LogEntry> {
  const entry: LogEntry = {
    id: input.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: input.ts ?? Date.now(),
    level: input.level,
    source: input.source,
    event: input.event,
    message:
      input.message.length > MAX_STRING_LEN
        ? `${input.message.slice(0, MAX_STRING_LEN - 1)}…`
        : input.message,
    ...(input.data !== undefined ? { data: sanitizeLogData(input.data) } : {}),
  };

  if (!hasStorageLocal()) return entry;

  const task = writeChain.then(async () => {
    const existing = await getStoredLogs();
    const next = [...existing, entry];
    const trimmed =
      next.length > MAX_LOG_ENTRIES ? next.slice(next.length - MAX_LOG_ENTRIES) : next;
    await browser.storage.local.set({ [LOGS_STORAGE_KEY]: trimmed });
  });

  writeChain = task.catch(() => {});
  await task.catch(() => {});
  return entry;
}

export async function clearStoredLogs(): Promise<void> {
  if (!hasStorageLocal()) return;
  const task = writeChain.then(async () => {
    await browser.storage.local.set({ [LOGS_STORAGE_KEY]: [] });
  });
  writeChain = task.catch(() => {});
  await task.catch(() => {});
}

export function onLogsChanged(listener: (entries: LogEntry[]) => void): () => void {
  if (typeof browser === 'undefined' || !browser.storage?.onChanged) {
    return () => {};
  }

  const handler = (
    changes: Record<string, { newValue?: unknown }>,
    areaName: string,
  ): void => {
    if (areaName !== 'local' || !(LOGS_STORAGE_KEY in changes)) return;
    const raw = changes[LOGS_STORAGE_KEY]?.newValue;
    listener(Array.isArray(raw) ? raw.filter(isLogEntry) : []);
  };

  browser.storage.onChanged.addListener(handler);
  return () => {
    browser.storage.onChanged.removeListener(handler);
  };
}

export function formatLogsForExport(
  entries: LogEntry[],
  meta: {
    version?: string;
    videoId?: string | null;
    activeProvider?: string | null;
  } = {},
): string {
  const header = [
    '# UmActually Dev Logs',
    `Exported: ${new Date().toISOString()}`,
    `Version: ${meta.version ?? '0.1.0'}`,
    `Video ID: ${meta.videoId ?? 'none'}`,
    `Active Provider: ${meta.activeProvider ?? 'none'}`,
    `Entries: ${entries.length}`,
    '---',
  ];

  const lines = entries.map((entry) => {
    const iso = new Date(entry.ts).toISOString();
    const dataPart = entry.data ? ` ${JSON.stringify(entry.data)}` : '';
    return `${iso} [${entry.level.toUpperCase()}] [${entry.source}] ${entry.event}: ${entry.message}${dataPart}`;
  });

  return [...header, ...lines].join('\n');
}

export interface Logger {
  debug: (event: string, message: string, data?: Record<string, unknown>) => void;
  info: (event: string, message: string, data?: Record<string, unknown>) => void;
  warn: (event: string, message: string, data?: Record<string, unknown>) => void;
  error: (event: string, message: string, data?: Record<string, unknown>) => void;
}

export function createLogger(
  source: LogSource,
  options: { viaRuntime?: boolean } = {},
): Logger {
  const emit = (
    level: LogLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>,
  ): void => {
    const safeData = sanitizeLogData(data);
    const consoleMethod =
      level === 'debug'
        ? console.debug
        : level === 'warn'
          ? console.warn
          : level === 'error'
            ? console.error
            : console.info;

    if (safeData) {
      consoleMethod(`[UmActually:${source}] ${event}: ${message}`, safeData);
    } else {
      consoleMethod(`[UmActually:${source}] ${event}: ${message}`);
    }

    const entry: LogEntryInput = {
      level,
      source,
      event,
      message,
      ...(safeData ? { data: safeData } : {}),
    };

    if (options.viaRuntime && typeof browser !== 'undefined' && browser.runtime?.sendMessage) {
      void browser.runtime
        .sendMessage({ type: 'LOG_EVENT', entry })
        .catch(() => appendLogEntry(entry));
    } else {
      void appendLogEntry(entry);
    }
  };

  return {
    debug: (event, message, data) => emit('debug', event, message, data),
    info: (event, message, data) => emit('info', event, message, data),
    warn: (event, message, data) => emit('warn', event, message, data),
    error: (event, message, data) => emit('error', event, message, data),
  };
}
