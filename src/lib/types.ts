export type VerdictType = 'true' | 'false' | 'misleading' | 'unverified';

export type ProviderId = 'openrouter' | 'gemini' | 'puter';

export type ClaimCategory = 'evergreen' | 'current_event' | 'viral_rumor';

export type ThemeMode = 'light' | 'dark';

export interface CaptionSegment {
  startSec: number;
  durationSec: number;
  text: string;
}

export interface ExtractedClaim {
  id: string;
  startSec: number;
  endSec: number;
  claimText: string;
  category: ClaimCategory;
  searchQueries: string[];
}

export interface EvidenceSnippet {
  sourceType: 'wikipedia' | 'wikidata' | 'google_news' | 'gdelt' | 'fact_check_rss';
  title: string;
  publisher: string;
  publishedAt?: string;
  snippet: string;
  url: string;
}

export interface FactCheckVerdict {
  id: string;
  videoId: string;
  startSec: number;
  endSec: number;
  claimText: string;
  verdict: VerdictType;
  explanation: string;
  sources: Array<{
    title: string;
    publisher: string;
    url: string;
  }>;
  providerUsed: ProviderId;
  modelUsed: string;
  checkedAt: number;
}

export interface ProviderSettings {
  activeProvider: ProviderId | null;
  openrouter?: {
    apiKey: string;
    model: string;
  };
  gemini?: {
    apiKey: string;
    model: string;
  };
  puter?: {
    connected: boolean;
    model: string;
  };
}

export type VideoStatus =
  | { state: 'IDLE' }
  | { state: 'AUTH_REQUIRED' }
  | { state: 'NO_CAPTIONS'; message: 'live transcriptless fact checking coming soon!' }
  | {
      state: 'PROCESSING';
      checkedUpToSec: number;
      totalDurationSec: number;
      extractedClaims?: number;
      checkedClaims?: number;
      completedBlocks?: number;
      totalBlocks?: number;
    }
  | {
      state: 'READY';
      checkedUpToSec: number;
      totalDurationSec: number;
      extractedClaims?: number;
      checkedClaims?: number;
      completedBlocks?: number;
      totalBlocks?: number;
    }
  | { state: 'RATE_LIMITED'; provider: ProviderId; detail: string }
  | { state: 'ERROR'; detail: string };

export interface VideoStateSnapshot {
  videoId: string | null;
  title: string;
  durationSec: number;
  currentTimeSec: number;
  theme: ThemeMode;
  status: VideoStatus;
  verdicts: FactCheckVerdict[];
}

export function createIdleSnapshot(theme: ThemeMode = 'dark'): VideoStateSnapshot {
  return {
    videoId: null,
    title: '',
    durationSec: 0,
    currentTimeSec: 0,
    theme,
    status: { state: 'IDLE' },
    verdicts: [],
  };
}
