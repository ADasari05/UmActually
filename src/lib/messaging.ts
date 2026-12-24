import type { LogEntry, LogEntryInput } from './debug/logger';
import type {
  CaptionSegment,
  FactCheckVerdict,
  ThemeMode,
  VideoStateSnapshot,
  VideoStatus,
} from './types';

export type RuntimeMessage =
  | {
      type: 'VIDEO_CHANGED';
      videoId: string;
      title: string;
      durationSec: number;
      hasEnglishCaptions: boolean;
      segments?: CaptionSegment[];
    }
  | {
      type: 'VIDEO_CLEARED';
    }
  | {
      type: 'PLAYHEAD_UPDATE';
      videoId: string;
      currentTimeSec: number;
      isSeek?: boolean;
    }
  | {
      type: 'THEME_CHANGED';
      theme: ThemeMode;
    }
  | {
      type: 'OPEN_SIDEPANEL';
      claimId?: string;
    }
  | {
      type: 'GET_VIDEO_STATE';
      tabId?: number;
    }
  | {
      type: 'SEEK_VIDEO';
      videoId: string;
      timeSec: number;
      tabId?: number;
    }
  | {
      type: 'SETTINGS_UPDATED';
    }
  | {
      type: 'RETRY_VIDEO';
      videoId: string;
    }
  | {
      type: 'START_VERIFICATION';
      tabId?: number;
    }
  | {
      type: 'CONNECT_OPENROUTER';
    }
  | {
      type: 'LOG_EVENT';
      entry: LogEntryInput;
    }
  | {
      type: 'GET_LOGS';
    }
  | {
      type: 'CLEAR_LOGS';
    }
  | {
      type: 'STATE_BROADCAST';
      tabId: number;
      snapshot: VideoStateSnapshot;
    }
  | {
      type: 'HIGHLIGHT_CLAIM';
      videoId: string;
      claimId: string;
    }
  | {
      type: 'PUTER_CHAT_REQUEST';
      requestId: string;
      model: string;
      systemPrompt: string;
      userPrompt: string;
    };

export type TabMessage =
  | {
      type: 'VERDICTS_UPDATE';
      videoId: string;
      verdicts: FactCheckVerdict[];
    }
  | {
      type: 'STATUS_UPDATE';
      videoId: string;
      status: VideoStatus;
    }
  | {
      type: 'SEEK_COMMAND';
      videoId: string;
      timeSec: number;
    }
  | {
      type: 'REQUEST_VIDEO_SYNC';
    };

export type PuterChatResult =
  | { ok: true; text: string }
  | {
      ok: false;
      code: 'PUTER_INSUFFICIENT_FUNDS' | 'PUTER_UNAVAILABLE' | 'PUTER_ERROR';
      detail: string;
    };

export interface MessageResponseMap {
  VIDEO_CHANGED: { ok: boolean };
  VIDEO_CLEARED: { ok: boolean };
  PLAYHEAD_UPDATE: { ok: boolean };
  THEME_CHANGED: { ok: boolean };
  OPEN_SIDEPANEL: { ok: boolean };
  GET_VIDEO_STATE: VideoStateSnapshot;
  SEEK_VIDEO: { ok: boolean };
  SETTINGS_UPDATED: { ok: boolean };
  RETRY_VIDEO: { ok: boolean };
  START_VERIFICATION: { ok: boolean; error?: string };
  CONNECT_OPENROUTER: { ok: boolean; error?: string };
  LOG_EVENT: { ok: boolean };
  GET_LOGS: LogEntry[];
  CLEAR_LOGS: { ok: boolean };
  STATE_BROADCAST: { ok: boolean };
  HIGHLIGHT_CLAIM: { ok: boolean };
  PUTER_CHAT_REQUEST: PuterChatResult;
}

const RUNTIME_MESSAGE_TYPES: ReadonlySet<string> = new Set<RuntimeMessage['type']>([
  'VIDEO_CHANGED',
  'VIDEO_CLEARED',
  'PLAYHEAD_UPDATE',
  'THEME_CHANGED',
  'OPEN_SIDEPANEL',
  'GET_VIDEO_STATE',
  'SEEK_VIDEO',
  'SETTINGS_UPDATED',
  'RETRY_VIDEO',
  'START_VERIFICATION',
  'CONNECT_OPENROUTER',
  'LOG_EVENT',
  'GET_LOGS',
  'CLEAR_LOGS',
  'STATE_BROADCAST',
  'HIGHLIGHT_CLAIM',
  'PUTER_CHAT_REQUEST',
]);

const TAB_MESSAGE_TYPES: ReadonlySet<string> = new Set<TabMessage['type']>([
  'VERDICTS_UPDATE',
  'STATUS_UPDATE',
  'SEEK_COMMAND',
  'REQUEST_VIDEO_SYNC',
]);

function hasMessageType(value: unknown, allowed: ReadonlySet<string>): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' && allowed.has(type);
}

export function isRuntimeMessage(value: unknown): value is RuntimeMessage {
  return hasMessageType(value, RUNTIME_MESSAGE_TYPES);
}

export function isTabMessage(value: unknown): value is TabMessage {
  return hasMessageType(value, TAB_MESSAGE_TYPES);
}

export async function sendRuntimeMessage<M extends RuntimeMessage>(
  message: M,
): Promise<MessageResponseMap[M['type']]> {
  return (await browser.runtime.sendMessage(message)) as MessageResponseMap[M['type']];
}

export async function sendTabMessage(tabId: number, message: TabMessage): Promise<boolean> {
  try {
    await browser.tabs.sendMessage(tabId, message);
    return true;
  } catch {
    return false;
  }
}
