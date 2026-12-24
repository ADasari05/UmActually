import type { CaptionSegment } from '@/lib/types';

export const NO_CAPTIONS_MESSAGE = 'live transcriptless fact checking coming soon!' as const;
export const DEFAULT_BLOCK_DURATION_SEC = 900;
export const DEFAULT_MAX_BLOCK_CHARS = 10_000;

export const YT_BRIDGE_REQUEST_EVENT = 'umactually:get-player-response';
export const YT_BRIDGE_RESPONSE_EVENT = 'umactually:player-response';

export interface YouTubeCaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
  name?: {
    simpleText?: string;
    runs?: Array<{ text?: string }>;
  };
}

export interface YouTubePlayerResponse {
  videoDetails?: {
    videoId?: string;
    title?: string;
    lengthSeconds?: string;
    isLiveContent?: boolean;
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: YouTubeCaptionTrack[];
    };
  };
}

export interface TranscriptBlock {
  blockIndex: number;
  startSec: number;
  endSec: number;
  segments: CaptionSegment[];
  formattedText: string;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractBalancedJsonObject(source: string, openBraceIndex: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex, i + 1);
      }
    }
  }

  return null;
}

export function extractPlayerResponseFromHtml(html: string): YouTubePlayerResponse | null {
  const match = /ytInitialPlayerResponse\s*=\s*\{/.exec(html);
  if (!match) return null;

  const openBraceIndex = match.index + match[0].length - 1;
  const jsonText = extractBalancedJsonObject(html, openBraceIndex);
  if (!jsonText) return null;

  try {
    const parsed: unknown = JSON.parse(jsonText);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as YouTubePlayerResponse;
  } catch {
    return null;
  }
}

export function selectEnglishCaptionTrack(
  playerResponse: YouTubePlayerResponse | null,
): YouTubeCaptionTrack | null {
  const tracks = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!Array.isArray(tracks) || tracks.length === 0) return null;

  const candidates = tracks.filter((track) => {
    if (!track || typeof track.baseUrl !== 'string' || track.baseUrl.trim().length === 0) {
      return false;
    }
    if (typeof track.languageCode !== 'string') return false;
    const lang = track.languageCode.toLowerCase();
    return lang === 'en' || lang.startsWith('en-');
  });

  if (candidates.length === 0) return null;

  const rank = (track: YouTubeCaptionTrack): number => {
    const isExactEn = track.languageCode.toLowerCase() === 'en';
    const isAsr = track.kind === 'asr';
    if (!isAsr && isExactEn) return 0;
    if (!isAsr) return 1;
    if (isExactEn) return 2;
    return 3;
  };

  candidates.sort((a, b) => rank(a) - rank(b));
  return candidates[0] ?? null;
}

export function buildJson3CaptionUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set('fmt', 'json3');
  return url.toString();
}

export function parseJson3Captions(raw: unknown): CaptionSegment[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const events = (raw as { events?: unknown }).events;
  if (!Array.isArray(events)) return [];

  const segments: CaptionSegment[] = [];

  for (const event of events) {
    if (typeof event !== 'object' || event === null) continue;
    const ev = event as {
      tStartMs?: unknown;
      dDurationMs?: unknown;
      segs?: unknown;
    };
    if (typeof ev.tStartMs !== 'number' || !Number.isFinite(ev.tStartMs)) continue;
    if (!Array.isArray(ev.segs)) continue;

    const rawText = ev.segs
      .map((seg) =>
        typeof seg === 'object' && seg !== null && typeof (seg as { utf8?: unknown }).utf8 === 'string'
          ? (seg as { utf8: string }).utf8
          : '',
      )
      .join('');

    const text = normalizeWhitespace(rawText);
    if (!text) continue;

    const durationMs =
      typeof ev.dDurationMs === 'number' && Number.isFinite(ev.dDurationMs) ? ev.dDurationMs : 0;

    segments.push({
      startSec: ev.tStartMs / 1000,
      durationSec: Math.max(0, durationMs / 1000),
      text,
    });
  }

  return segments.sort((a, b) => a.startSec - b.startSec);
}

function getXmlAttr(attrs: string, name: string): string | null {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return match?.[1] ?? null;
}

export function parseXmlCaptions(xml: string): CaptionSegment[] {
  if (!xml || typeof xml !== 'string') return [];

  const segments: CaptionSegment[] = [];

  const textTagRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null;
  while ((match = textTagRegex.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    const inner = match[2] ?? '';
    const startAttr = getXmlAttr(attrs, 'start');
    const durAttr = getXmlAttr(attrs, 'dur');
    const startSec = startAttr !== null ? Number.parseFloat(startAttr) : Number.NaN;
    if (!Number.isFinite(startSec)) continue;

    const durSec = durAttr !== null ? Number.parseFloat(durAttr) : 0;
    const text = normalizeWhitespace(decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ')));
    if (!text) continue;

    segments.push({
      startSec,
      durationSec: Number.isFinite(durSec) ? Math.max(0, durSec) : 0,
      text,
    });
  }

  if (segments.length > 0) {
    return segments.sort((a, b) => a.startSec - b.startSec);
  }

  const pTagRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  while ((match = pTagRegex.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    const inner = match[2] ?? '';
    const tAttr = getXmlAttr(attrs, 't');
    const dAttr = getXmlAttr(attrs, 'd');
    const tMs = tAttr !== null ? Number.parseFloat(tAttr) : Number.NaN;
    if (!Number.isFinite(tMs)) continue;

    const dMs = dAttr !== null ? Number.parseFloat(dAttr) : 0;
    const text = normalizeWhitespace(decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ')));
    if (!text) continue;

    segments.push({
      startSec: tMs / 1000,
      durationSec: Number.isFinite(dMs) ? Math.max(0, dMs / 1000) : 0,
      text,
    });
  }

  return segments.sort((a, b) => a.startSec - b.startSec);
}

export function formatTimestamp(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(safeSeconds / 3600);
  const mins = Math.floor((safeSeconds % 3600) / 60);
  const secs = safeSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getBlockIndexForTime(
  timeSec: number,
  blockDurationSec: number = DEFAULT_BLOCK_DURATION_SEC,
): number {
  return Math.floor(Math.max(0, timeSec) / blockDurationSec);
}

export function findBlockIndexForTime(blocks: TranscriptBlock[], timeSec: number): number {
  if (blocks.length === 0) return 0;
  const safeTime = Math.max(0, timeSec);
  for (const block of blocks) {
    if (safeTime >= block.startSec && safeTime <= block.endSec) {
      return block.blockIndex;
    }
  }
  for (const block of blocks) {
    if (block.startSec >= safeTime) {
      return block.blockIndex;
    }
  }
  return blocks[blocks.length - 1]!.blockIndex;
}

function buildTranscriptBlock(blockIndex: number, blockSegments: CaptionSegment[]): TranscriptBlock {
  const first = blockSegments[0]!;
  let endSec = first.startSec + first.durationSec;
  for (const seg of blockSegments) {
    const segEnd = seg.startSec + seg.durationSec;
    if (segEnd > endSec) endSec = segEnd;
  }

  return {
    blockIndex,
    startSec: first.startSec,
    endSec,
    segments: blockSegments,
    formattedText: blockSegments
      .map((seg) => `[${formatTimestamp(seg.startSec)}] ${seg.text}`)
      .join('\n'),
  };
}

export function chunkCaptionSegments(
  segments: CaptionSegment[],
  blockDurationSec: number = DEFAULT_BLOCK_DURATION_SEC,
  maxBlockChars: number = DEFAULT_MAX_BLOCK_CHARS,
): TranscriptBlock[] {
  if (segments.length === 0) return [];

  const sorted = [...segments].sort((a, b) => a.startSec - b.startSec);
  const byTimeWindow = new Map<number, CaptionSegment[]>();

  for (const seg of sorted) {
    const index = getBlockIndexForTime(seg.startSec, blockDurationSec);
    const list = byTimeWindow.get(index);
    if (list) {
      list.push(seg);
    } else {
      byTimeWindow.set(index, [seg]);
    }
  }

  const orderedWindows = Array.from(byTimeWindow.entries()).sort(([a], [b]) => a - b);
  const blocks: TranscriptBlock[] = [];

  for (const [windowIndex, windowSegments] of orderedWindows) {
    const lineLengths = windowSegments.map(
      (seg) => `[${formatTimestamp(seg.startSec)}] ${seg.text}`.length,
    );
    const totalChars = lineLengths.reduce((sum, len) => sum + len + 1, 0);

    // Preserve sparse time-window indices when everything fits within the char budget.
    if (totalChars <= maxBlockChars || orderedWindows.length === 1 && totalChars <= maxBlockChars) {
      blocks.push(buildTranscriptBlock(windowIndex, windowSegments));
      continue;
    }

    let currentSlice: CaptionSegment[] = [];
    let currentChars = 0;
    for (let i = 0; i < windowSegments.length; i += 1) {
      const seg = windowSegments[i]!;
      const segChars = lineLengths[i]! + 1;
      if (currentSlice.length > 0 && currentChars + segChars > maxBlockChars) {
        blocks.push(buildTranscriptBlock(blocks.length, currentSlice));
        currentSlice = [];
        currentChars = 0;
      }
      currentSlice.push(seg);
      currentChars += segChars;
    }
    if (currentSlice.length > 0) {
      blocks.push(buildTranscriptBlock(blocks.length, currentSlice));
    }
  }

  // Re-index sequentially only if splitting actually introduced extra blocks.
  const wasSplit = blocks.length > orderedWindows.length;
  return wasSplit
    ? blocks.map((block, index) => ({ ...block, blockIndex: index }))
    : blocks;
}

export async function fetchCaptionSegments(
  track: YouTubeCaptionTrack,
  fetchImpl: typeof fetch = fetch,
): Promise<CaptionSegment[]> {
  const url = buildJson3CaptionUrl(track.baseUrl);
  const response = await fetchImpl(url, { credentials: 'same-origin' });
  if (!response.ok) {
    throw new Error(`Failed to fetch captions (${response.status})`);
  }

  const body = (await response.text()).trim();
  if (!body) return [];

  if (body.startsWith('{')) {
    return parseJson3Captions(JSON.parse(body) as unknown);
  }
  return parseXmlCaptions(body);
}

export async function fetchWatchPagePlayerResponse(
  videoId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<YouTubePlayerResponse | null> {
  const response = await fetchImpl(
    `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
    { credentials: 'same-origin' },
  );
  if (!response.ok) return null;
  const html = await response.text();
  return extractPlayerResponseFromHtml(html);
}

export function parseTimestampLabel(label: string): number | null {
  const trimmed = label.trim();
  if (!/^\d+(?::\d{1,2}){1,2}$/.test(trimmed)) return null;
  const parts = trimmed.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [mins, secs] = parts;
    return mins! * 60 + secs!;
  }
  const [hours, mins, secs] = parts;
  return hours! * 3600 + mins! * 60 + secs!;
}

function finalizeDomSegments(raw: Array<{ startSec: number; text: string }>): CaptionSegment[] {
  const sorted = raw
    .filter((item) => item.text.length > 0 && Number.isFinite(item.startSec))
    .sort((a, b) => a.startSec - b.startSec);

  return sorted.map((item, idx) => {
    const next = sorted[idx + 1];
    const delta = next ? next.startSec - item.startSec : 5;
    const durationSec = Math.min(15, Math.max(1, delta));
    return {
      startSec: item.startSec,
      durationSec,
      text: item.text,
    };
  });
}

export function extractTranscriptSegmentsFromDom(doc: Document = document): CaptionSegment[] {
  const modernNodes = doc.querySelectorAll('transcript-segment-view-model');
  if (modernNodes.length > 0) {
    const collected: Array<{ startSec: number; text: string }> = [];
    modernNodes.forEach((node) => {
      const tsText = node.querySelector('.ytwTranscriptSegmentViewModelTimestamp')?.textContent ?? '';
      const startSec = parseTimestampLabel(tsText);
      const bodyText =
        node.querySelector('span[role="text"], .ytAttributedStringHost')?.textContent ?? '';
      const text = normalizeWhitespace(bodyText);
      if (startSec !== null && text) {
        collected.push({ startSec, text });
      }
    });
    if (collected.length > 0) return finalizeDomSegments(collected);
  }

  const legacyNodes = doc.querySelectorAll('ytd-transcript-segment-renderer');
  if (legacyNodes.length > 0) {
    const collected: Array<{ startSec: number; text: string }> = [];
    legacyNodes.forEach((node) => {
      const tsText = node.querySelector('.segment-timestamp')?.textContent ?? '';
      const startSec = parseTimestampLabel(tsText);
      const bodyText = node.querySelector('.segment-text')?.textContent ?? '';
      const text = normalizeWhitespace(bodyText);
      if (startSec !== null && text) {
        collected.push({ startSec, text });
      }
    });
    if (collected.length > 0) return finalizeDomSegments(collected);
  }

  return [];
}

function findShowTranscriptButton(doc: Document): HTMLButtonElement | null {
  const labeled = doc.querySelector('button[aria-label*="Show transcript" i]');
  if (labeled instanceof HTMLButtonElement) return labeled;
  const buttons = doc.querySelectorAll('button');
  for (const button of buttons) {
    if (/^show transcript$/i.test(button.textContent?.trim() ?? '')) {
      return button;
    }
  }
  return null;
}

export async function loadTranscriptSegmentsFromPanel(
  doc: Document = document,
  timeoutMs: number = 4000,
): Promise<CaptionSegment[]> {
  const existing = extractTranscriptSegmentsFromDom(doc);
  if (existing.length > 0) return existing;

  let showButton = findShowTranscriptButton(doc);
  if (!showButton) {
    const expandButton = doc.querySelector<HTMLElement>('#expand, tp-yt-paper-button#expand');
    if (expandButton) {
      expandButton.click();
      await new Promise((r) => setTimeout(r, 300));
      showButton = findShowTranscriptButton(doc);
    }
  }

  if (!showButton) return [];
  showButton.click();

  const deadline = Date.now() + timeoutMs;
  let segments: CaptionSegment[] = [];
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    segments = extractTranscriptSegmentsFromDom(doc);
    if (segments.length > 0) break;
  }

  // Close the native panel so YouTube's layout stays clean.
  const closeButton = doc.querySelector<HTMLElement>(
    'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"] #visibility-button button, button[aria-label*="Close transcript" i]',
  );
  closeButton?.click();

  return segments;
}
